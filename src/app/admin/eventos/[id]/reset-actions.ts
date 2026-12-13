"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { transaction } from "@/lib/db";
import type { FormState } from "@/app/admin/actions";

const UUID = /^[0-9a-f-]{36}$/i;
const RESET_WORD = "REINICIAR";

/**
 * Reinicia un evento después de las pruebas (solo administrador).
 *  - "registros": borra confirmaciones, acompañantes e ingresos, y devuelve los cupos. Conserva la base de invitados.
 *  - "todo": además borra la base de invitados, para volver a cargar el Excel.
 * Se conservan el evento, sus fechas y aforos, la configuración y el personal.
 */
export async function resetEvent(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  const eventId = String(fd.get("eventId") ?? "");
  const scope = String(fd.get("scope") ?? "");
  const confirm = String(fd.get("confirm") ?? "").trim().toUpperCase();
  if (!UUID.test(eventId) || (scope !== "registros" && scope !== "todo")) return { message: "Datos no válidos." };
  if (confirm !== RESET_WORD) return { fieldErrors: { confirm: `Escribe ${RESET_WORD} para confirmar` } };

  const counts = await transaction(async (client) => {
    const log = await client.query("delete from checkin_log where event_id = $1", [eventId]);
    const regs = await client.query("delete from registrations where event_id = $1", [eventId]); // acompañantes en cascada
    await client.query("update event_dates set registered_count = 0 where event_id = $1", [eventId]);
    const inv = scope === "todo" ? await client.query("delete from invitees where event_id = $1", [eventId]) : null;
    if (scope === "todo") {
      await client.query("update events set import_columns = '{}' where id = $1", [eventId]);
      await client.query("delete from event_blacklist where event_id = $1", [eventId]);
    }
    return { log: log.rowCount ?? 0, regs: regs.rowCount ?? 0, inv: inv?.rowCount ?? 0 };
  });

  for (const path of ["", "/dashboard", "/invitados"]) revalidatePath(`/admin/eventos/${eventId}${path}`);
  revalidatePath("/evento/[slug]", "page");
  return {
    ok: true,
    message:
      `Evento reiniciado: ${counts.regs} confirmaciones y ${counts.log} registros de ingreso eliminados; cupos liberados.` +
      (scope === "todo" ? ` Base de invitados y lista negra eliminadas (${counts.inv} invitados). Ya puedes cargar el Excel definitivo.` : " La base de invitados se conservó."),
  };
}

const DELETE_WORD = "ELIMINAR";

/**
 * Elimina el evento por completo (solo administrador): fechas, base de invitados, confirmaciones, ingresos,
 * lista negra, personal asignado, plano y logo. No se puede deshacer.
 */
export async function deleteEvent(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  const eventId = String(fd.get("eventId") ?? "");
  const confirm = String(fd.get("confirm") ?? "").trim().toUpperCase();
  if (!UUID.test(eventId)) return { message: "Datos no válidos." };
  if (confirm !== DELETE_WORD) return { fieldErrors: { confirm: `Escribe ${DELETE_WORD} para confirmar` } };

  await transaction(async (client) => {
    const { rows: [ev] } = await client.query<{ logo_url: string | null; seating_map_url: string | null; seating_map_pdf_url: string | null }>(
      "select logo_url, seating_map_url, seating_map_pdf_url from events where id = $1 for update",
      [eventId],
    );
    if (!ev) return;
    // En orden, para no chocar con las referencias entre inscripciones y fechas
    await client.query("delete from checkin_log where event_id = $1", [eventId]);
    if ((await client.query("select to_regclass('promoter_checkins') as t")).rows[0]?.t) {
      await client.query("delete from promoter_checkins where registration_id in (select id from registrations where event_id = $1)", [eventId]);
    }
    await client.query("delete from registrations where event_id = $1", [eventId]);
    await client.query("delete from invitees where event_id = $1", [eventId]);
    await client.query("delete from event_dates where event_id = $1", [eventId]);
    await client.query("delete from events where id = $1", [eventId]);
    // Archivos guardados en la base (logo y plano) que ya nadie usa
    const assets = [ev.logo_url, ev.seating_map_url, ev.seating_map_pdf_url]
      .map((u) => u?.match(/\/api\/assets\/([0-9a-f-]{36})/i)?.[1])
      .filter((id): id is string => Boolean(id));
    if (assets.length) {
      await client.query(
        `delete from assets a where a.id = any($1::uuid[])
           and not exists (select 1 from events e where e.logo_url = '/api/assets/' || a.id
                              or e.seating_map_url = '/api/assets/' || a.id or e.seating_map_pdf_url = '/api/assets/' || a.id)`,
        [assets],
      );
    }
  });
  revalidatePath("/admin");
  redirect("/admin?eliminado=1");
}
