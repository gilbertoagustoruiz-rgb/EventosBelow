"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { pgMessage, query, queryOne } from "@/lib/db";
import { importedCompanionNames, limitsCompanionsToBase, unauthorizedCompanion } from "@/lib/import-confirmation";
import { sendConfirmationEmail } from "@/lib/email";
import { createRateLimiter } from "@/lib/rate-limit";
import { confirmationSchema, flattenErrors, type ConfirmationInput } from "@/lib/validation";
import type { DocumentType } from "@/lib/types";

/* ------------------------------------------------------------------------------------
 * Inscripción desde la base precargada:
 *   1) lookupInvitee: el asistente escribe su DNI o código de vendedor; si está en la base
 *      se muestran sus datos (enmascarados) y elige el día.
 *   2) confirmRegistration: confirma el día (y acompañantes si el evento lo permite).
 * Solo se pide DNI o código: el ticket se muestra en pantalla (y por correo si la base lo trae).
 * Si ya estaba inscrito, se le vuelve a mostrar su ticket.
 * ---------------------------------------------------------------------------------- */

export interface InviteePreview {
  id: string;
  fullName: string;
  documentType: DocumentType;
  maskedDocument: string;
  employeeCode: string | null;
  company: string | null;
  /** Fecha asignada por el organizador (si la base la trae) */
  assignedDateId: string | null;
  companions: ReturnType<typeof importedCompanionNames>;
  restrictedCompanions: boolean;
}

export type LookupInviteeResult =
  | { state: "FOUND"; invitee: InviteePreview }
  | { state: "REGISTERED"; token: string }
  | { state: "NOT_FOUND" | "LIMITED" | "INVALID" | "CLOSED"; message: string };

export type ConfirmResult =
  | { ok: true; token: string; already?: boolean }
  | { ok: false; code: string; message: string; fieldErrors?: Record<string, string> };

// Por IP: muchos trabajadores comparten la misma IP (red de la empresa), por eso el margen es amplio
const lookups = createRateLimiter(60, 10 * 60_000);
const confirms = createRateLimiter(30, 10 * 60_000);

const BLOCKED_MESSAGE = "No es posible confirmar tu asistencia en línea. Comunícate con el organizador del evento.";

const DB_ERRORS: Record<string, string> = {
  SOLD_OUT: "Se agotaron los cupos para este día mientras confirmabas. Elige otro día.",
  DUPLICATE: "Ya confirmaste tu asistencia a este evento.",
  EVENT_CLOSED: "Las inscripciones para este evento están cerradas.",
  DATE_PAST: "Este día ya pasó.",
  DATE_CLOSED: "Las inscripciones para esta fecha ya cerraron.",
  DATE_NOT_FOUND: "El día seleccionado ya no está disponible.",
  NOT_INVITED: "No encontramos tus datos en la lista de invitados de este evento.",
  TOO_MANY_COMPANIONS: "Superaste el número máximo de acompañantes permitido.",
  COMPANION_REQUIRED: "Este evento requiere registrar al menos un acompañante.",
  COMPANION_IS_HOLDER: "Un acompañante no puede tener tu mismo documento.",
  COMPANION_DUPLICATE: "Hay acompañantes con el mismo documento.",
  WRONG_DATE_ASSIGNED: "Tu invitación es para otra fecha. Confirma la fecha que te asignaron.",
};

const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

async function clientIp() {
  return (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
}

/** DNI o código: sin espacios, puntos ni guiones; en mayúsculas (el código se compara igual). */
function normalizeCode(raw: string) {
  return raw.replace(/[\s.-]/g, "").toUpperCase();
}

const maskDoc = (d: string) => (d.length <= 4 ? "****" : "*".repeat(d.length - 4) + d.slice(-4));

interface InviteeRow {
  id: string;
  full_name: string;
  document_type: DocumentType;
  document_number: string;
  employee_code: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  event_date_id: string | null;
}

async function findInvitee(eventId: string, code: string) {
  return queryOne<InviteeRow & { extra: Record<string, string> }>(
    `select id, full_name, document_type, document_number, employee_code, company, email, phone, event_date_id,
            -- Invitados del titular que vienen en la base: se ofrecen como «Invitado N»
            (extra || coalesce((select jsonb_object_agg('INVITADO ' || t.n, t.c ->> 'full_name') from jsonb_array_elements(companions) with ordinality as t(c, n)), '{}'::jsonb)) as extra
       from invitees
      where event_id = $1
        and (upper(document_number) = $2 or regexp_replace(upper(employee_code), '[[:space:].-]', '', 'g') = $2)
      order by (upper(document_number) = $2) desc
      limit 1`,
    [eventId, code],
  );
}

async function isBlocked(eventId: string, document: string) {
  return Boolean(await queryOne("select 1 where event_document_blocked($1, $2)", [eventId, document]));
}

async function activeRegistration(eventId: string, inv: InviteeRow) {
  return queryOne<{ id: string; token: string }>(
    `select id, token from registrations
      where event_id = $1 and status <> 'CANCELADO'
        and (invitee_id = $2 or (document_type = $3 and document_number = $4))
      order by created_at desc limit 1`,
    [eventId, inv.id, inv.document_type, inv.document_number],
  );
}

export async function lookupInvitee(slug: string, value: string): Promise<LookupInviteeResult> {
  if (!slugSchema.safeParse(slug).success) return { state: "INVALID", message: "Evento no válido." };
  const code = normalizeCode(String(value ?? ""));
  if (code.length < 3 || code.length > 30 || !/^[A-Z0-9]+$/.test(code)) {
    return { state: "INVALID", message: "Ingresa tu número de documento (DNI) o tu código." };
  }
  if (!lookups.consume(await clientIp())) {
    return { state: "LIMITED", message: "Demasiados intentos. Espera unos minutos y vuelve a intentarlo." };
  }

  const event = await queryOne<{ id: string; registration_open: boolean; import_columns: string[] }>(
    "select id, import_columns, registration_open and access_mode = 'CONFIRMACION' as registration_open from events where slug = $1 and is_published",
    [slug],
  );
  if (!event) return { state: "INVALID", message: "Evento no válido." };
  if (!event.registration_open) return { state: "CLOSED", message: DB_ERRORS.EVENT_CLOSED };

  const inv = await findInvitee(event.id, code);
  if (!inv) {
    return {
      state: "NOT_FOUND",
      message: "No encontramos ese documento o código en la lista de invitados. Verifícalo o comunícate con el organizador.",
    };
  }

  // Lista negra: no puede confirmar (el detalle no se revela)
  if (await isBlocked(event.id, inv.document_number)) return { state: "NOT_FOUND", message: BLOCKED_MESSAGE };

  // Ya confirmó: se le vuelve a mostrar su ticket
  const existing = await activeRegistration(event.id, inv);
  if (existing) return { state: "REGISTERED", token: existing.token };

  return {
    state: "FOUND",
    invitee: {
      id: inv.id,
      fullName: inv.full_name,
      documentType: inv.document_type,
      maskedDocument: maskDoc(inv.document_number),
      employeeCode: inv.employee_code,
      company: inv.company,
      assignedDateId: inv.event_date_id,
      companions: importedCompanionNames(inv.extra),
      restrictedCompanions: limitsCompanionsToBase([...event.import_columns, ...Object.keys(inv.extra)]),
    },
  };
}

export async function confirmRegistration(slug: string, input: ConfirmationInput): Promise<ConfirmResult> {
  if (!slugSchema.safeParse(slug).success) return { ok: false, code: "INVALID", message: "Evento no válido." };
  const parsed = confirmationSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, code: "VALIDATION", message: "Revisa los campos marcados.", fieldErrors: flattenErrors(parsed.error) };
  }
  const d = parsed.data;
  if (!confirms.consume(await clientIp())) {
    return { ok: false, code: "LIMITED", message: "Demasiados intentos. Espera unos minutos y vuelve a intentarlo." };
  }

  // La fecha y el invitado deben pertenecer al evento del slug
  const ctx = await queryOne<{
    event_id: string; event_day: string; starts_at: string; ends_at: string; name: string;
    venue: string | null; primary_color: string; import_columns: string[];
  }>(
    `select e.id as event_id, d.event_day, d.starts_at::text, d.ends_at::text, e.name, e.venue, e.primary_color, e.import_columns
       from event_dates d join events e on e.id = d.event_id
      where d.id = $1 and e.slug = $2 and e.access_mode = 'CONFIRMACION'`,
    [d.eventDateId, slug],
  );
  if (!ctx) return { ok: false, code: "DATE_NOT_FOUND", message: DB_ERRORS.DATE_NOT_FOUND };
  const inv = await queryOne<InviteeRow & { extra: Record<string, string> }>(
    `select id, full_name, document_type, document_number, employee_code, company, email, phone, event_date_id,
            -- Invitados del titular que vienen en la base: se ofrecen como «Invitado N»
            (extra || coalesce((select jsonb_object_agg('INVITADO ' || t.n, t.c ->> 'full_name') from jsonb_array_elements(companions) with ordinality as t(c, n)), '{}'::jsonb)) as extra
       from invitees where id = $1 and event_id = $2`,
    [d.inviteeId, ctx.event_id],
  );
  if (!inv) return { ok: false, code: "NOT_INVITED", message: DB_ERRORS.NOT_INVITED };
  if (await isBlocked(ctx.event_id, inv.document_number)) return { ok: false, code: "BLOCKED", message: BLOCKED_MESSAGE };
  const blockedCompanion = (
    await Promise.all(d.companions.map((c) => isBlocked(ctx.event_id, c.documentNumber)))
  ).indexOf(true);
  if (blockedCompanion >= 0) {
    return {
      ok: false, code: "BLOCKED", message: "Uno de tus acompañantes no puede registrarse. Comunícate con el organizador.",
      fieldErrors: { [`companions.${blockedCompanion}.documentNumber`]: "Este acompañante no puede registrarse" },
    };
  }

  // Correo y celular solo si vienen en la base (el formulario público no los pide)
  const email = inv.email;
  const phone = inv.phone;
  const holderDoc = inv.document_number.toUpperCase();
  const clash = d.companions.findIndex((c) => c.documentNumber.toUpperCase() === holderDoc);
  if (clash >= 0) {
    return {
      ok: false, code: "COMPANION_IS_HOLDER", message: DB_ERRORS.COMPANION_IS_HOLDER,
      fieldErrors: { [`companions.${clash}.documentNumber`]: "Es tu mismo documento" },
    };
  }

  if (limitsCompanionsToBase([...ctx.import_columns, ...Object.keys(inv.extra)])) {
    const allowed = importedCompanionNames(inv.extra).map((c) => c.fullName);
    const index = unauthorizedCompanion(d.companions.map((c) => c.fullName), allowed);
    if (index >= 0) return {
      ok: false, code: "COMPANION_NOT_INVITED", message: "Selecciona únicamente los acompañantes de tu invitación.",
      fieldErrors: { [`companions.${index}.fullName`]: "Este nombre no está disponible en tu invitación" },
    };
  }

  let token: string;
  try {
    const [row] = await query<{ out_token: string }>(
      `select out_token from register_attendee($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, false)`,
      [
        d.eventDateId, inv.id, inv.full_name, email, phone, inv.document_type, inv.document_number,
        inv.employee_code, inv.company, null,
        JSON.stringify(d.companions.map((c) => ({
          full_name: c.fullName, document_type: c.documentType, document_number: c.documentNumber,
        }))),
      ],
    );
    token = row.out_token;
    // Completa los datos de los invitados elegidos que vienen en la base (DNI, edad, sexo…)
    await query("select attach_base_companions(id, false) from registrations where token = $1", [token]).catch(() => {});
  } catch (err) {
    const msg = pgMessage(err);
    const code = Object.keys(DB_ERRORS).find((k) => msg.includes(k)) ?? "UNKNOWN";
    if (code === "DUPLICATE") {
      const existing = await activeRegistration(ctx.event_id, inv);
      if (existing) return { ok: true, token: existing.token, already: true };
    }
    if (code === "UNKNOWN") console.error("[register_attendee]", err);
    return { ok: false, code, message: DB_ERRORS[code] ?? "No pudimos completar tu inscripción. Inténtalo nuevamente." };
  }

  if (email) await sendConfirmationEmail({
    to: email, fullName: inv.full_name, eventName: ctx.name, eventSlug: slug, venue: ctx.venue,
    brandColor: ctx.primary_color, day: ctx.event_day, startsAt: ctx.starts_at, endsAt: ctx.ends_at,
    token, companionNames: d.companions.map((c) => c.fullName),
  });

  revalidatePath(`/evento/${slug}`);
  return { ok: true, token };
}
