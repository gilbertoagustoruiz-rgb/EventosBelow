"use server";

import { revalidatePath } from "next/cache";
import { requireEvent } from "@/lib/auth";
import { query } from "@/lib/db";

const BUILTIN_KEYS = ["@code", "@company", "@job_title", "@email", "@phone", "@date"];

/** Guarda qué encabezados de la base de invitados se muestran al acreditar (en el orden del Excel). */
export async function saveCheckinFields(eventId: string, fields: string[]): Promise<{ ok: boolean; error?: string }> {
  const { event } = await requireEvent(eventId, "supervise");
  const available = [...BUILTIN_KEYS, ...(event.import_columns ?? [])];
  const chosen = available.filter((h) => fields.includes(h));
  if (chosen.length > 12) return { ok: false, error: "Elige como máximo 12 datos." };
  await query("update events set checkin_fields = $2 where id = $1", [eventId, chosen]);
  revalidatePath(`/admin/eventos/${eventId}`);
  return { ok: true };
}
