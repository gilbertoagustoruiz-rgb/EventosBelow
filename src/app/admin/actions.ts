"use server";

import { refreshLogoAnalysis } from "@/lib/brand";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { canAdminTenant, requireAdmin, requireEvent, requireViewer } from "@/lib/auth";
import { pgCode, pgMessage, query, queryOne } from "@/lib/db";
import { saveAssetInDb, storageConfigured, uploadPublicFile } from "@/lib/storage";
import { flattenErrors, hexColorSchema, slugSchema } from "@/lib/validation";

export interface FormState {
  ok?: boolean;
  message?: string;
  fieldErrors?: Record<string, string>;
  /** Contraseña temporal de un usuario recién creado (se muestra una sola vez) */
  tempPassword?: string;
}

const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === "string" ? v : undefined;
};
const UUID = /^[0-9a-f-]{36}$/i;

// -------------------------------------------------------------------------------------
// Clientes (tenants) — solo SuperAdmin
// -------------------------------------------------------------------------------------
const tenantSchema = z.object({
  name: z.string().trim().min(2, "Ingresa el nombre"),
  slug: slugSchema,
  taxId: z.string().trim().max(20).optional(),
  contactName: z.string().trim().max(120).optional(),
  contactEmail: z.union([z.literal(""), z.string().trim().email("Correo no válido")]).optional(),
});

export async function createTenant(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();

  const parsed = tenantSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { fieldErrors: flattenErrors(parsed.error) };
  const d = parsed.data;

  try {
    // Cada cliente nace con un proyecto "General" para poder crear eventos de inmediato
    await query(
      `with t as (
         insert into tenants (name, slug, tax_id, contact_name, contact_email) values ($1, $2, $3, $4, $5) returning id
       )
       insert into projects (tenant_id, name) select id, 'General' from t`,
      [d.name, d.slug, d.taxId || null, d.contactName || null, d.contactEmail || null],
    );
  } catch (err) {
    if (pgCode(err) === "23505") return { fieldErrors: { slug: "Ese identificador ya está en uso" } };
    console.error("[createTenant]", err);
    return { message: "No se pudo crear el cliente." };
  }

  revalidatePath("/admin/clientes");
  revalidatePath("/admin/asignaciones");
  revalidatePath("/admin/proyectos");
  return { ok: true, message: "Cliente creado con el proyecto «General». Crea más proyectos si lo necesitas y asígnale coordinadores." };
}

// -------------------------------------------------------------------------------------
// Eventos
// -------------------------------------------------------------------------------------
const eventSchema = z.object({
  projectId: z.string().uuid({ message: "Selecciona un proyecto" }),
  name: z.string().trim().min(3, "Ingresa el nombre del evento").max(140),
  slug: slugSchema,
  description: z.string().trim().max(2000).optional(),
  venue: z.string().trim().max(200).optional(),
  primaryColor: hexColorSchema,
  accessMode: z.enum(["CONFIRMACION", "ASISTENCIA"]),
  companionMode: z.enum(["NONE", "OPTIONAL", "REQUIRED"]),
  maxCompanions: z.coerce.number().int().min(0).max(10, "Máximo 10 acompañantes"),
  isPublished: z.boolean(),
  registrationOpen: z.boolean(),
});

const LOGO_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const LOGO_MAX = 2 * 1024 * 1024;

async function uploadLogo(eventId: string, file: File): Promise<string | { error: string }> {
  const ext = LOGO_TYPES[file.type];
  if (!ext) return { error: "El logo debe ser PNG, JPG o WEBP." };
  if (file.size > LOGO_MAX) return { error: "El logo no debe superar 2 MB." };
  try {
    const body = new Uint8Array(await file.arrayBuffer());
    // Con Spaces configurado se usa Spaces; si no, la propia base de datos
    return storageConfigured()
      ? await uploadPublicFile(`event-logos/${eventId}/${Date.now()}.${ext}`, body, file.type)
      : await saveAssetInDb(body, file.type);
  } catch (err) {
    console.error("[uploadLogo]", err);
    return { error: "No se pudo subir el logo." };
  }
}

export async function saveEvent(_: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requireViewer();
  const eventId = str(fd, "eventId");

  const parsed = eventSchema.safeParse({
    projectId: str(fd, "projectId"),
    name: str(fd, "name"),
    slug: str(fd, "slug"),
    description: str(fd, "description"),
    venue: str(fd, "venue"),
    primaryColor: str(fd, "primaryColor"),
    accessMode: str(fd, "accessMode") || "CONFIRMACION",
    companionMode: str(fd, "companionMode") || "NONE",
    maxCompanions: str(fd, "maxCompanions") || "1",
    isPublished: fd.get("isPublished") === "on",
    registrationOpen: fd.get("registrationOpen") === "on",
  });
  if (!parsed.success) return { fieldErrors: flattenErrors(parsed.error) };
  const d = parsed.data;
  const project = await queryOne<{ tenant_id: string }>(
    "select tenant_id from projects where id = $1 and is_active",
    [d.projectId],
  );
  if (!project || !canAdminTenant(viewer, project.tenant_id)) return { fieldErrors: { projectId: "Proyecto no válido" } };
  // Solo asistencia: no hay portal donde registrar acompañantes
  if (d.accessMode === "ASISTENCIA") d.companionMode = "NONE";
  // Sin acompañantes ⇔ máximo 0; con acompañantes, al menos 1
  const maxCompanions = d.companionMode === "NONE" ? 0 : Math.max(1, d.maxCompanions);

  const values = [
    d.name,
    d.slug,
    d.description || null,
    d.venue || null,
    d.primaryColor.toLowerCase(),
    d.companionMode,
    d.isPublished,
    d.registrationOpen,
    maxCompanions,
    d.projectId,
    d.accessMode,
  ];

  let id = eventId;
  try {
    if (id) {
      const { event } = await requireEvent(id, "admin");
      // El proyecto puede cambiar, pero dentro del mismo cliente
      if (event.tenant_id !== project.tenant_id) return { fieldErrors: { projectId: "El proyecto debe ser del mismo cliente" } };
      await query(
        `update events set name = $1, slug = $2, description = $3, venue = $4, primary_color = $5,
                companion_mode = $6, is_published = $7, registration_open = $8, max_companions = $9, project_id = $10,
                access_mode = $11
          where id = $12`,
        [...values, event.id],
      );
    } else {
      const row = await queryOne<{ id: string }>(
        `insert into events (name, slug, description, venue, primary_color, companion_mode, is_published, registration_open,
                             max_companions, project_id, access_mode, tenant_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
        [...values, project.tenant_id],
      );
      id = row!.id;
    }
  } catch (err) {
    if (pgCode(err) === "23505") return { fieldErrors: { slug: "Ese enlace ya lo usa otro evento" } };
    console.error("[saveEvent]", err);
    return { message: "No se pudo guardar el evento." };
  }

  const logo = fd.get("logo");
  if (logo instanceof File && logo.size > 0) {
    const url = await uploadLogo(id, logo);
    if (typeof url !== "string") {
      if (!eventId) redirect(`/admin/eventos/${id}?creado=1&logo=error`);
      return { fieldErrors: { logo: url.error } };
    }
    await query("update events set logo_url = $2 where id = $1", [id, url]);
    await refreshLogoAnalysis(id);
  } else if (fd.get("removeLogo") === "on") {
    await query("update events set logo_url = null where id = $1", [id]);
    await refreshLogoAnalysis(id);
  }

  revalidatePath("/admin");
  revalidatePath(`/admin/eventos/${id}`);
  revalidatePath(`/evento/${d.slug}`);
  if (!eventId) redirect(`/admin/eventos/${id}?creado=1`);
  return { ok: true, message: "Cambios guardados." };
}

// -------------------------------------------------------------------------------------
// Fechas y aforo
// -------------------------------------------------------------------------------------
const dateSchema = z
  .object({
    eventId: z.string().uuid(),
    eventDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha no válida"),
    startsAt: z.string().regex(/^\d{2}:\d{2}$/, "Hora no válida"),
    endsAt: z.string().regex(/^\d{2}:\d{2}$/, "Hora no válida"),
    label: z.string().trim().max(80).optional(),
    capacity: z.coerce.number().int().min(1, "Mínimo 1").max(100_000),
  })
  .refine((d) => d.endsAt > d.startsAt, { path: ["endsAt"], message: "Debe ser posterior al inicio" });

export async function addEventDate(_: FormState, fd: FormData): Promise<FormState> {
  const parsed = dateSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { fieldErrors: flattenErrors(parsed.error) };
  const d = parsed.data;
  await requireEvent(d.eventId, "admin");

  try {
    await query(
      `insert into event_dates (event_id, event_day, starts_at, ends_at, label, capacity) values ($1, $2, $3, $4, $5, $6)`,
      [d.eventId, d.eventDay, d.startsAt, d.endsAt, d.label || null, d.capacity],
    );
  } catch (err) {
    if (pgCode(err) === "23505") return { message: "Ya existe una fecha con ese día y hora de inicio." };
    console.error("[addEventDate]", err);
    return { message: "No se pudo agregar la fecha." };
  }

  revalidatePath(`/admin/eventos/${d.eventId}`);
  return { ok: true };
}

/** Edita todo de una fecha: día, horario, etiqueta y aforo. Los confirmados de esa fecha la siguen. */
export async function updateEventDate(_: FormState, fd: FormData): Promise<FormState> {
  const dateId = str(fd, "dateId") ?? "";
  if (!UUID.test(dateId)) return { message: "Fecha no válida." };
  const parsed = dateSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { fieldErrors: flattenErrors(parsed.error) };
  const d = parsed.data;
  await requireEvent(d.eventId, "admin");

  try {
    const res = await query<{ id: string }>(
      `update event_dates set event_day = $3, starts_at = $4, ends_at = $5, label = $6, capacity = $7
        where id = $1 and event_id = $2 returning id`,
      [dateId, d.eventId, d.eventDay, d.startsAt, d.endsAt, d.label || null, d.capacity],
    );
    if (!res.length) return { message: "La fecha ya no existe." };
  } catch (err) {
    if (pgCode(err) === "23505") return { message: "Ya existe otra fecha con ese día y hora de inicio." };
    if (pgCode(err) === "23514") return { fieldErrors: { capacity: "No puede ser menor que los cupos ya ocupados" } };
    console.error("[updateEventDate]", err);
    return { message: "No se pudo guardar la fecha." };
  }

  revalidatePath(`/admin/eventos/${d.eventId}`);
  revalidatePath("/evento/[slug]", "page");
  return { ok: true, message: "Fecha actualizada." };
}

/** Programa (o quita) el cierre de inscripciones de una fecha. La hora se toma en la zona del evento. */
export async function scheduleDateClose(_: FormState, fd: FormData): Promise<FormState> {
  const eventId = str(fd, "eventId") ?? "";
  const dateId = str(fd, "dateId") ?? "";
  const closesAt = fd.get("clear") === "1" ? "" : (str(fd, "closesAt") ?? "");
  if (!UUID.test(dateId)) return { message: "Fecha no válida." };
  const { event } = await requireEvent(eventId, "admin");
  if (closesAt && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(closesAt)) return { fieldErrors: { closesAt: "Elige fecha y hora" } };

  const res = await query<{ id: string }>(
    `update event_dates
        set registration_closes_at = case when $3 = '' then null else ($3::timestamp at time zone $4) end
      where id = $1 and event_id = $2 returning id`,
    [dateId, event.id, closesAt, event.timezone],
  );
  if (!res.length) return { message: "La fecha ya no existe." };
  revalidatePath(`/admin/eventos/${event.id}`);
  revalidatePath("/evento/[slug]", "page");
  return { ok: true, message: closesAt ? "Cierre programado." : "Cierre quitado: las inscripciones siguen abiertas." };
}

export async function deleteEventDate(fd: FormData) {
  const eventId = str(fd, "eventId") ?? "";
  const dateId = str(fd, "dateId") ?? "";
  if (!UUID.test(dateId)) return;
  await requireEvent(eventId, "admin");
  // Solo fechas sin inscritos (la FK con ON DELETE RESTRICT también lo protege)
  await query("delete from event_dates where id = $1 and event_id = $2 and registered_count = 0", [dateId, eventId]).catch(
    () => {},
  );
  revalidatePath(`/admin/eventos/${eventId}`);
}

// -------------------------------------------------------------------------------------
// Registros
// -------------------------------------------------------------------------------------
export async function cancelRegistration(fd: FormData) {
  const eventId = str(fd, "eventId") ?? "";
  const registrationId = str(fd, "registrationId") ?? "";
  if (!UUID.test(registrationId)) return;
  await requireEvent(eventId, "admin");

  const owns = await queryOne("select 1 from registrations where id = $1 and event_id = $2", [registrationId, eventId]);
  if (!owns) return;
  try {
    await query("select cancel_registration($1)", [registrationId]);
  } catch (err) {
    if (!pgMessage(err).includes("ALREADY_CHECKED_IN")) console.error("[cancelRegistration]", err);
  }
  revalidatePath(`/admin/eventos/${eventId}`);
}

// -------------------------------------------------------------------------------------
// Enlace de acreditación
// -------------------------------------------------------------------------------------
/** Crea un enlace nuevo; el anterior deja de funcionar de inmediato. */
export async function regenerateCheckinKey(fd: FormData) {
  const eventId = str(fd, "eventId") ?? "";
  await requireEvent(eventId, "admin");
  await query("update events set checkin_key = replace(gen_random_uuid()::text, '-', '') where id = $1", [eventId]);
  revalidatePath(`/admin/eventos/${eventId}`);
}
