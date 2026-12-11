"use server";

import { revalidatePath } from "next/cache";
import { requireEvent } from "@/lib/auth";
import { query } from "@/lib/db";

/** Mismo formato que la carga del Excel: sin espacios, puntos ni guiones; DNI con cero inicial. */
function normalizeDocument(raw: string) {
  let d = raw.toUpperCase().replace(/[\s.-]/g, "");
  if (/^\d{5,7}$/.test(d)) d = d.padStart(8, "0");
  return /^[A-Z0-9]{4,40}$/.test(d) ? d : null;
}

/** Agrega documentos a la lista negra (uno por línea, o separados por comas). */
export async function addToBlacklist(eventId: string, text: string): Promise<{ ok: boolean; message: string }> {
  await requireEvent(eventId, "admin");
  const parts = String(text ?? "").split(/[\n,;]+/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return { ok: false, message: "Escribe al menos un número de documento." };
  if (parts.length > 2000) return { ok: false, message: "Máximo 2000 documentos por vez." };
  const valid = [...new Set(parts.map(normalizeDocument).filter((d): d is string => Boolean(d)))];
  const invalid = parts.length - parts.filter((p) => normalizeDocument(p)).length;
  if (!valid.length) return { ok: false, message: "Ningún documento es válido (4 a 40 letras o números)." };
  const res = await query<{ document_number: string }>(
    `insert into event_blacklist (event_id, document_number)
     select $1, d from unnest($2::text[]) d on conflict do nothing returning document_number`,
    [eventId, valid],
  );
  revalidatePath(`/admin/eventos/${eventId}`);
  return {
    ok: true,
    message: `Agregados: ${res.length}.` + (valid.length - res.length ? ` Ya estaban: ${valid.length - res.length}.` : "") + (invalid ? ` No válidos: ${invalid}.` : ""),
  };
}

/** Quita uno o todos los documentos de la lista negra. */
export async function removeFromBlacklist(eventId: string, document: string | null): Promise<{ ok: boolean; message: string }> {
  await requireEvent(eventId, "admin");
  const res = document
    ? await query("delete from event_blacklist where event_id = $1 and document_number = $2 returning 1", [eventId, document])
    : await query("delete from event_blacklist where event_id = $1 returning 1", [eventId]);
  revalidatePath(`/admin/eventos/${eventId}`);
  return { ok: true, message: document ? "Documento quitado de la lista negra." : `Lista negra vaciada (${res.length}).` };
}
