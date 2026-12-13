"use server";

import { z } from "zod";
import { checkinAccess } from "@/lib/auth";
import { pgMessage, query, queryOne } from "@/lib/db";
import type { Registration } from "@/lib/types";

/** Estado visual de una validación */
export type LookupState =
  | "DENIED"
  | "VALID" //            verde: hay personas pendientes de ingresar
  | "ALREADY_IN" //       rojo: todos ya ingresaron (se muestra a qué hora)
  | "WRONG_DATE" //       rojo: registrado para otra fecha
  | "CANCELLED" //        rojo
  | "NOT_FOUND" //        rojo
  | "FULL" //             rojo: aforo completo (evento solo asistencia)
  | "NO_ACCESS"; //       rojo: el enlace de acreditación ya no es válido

export interface CheckinCompanion {
  id: string;
  fullName: string;
  documentType: string | null;
  documentNumber: string | null;
  checkedInAt: string | null;
  /** Documento en la lista negra: no puede ingresar */
  blocked?: boolean;
  /** Datos del invitado que vienen en la base (sexo, edad…) */
  extra?: Record<string, string>;
}

export interface CheckinPerson {
  id: string;
  fullName: string;
  documentType: string;
  documentNumber: string;
  employeeCode: string | null;
  email: string | null;
  company: string | null;
  jobTitle: string | null;
  holderCheckedInAt: string | null;
  companions: CheckinCompanion[];
  eventDateId: string;
  status: Registration["status"];
  /** Invitado de la base aún sin inscripción (evento «solo asistencia»): se inscribe al verificarlo */
  fromBase?: boolean;
  blocked?: boolean;
  withoutDocument?: boolean;
  noRaffle?: boolean;
  /** Datos de la base de invitados elegidos para mostrarse al acreditar */
  details?: { label: string; value: string }[];
}

export interface LookupResult {
  state: LookupState;
  person: CheckinPerson | null;
  /** Fecha real del registro cuando state = WRONG_DATE */
  registeredDay?: string;
  /** Personas que ingresaron en esta operación */
  justCheckedIn?: number;
}

/** Inscripción + acompañantes (json) */
/** Datos de la base elegidos para acreditación de un invitado «i», en el orden configurado */
const DETAILS_OF_INVITEE = `coalesce((select json_agg(json_build_object('label', invitee_field_label(f.h), 'value', invitee_field(i, f.h)) order by f.n)
                          from events e cross join unnest(e.checkin_fields) with ordinality as f(h, n)
                         where e.id = i.event_id and coalesce(invitee_field(i, f.h), '') <> ''), '[]')`;

const SELECT = `
  select r.id, r.event_date_id, r.full_name, r.document_type, r.document_number, r.employee_code, r.email,
         r.company, r.job_title, r.holder_checked_in_at, r.status,
         coalesce((select json_agg(json_build_object(
                     'id', c.id, 'fullName', c.full_name, 'documentType', c.document_type,
                     'documentNumber', c.document_number, 'checkedInAt', c.checked_in_at,
                     'blocked', c.document_number is not null and event_document_blocked(r.event_id, c.document_number),
                     'extra', c.extra) order by c.position)
                     from companions c where c.registration_id = r.id), '[]') as companions,
         -- Datos de la base elegidos para acreditación, en el orden configurado
         coalesce((select json_agg(json_build_object('label', invitee_field_label(f.h), 'value', invitee_field(i, f.h)) order by f.n)
                     from events e
                     join invitees i on i.id = r.invitee_id
                     cross join unnest(e.checkin_fields) with ordinality as f(h, n)
                    where e.id = r.event_id and coalesce(invitee_field(i, f.h), '') <> ''), '[]') as details,
         event_document_blocked(r.event_id, r.document_number) as blocked,
         coalesce((select i.no_raffle from invitees i where i.id = r.invitee_id), false) as no_raffle
    from registrations r`;

type Row = Pick<
  Registration,
  | "id"
  | "event_date_id"
  | "full_name"
  | "document_type"
  | "document_number"
  | "employee_code"
  | "email"
  | "company"
  | "job_title"
  | "holder_checked_in_at"
  | "status"
> & { blocked: boolean; no_raffle: boolean; companions: CheckinCompanion[]; details: { label: string; value: string }[] };

function toPerson(r: Row): CheckinPerson {
  return {
    id: r.id,
    fullName: r.full_name,
    documentType: r.document_type,
    documentNumber: r.document_number.startsWith("SD-") ? "" : r.document_number,
    withoutDocument: r.document_number.startsWith("SD-"),
    noRaffle: r.no_raffle || r.document_number.startsWith("SD-L-"),
    employeeCode: r.employee_code,
    email: r.email,
    company: r.company,
    jobTitle: r.job_title,
    holderCheckedInAt: r.holder_checked_in_at,
    companions: r.companions.map((c) => ({
      ...c,
      checkedInAt: c.checkedInAt ? new Date(c.checkedInAt).toISOString() : null,
    })),
    eventDateId: r.event_date_id,
    status: r.status,
    details: r.details,
    blocked: r.blocked,
  };
}

function evaluate(r: Row, eventDateId: string): LookupState {
  if (r.blocked) return "DENIED";
  if (r.status === "CANCELADO") return "CANCELLED";
  if (r.event_date_id !== eventDateId) return "WRONG_DATE";
  const pending = !r.holder_checked_in_at || r.companions.some((c) => !c.checkedInAt && !c.blocked);
  return pending ? "VALID" : "ALREADY_IN";
}

const LOG_RESULT: Partial<Record<LookupState, string>> = {
  ALREADY_IN: "YA_INGRESO",
  WRONG_DATE: "FECHA_INCORRECTA",
  CANCELLED: "CANCELADO",
  NOT_FOUND: "NO_ENCONTRADO",
};

const KEY = z.string().regex(/^[a-f0-9]{32}$/).optional();
const METHOD = z.enum(["QR", "DOCUMENTO", "BUSQUEDA"]).default("BUSQUEDA");

const lookupSchema = z.object({
  eventId: z.string().uuid(),
  key: KEY,
  eventDateId: z.string().uuid(),
  token: z.string().optional(),
  registrationId: z.string().uuid().optional(),
  /** Invitado de la base elegido en la búsqueda (evento «solo asistencia») */
  inviteeId: z.string().uuid().optional(),
  /** DNI / documento (titular o acompañante) o código de vendedor, búsqueda exacta */
  code: z.string().trim().max(40).optional(),
  /** Varios candidatos (pistola lectora / DNI): se usa el primero que exista */
  codes: z.array(z.string().trim().min(3).max(40)).max(6).optional(),
  method: METHOD,
});

/**
 * Valida un QR, un documento / código de vendedor exacto o un registro elegido en la búsqueda.
 * No marca ingresos. Las lecturas por QR o documento quedan en la bitácora (incluidas las alertas).
 */
export async function lookupRegistration(input: z.input<typeof lookupSchema>): Promise<LookupResult> {
  const { eventId, eventDateId, token, registrationId, inviteeId, code, codes, method, key } = lookupSchema.parse(input);
  const access = await checkinAccess(eventId, key);
  if (!access) return { state: "NO_ACCESS", person: null };

  let row: Row | null = null;
  // Invitado de la base aún sin inscripción (solo asistencia): se muestra sin crear nada hasta confirmar el ingreso
  let basePerson: string | null = null;
  if (inviteeId) {
    const blocked = await queryOne("select 1 from invitees where id = $1 and event_id = $2 and event_document_blocked(event_id, document_number)", [inviteeId, eventId]);
    if (blocked) return deny(eventId, eventDateId, access.employeeId, method, null);
    if (await attendanceOnly(eventId)) {
      row = await registrationOfInvitee(eventId, inviteeId);
      if (!row) basePerson = inviteeId;
    }
  } else if (registrationId) {
    row = await queryOne<Row>(`${SELECT} where r.event_id = $1 and r.id = $2`, [eventId, registrationId]);
  } else if (token && /^[a-f0-9]{32}$/i.test(token)) {
    row = await queryOne<Row>(`${SELECT} where r.event_id = $1 and r.token = $2`, [eventId, token.toLowerCase()]);
  } else if (code || codes?.length) {
    const candidates = code ? [code] : codes!;
    const denied = await queryOne<{ c: string }>("select c from unnest($2::text[]) c where event_document_blocked($1, c) limit 1", [eventId, candidates]);
    if (denied) return deny(eventId, eventDateId, access.employeeId, method, denied.c);
    for (const candidate of candidates) {
      row = await findByCode(eventId, eventDateId, candidate);
      if (row) break;
    }
    // Solo asistencia: si no tiene inscripción pero está en la base, se muestra; se inscribe al confirmar el ingreso
    if (!row && (await attendanceOnly(eventId))) {
      for (const candidate of code ? [code] : codes!) {
        const inv = await findInvitee(eventId, candidate);
        if (!inv) continue;
        row = await registrationOfInvitee(eventId, inv);
        if (!row) basePerson = inv;
        break;
      }
    }
  }
  if (basePerson) return previewFromBase(eventId, eventDateId, basePerson);

  const state: LookupState = row ? evaluate(row, eventDateId) : "NOT_FOUND";
  const logged = code ?? codes?.[0];

  // Bitácora de lecturas en el ingreso (no de búsquedas por nombre)
  if (method !== "BUSQUEDA" && LOG_RESULT[state]) {
    await query(
      `insert into checkin_log (event_id, event_date_id, registration_id, employee_id, result, method, detail)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [eventId, eventDateId, row?.id ?? null, access.employeeId, LOG_RESULT[state], method, row ? null : maskCode(logged ?? "QR")],
    );
  }

  if (!row) return { state: "NOT_FOUND", person: null };
  let registeredDay: string | undefined;
  if (state === "WRONG_DATE") {
    const d = await queryOne<{ event_day: string }>("select event_day from event_dates where id = $1", [row.event_date_id]);
    registeredDay = d?.event_day;
  }
  return { state, person: toPerson(row), registeredDay };
}

/** Inscripción por documento (titular o acompañante) o código de trabajador; prioriza la fecha activa. */
function findByCode(eventId: string, eventDateId: string, code: string) {
  const doc = code.toUpperCase().replace(/[\s.-]/g, "");
  return queryOne<Row>(
      `${SELECT}
        where r.event_id = $1
          and (r.document_number = $2 or upper(r.employee_code) = upper($3)
               or regexp_replace(upper(r.employee_code), '[[:space:].-]', '', 'g') = $2
               or exists (select 1 from companions c where c.registration_id = r.id and c.document_number = $2))
        order by (r.status = 'CANCELADO'), (r.event_date_id <> $4), r.created_at desc
        limit 1`,
      [eventId, doc, code.trim(), eventDateId],
    );
}

async function attendanceOnly(eventId: string) {
  const e = await queryOne<{ access_mode: string }>("select access_mode from events where id = $1", [eventId]);
  return e?.access_mode === "ASISTENCIA";
}

/** Invitado de la base por documento o código (exacto) */
async function findInvitee(eventId: string, code: string) {
  const doc = code.toUpperCase().replace(/[\s.-]/g, "");
  const inv = await queryOne<{ id: string }>(
    `select id from invitees
      where event_id = $1
        and (document_number = $2 or upper(employee_code) = upper($3)
             or regexp_replace(upper(employee_code), '[[:space:].-]', '', 'g') = $2
             -- También por el DNI de uno de sus invitados de la base
             or exists (select 1 from jsonb_array_elements(companions) c where c ->> 'document_number' = $2))
      limit 1`,
    [eventId, doc, code.trim()],
  );
  return inv?.id ?? null;
}

/** Inscripción vigente de un invitado de la base, si ya la tiene (con sus invitados de la base). */
async function registrationOfInvitee(eventId: string, inviteeId: string) {
  // Inscripciones anteriores a la carga de sus invitados: se completan
  await query(
    `select attach_base_companions(r.id) from registrations r join invitees i on i.id = r.invitee_id
      where r.event_id = $1 and r.invitee_id = $2 and r.status <> 'CANCELADO'
        and jsonb_array_length(i.companions) > (select count(*) from companions c where c.registration_id = r.id)`,
    [eventId, inviteeId],
  );
  return queryOne<Row>(
    `${SELECT} where r.event_id = $1 and r.invitee_id = $2 order by (r.status = 'CANCELADO'), r.created_at desc limit 1`,
    [eventId, inviteeId],
  );
}

/** Lectura de un documento bloqueado: queda en la bitácora y se muestra «Ingreso denegado». */
async function deny(eventId: string, eventDateId: string, employeeId: string | null, method: string, code: string | null): Promise<LookupResult> {
  if (method !== "BUSQUEDA") {
    await query(
      `insert into checkin_log (event_id, event_date_id, employee_id, result, method, detail)
       values ($1, $2, $3, 'DENEGADO', $4, $5)`,
      [eventId, eventDateId, employeeId, method, code ? maskCode(code) : null],
    );
  }
  return { state: "DENIED", person: null };
}

/**
 * Evento «solo asistencia»: muestra al invitado de la base tal como está, sin inscribirlo.
 * La inscripción se crea recién al confirmar el ingreso (así una consulta no ocupa aforo).
 */
async function previewFromBase(eventId: string, eventDateId: string, inviteeId: string): Promise<LookupResult> {
  const i = await queryOne<{
    id: string; full_name: string; document_type: string; document_number: string; employee_code: string | null;
    email: string | null; company: string | null; job_title: string | null; event_date_id: string | null;
    details: { label: string; value: string }[]; event_day: string | null; full: boolean; no_raffle: boolean;
    companions: { full_name: string; document_type: string | null; document_number: string | null; extra?: Record<string, string> }[];
  }>(
    `select i.id, i.full_name, i.document_type, i.document_number, i.employee_code, i.email, i.company, i.job_title, i.event_date_id, i.no_raffle,
            i.companions, ${DETAILS_OF_INVITEE} as details,
            (select event_day from event_dates where id = i.event_date_id) as event_day,
            (select registered_count >= capacity from event_dates where id = coalesce(i.event_date_id, $3)) as full
       from invitees i where i.id = $1 and i.event_id = $2`,
    [inviteeId, eventId, eventDateId],
  );
  if (!i) return { state: "NOT_FOUND", person: null };
  const person: CheckinPerson = {
    id: i.id, fullName: i.full_name, documentType: i.document_type,
    documentNumber: i.document_number.startsWith("SD-") ? "" : i.document_number,
    withoutDocument: i.document_number.startsWith("SD-"), noRaffle: i.no_raffle || i.document_number.startsWith("SD-L-"),
    employeeCode: i.employee_code, email: i.email, company: i.company, jobTitle: i.job_title,
    // Invitados de la base (aún sin inscripción): se identifican por su posición hasta confirmar el ingreso
    holderCheckedInAt: null,
    companions: i.companions.map((c, n) => ({
      id: `base-${n}`, fullName: c.full_name, documentType: c.document_type, documentNumber: c.document_number,
      checkedInAt: null, extra: c.extra ?? {},
    })),
    eventDateId: i.event_date_id ?? eventDateId,
    status: "REGISTRADO", fromBase: true, details: i.details,
  };
  if (i.event_date_id && i.event_date_id !== eventDateId) return { state: "WRONG_DATE", person, registeredDay: i.event_day ?? undefined };
  if (i.full) return { state: "FULL", person: null };
  return { state: "VALID", person };
}

/** Inscribe al invitado de la base (solo asistencia) justo antes de marcar su ingreso. */
async function enrollFromBase(eventId: string, eventDateId: string, inviteeId: string): Promise<{ id: string } | "FULL" | "DENIED" | null> {
  const existing = await registrationOfInvitee(eventId, inviteeId);
  if (existing) return { id: existing.id };
  const inv = await queryOne<{ event_date_id: string | null; document_type: string; document_number: string; full_name: string; blocked: boolean }>(
    "select event_date_id, document_type, document_number, full_name, event_document_blocked(event_id, document_number) as blocked from invitees where id = $1 and event_id = $2",
    [inviteeId, eventId],
  );
  if (!inv) return null;
  if (inv.blocked) return "DENIED";
  try {
    await query(
      "select * from register_attendee($1, $2, $3, null, null, $4::document_type, $5, null, null, null, '[]'::jsonb, true)",
      [inv.event_date_id ?? eventDateId, inviteeId, inv.full_name, inv.document_type, inv.document_number],
    );
  } catch (err) {
    const code = pgMessage(err);
    if (code === "SOLD_OUT") return "FULL";
    if (code !== "DUPLICATE") throw err; // otro promotor lo inscribió al mismo tiempo
  }
  const row = await registrationOfInvitee(eventId, inviteeId);
  return row ? { id: row.id } : null;
}

/** "12345678" → "•••••678" (la bitácora no guarda documentos de personas no inscritas) */
function maskCode(v: string) {
  const s = v.trim();
  return s.length <= 3 ? s : "•".repeat(Math.min(s.length - 3, 6)) + s.slice(-3);
}

const searchSchema = z.object({
  eventId: z.string().uuid(),
  key: KEY,
  q: z.string().trim().min(2).max(80),
  eventDateId: z.string().uuid().optional(),
});

/**
 * Búsqueda predictiva por nombre, correo, documento o código de vendedor (titular o acompañantes).
 * Devuelve null si el enlace de acreditación ya no tiene acceso.
 */
export async function searchRegistrations(input: z.input<typeof searchSchema>): Promise<CheckinPerson[] | null> {
  const parsed = searchSchema.safeParse(input);
  if (!parsed.success) return [];
  const { eventId, q, key, eventDateId } = parsed.data;
  if (!(await checkinAccess(eventId, key))) return null;

  // Escapa comodines de LIKE; los valores van parametrizados
  const term = q.replace(/[\\%_]/g, (c) => "\\" + c).replace(/\s+/g, " ").trim();
  if (!term) return [];
  const doc = q.toUpperCase().replace(/[^A-Z0-9]/g, "");

  const rows = await query<Row>(
    `${SELECT}
      where r.event_id = $1
        and (r.full_name ilike '%' || $2 || '%'
          or r.email ilike '%' || $2 || '%'
          or ($3 <> '' and (r.document_number like $3 || '%' or upper(r.employee_code) like $3 || '%'))
          or exists (select 1 from companions c where c.registration_id = r.id
                      and (c.full_name ilike '%' || $2 || '%' or ($3 <> '' and c.document_number like $3 || '%'))))
      order by r.full_name
      limit 15`,
    [eventId, term, doc],
  );
  const people = rows.map(toPerson);

  // Solo asistencia: también los invitados de la base que aún no ingresan
  if (people.length < 15) {
    const allowBase = await attendanceOnly(eventId);
    const base = await query<{
      id: string; full_name: string; document_type: string; document_number: string; employee_code: string | null;
      email: string | null; company: string | null; job_title: string | null; event_date_id: string | null;
      details: { label: string; value: string }[];
      blocked: boolean;
      no_raffle: boolean;
    }>(
      `select i.id, i.full_name, i.document_type, i.document_number, i.employee_code, i.email, i.company, i.job_title, i.event_date_id, i.no_raffle,
              event_document_blocked(i.event_id, i.document_number) as blocked,
              ${DETAILS_OF_INVITEE} as details
         from invitees i
        where i.event_id = $1
          and ($5 or event_document_blocked(i.event_id, i.document_number))
          and not exists (select 1 from registrations r where r.invitee_id = i.id)
          and (i.full_name ilike '%' || $2 || '%'
            or ($3 <> '' and (i.document_number like $3 || '%' or upper(i.employee_code) like $3 || '%')))
        order by i.full_name
        limit $4`,
      [eventId, term, doc, 15 - people.length, allowBase],
    );
    for (const i of base) {
      people.push({
        id: i.id, fullName: i.full_name, documentType: i.document_type,
        documentNumber: i.document_number.startsWith("SD-") ? "" : i.document_number,
        withoutDocument: i.document_number.startsWith("SD-"), noRaffle: i.no_raffle || i.document_number.startsWith("SD-L-"),
        employeeCode: i.employee_code, email: i.email, company: i.company, jobTitle: i.job_title,
        holderCheckedInAt: null, companions: [], eventDateId: i.event_date_id ?? eventDateId ?? "",
        status: "REGISTRADO", fromBase: true, details: i.details, blocked: i.blocked,
      });
    }
    people.sort((a, b) => a.fullName.localeCompare(b.fullName, "es"));
  }
  return people;
}

const checkInSchema = z.object({
  eventId: z.string().uuid(),
  key: KEY,
  eventDateId: z.string().uuid(),
  /** Inscripción a acreditar, o invitado de la base (solo asistencia) que se inscribe en este momento */
  registrationId: z.string().uuid().optional(),
  inviteeId: z.string().uuid().optional(),
  holder: z.boolean(),
  // Ids de acompañantes, o «base-N» para los invitados de la base de quien se inscribe en este momento
  companionIds: z.array(z.string().regex(/^([0-9a-f-]{36}|base-\d{1,2})$/i)).max(10).default([]),
  method: METHOD,
});

/**
 * Marca el ingreso del titular y/o de los acompañantes elegidos. La función SQL bloquea la fila,
 * evita el doble ingreso aunque dos promotores lean el mismo QR y registra quién acreditó.
 */
export async function performCheckIn(input: z.input<typeof checkInSchema>): Promise<LookupResult> {
  const { eventId, eventDateId, inviteeId, holder, method, key } = checkInSchema.parse(input);
  let { companionIds } = checkInSchema.parse(input);
  let { registrationId } = checkInSchema.parse(input);
  const access = await checkinAccess(eventId, key);
  if (!access) return { state: "NO_ACCESS", person: null };

  if (!registrationId && inviteeId) {
    if (!(await attendanceOnly(eventId))) return { state: "NOT_FOUND", person: null };
    const enrolled = await enrollFromBase(eventId, eventDateId, inviteeId);
    if (enrolled === "FULL") return { state: "FULL", person: null };
    if (enrolled === "DENIED") return deny(eventId, eventDateId, access.employeeId, method, null);
    if (!enrolled) return { state: "NOT_FOUND", person: null };
    registrationId = enrolled.id;
    // Sus invitados de la base pasan a la inscripción; «base-N» se traduce al acompañante real
    await query("select attach_base_companions($1)", [registrationId]);
    if (companionIds.some((c) => c.startsWith("base-"))) {
      const inv = await queryOne<{ companions: { full_name: string }[] }>("select companions from invitees where id = $1", [inviteeId]);
      const real = await query<{ id: string; full_name: string }>(
        "select id, full_name from companions where registration_id = $1 order by position",
        [registrationId],
      );
      companionIds = companionIds.flatMap((c) => {
        if (!c.startsWith("base-")) return [c];
        const name = inv?.companions[Number(c.slice(5))]?.full_name?.trim().toLowerCase();
        const match = real.find((x) => x.full_name.trim().toLowerCase() === name);
        return match ? [match.id] : [];
      });
    }
  }
  if (!registrationId) return { state: "NOT_FOUND", person: null };
  companionIds = companionIds.filter((c) => !c.startsWith("base-"));

  // El registro debe pertenecer al evento autorizado
  const owns = await queryOne("select 1 from registrations where id = $1 and event_id = $2", [registrationId, eventId]);
  if (!owns) return { state: "NOT_FOUND", person: null };

  const res = await queryOne<{ r: { result: string; persons?: number } }>(
    "select check_in($1, $2, $3, $4::uuid[], $5, $6, $7) as r",
    [registrationId, eventDateId, holder, companionIds, access.userId, access.employeeId, method],
  );

  if (res?.r.result === "DENIED") return deny(eventId, eventDateId, access.employeeId, method, null);

  const fresh = await lookupRegistration({ eventId, eventDateId, registrationId, key });
  return { ...fresh, justCheckedIn: res?.r.result === "OK" ? (res.r.persons ?? 1) : 0 };
}

export interface DateStats {
  capacity: number;
  seatsTaken: number;
  registrations: number;
  peopleCheckedIn: number;
}

export async function getDateStats(eventId: string, eventDateId: string, key?: string): Promise<DateStats | null> {
  if (!/^[0-9a-f-]{36}$/i.test(eventDateId)) return null;
  if (!(await checkinAccess(eventId, key))) return null;
  const row = await queryOne<{ capacity: number; seats_taken: number; registrations: number; people_checked_in: number }>(
    `select capacity, seats_taken, registrations, people_checked_in
       from event_date_stats where event_date_id = $1 and event_id = $2`,
    [eventDateId, eventId],
  );
  if (!row) return null;
  // Solo asistencia: la meta es la base de invitados de la fecha (aún no hay inscripciones previas)
  let expected = row.seats_taken;
  if (await attendanceOnly(eventId)) {
    const base = await queryOne<{ n: number }>(
      `select count(*)::int as n from invitees
        where event_id = $1 and (event_date_id = $2
          or (event_date_id is null and (select count(*) from event_dates where event_id = $1) = 1))`,
      [eventId, eventDateId],
    );
    expected = Math.max(base?.n ?? 0, row.people_checked_in);
  }
  return {
    capacity: row.capacity,
    seatsTaken: expected,
    registrations: Number(row.registrations),
    peopleCheckedIn: Number(row.people_checked_in),
  };
}
