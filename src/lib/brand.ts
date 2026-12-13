import { paletteFromImage } from "./palette-core.mjs";
import { query, queryOne } from "./db";

/** Analiza el logo del evento y guarda el resultado (al subir o cambiar el logo). */
export async function refreshLogoAnalysis(eventId: string) {
  const e = await queryOne<{ logo_url: string | null }>("select logo_url from events where id = $1", [eventId]);
  if (!e?.logo_url) {
    await query("update events set logo_analysis = null, logo_analysis_source = null where id = $1", [eventId]);
    return;
  }
  try {
    let data: Buffer | null = null;
    const asset = e.logo_url.match(/\/api\/assets\/([0-9a-f-]{36})/i);
    if (asset) data = (await queryOne<{ data: Buffer }>("select data from assets where id = $1", [asset[1]]))?.data ?? null;
    else if (/^https:\/\//.test(e.logo_url)) {
      const res = await fetch(e.logo_url, { signal: AbortSignal.timeout(8000) });
      if (res.ok) data = Buffer.from(await res.arrayBuffer());
    }
    if (!data) return;
    const sharp = (await import("sharp")).default;
    const analysis = await paletteFromImage(data, sharp);
    await query("update events set logo_analysis = $2, logo_analysis_source = $3 where id = $1", [eventId, analysis, e.logo_url]);
  } catch (err) {
    console.error("[brand] no se pudo analizar el logo", err);
  }
}
