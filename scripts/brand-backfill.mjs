// Al arrancar: analiza el logo de los eventos que aún no tienen análisis (o cuyo logo cambió).
// Nunca impide que la app arranque.
import sharp from "sharp";
import { createPool } from "./db.mjs";
import { paletteFromImage } from "../src/lib/palette-core.mjs";

if (!process.env.DATABASE_URL) process.exit(0);
const pool = createPool();
try {
  const { rows } = await pool.query(
    `select id, logo_url from events
      where logo_url is not null
        and (logo_analysis is null or logo_analysis_source is distinct from logo_url or coalesce((logo_analysis->>'version')::int, 0) < 2)`,
  );
  for (const e of rows) {
    try {
      let data = null;
      const asset = e.logo_url.match(/\/api\/assets\/([0-9a-f-]{36})/i);
      if (asset) data = (await pool.query("select data from assets where id = $1", [asset[1]])).rows[0]?.data ?? null;
      else if (/^https:\/\//.test(e.logo_url)) {
        const res = await fetch(e.logo_url, { signal: AbortSignal.timeout(8000) });
        if (res.ok) data = Buffer.from(await res.arrayBuffer());
      }
      if (!data) continue;
      const analysis = await paletteFromImage(data, sharp);
      await pool.query("update events set logo_analysis = $2, logo_analysis_source = $3 where id = $1", [e.id, analysis, e.logo_url]);
      console.log(`[brand] ${e.id}: ${analysis.detected.join(", ") || "monocromático"}`);
    } catch (err) {
      console.error(`[brand] no se pudo analizar el logo de ${e.id}:`, err.message);
    }
  }
} catch (err) {
  console.error("[brand] análisis omitido:", err.message);
} finally {
  await pool.end();
}
