import sharp from "sharp";
import { revalidatePath } from "next/cache";
import { requireEvent } from "@/lib/auth";
import { query } from "@/lib/db";
import { saveAssetInDb, storageConfigured, uploadPublicFile } from "@/lib/storage";

export const runtime = "nodejs";

const MAX = 20 * 1024 * 1024;

async function store(eventId: string, body: Uint8Array, contentType: string, ext: string) {
  return storageConfigured()
    ? uploadPublicFile(`seating-maps/${eventId}/${Date.now()}.${ext}`, body, contentType)
    : saveAssetInDb(body, contentType);
}

/**
 * Imagen lista para mostrar en WEBP, sin perder nitidez en planos.
 * Una hoja: hasta 4000 px por lado. Varias hojas unidas (imagen alta): hasta 2400 px de ancho y 16000 de alto.
 */
async function toDisplayImage(input: Uint8Array) {
  const meta = await sharp(input, { limitInputPixels: 300_000_000 }).metadata();
  const tall = (meta.height ?? 0) > (meta.width ?? 1) * 1.8;
  return new Uint8Array(
    await sharp(input, { limitInputPixels: 300_000_000, density: 200 })
      .rotate()
      .resize(tall ? { width: 2400, height: 16000, fit: "inside", withoutEnlargement: true } : { width: 4000, height: 4000, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .webp({ quality: 88 })
      .toBuffer(),
  );
}

/**
 * Sube o quita el plano de asientos del evento (administrador o coordinador).
 * Campos: file (imagen o PDF) y, si es PDF, preview (PNG de la 1.ª página generado en el navegador).
 * Va por ruta y no por server action para admitir archivos grandes.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireEvent(id, "supervise");
  const fd = await req.formData();

  if (fd.get("remove") === "1") {
    await query("update events set seating_map_url = null, seating_map_pdf_url = null, seating_map_name = null where id = $1", [id]);
    revalidatePath(`/admin/eventos/${id}`);
    return Response.json({ ok: true });
  }

  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return Response.json({ error: "Selecciona un archivo." }, { status: 400 });
  if (file.size > MAX) return Response.json({ error: "El archivo no debe superar 20 MB." }, { status: 400 });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const name = file.name.slice(0, 120);

  try {
    const isPdf = new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-";
    // PowerPoint moderno (.pptx, .ppsx, .pptm…) es un ZIP; se guarda como presentación para descargarla
    const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
    const isPptx = zip && /\.(pptx|ppsx|pptm|ppsm|potx|potm)$/i.test(name);
    const isDocx = zip && /\.(docx|docm|dotx|dotm)$/i.test(name);
    if (isPdf || isPptx || isDocx) {
      const preview = fd.get("preview");
      if (!(preview instanceof File) || preview.size === 0) {
        return Response.json({ error: `No se pudo leer el ${isPdf ? "PDF" : isPptx ? "PowerPoint" : "Word"}. Prueba con una imagen (JPG o PNG).` }, { status: 400 });
      }
      const image = await toDisplayImage(new Uint8Array(await preview.arrayBuffer()));
      const [imageUrl, pdfUrl] = await Promise.all([
        store(id, image, "image/webp", "webp"),
        isPdf
          ? store(id, bytes, "application/pdf", "pdf")
          : isPptx
            ? store(id, bytes, "application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx")
            : store(id, bytes, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"),
      ]);
      await query("update events set seating_map_url = $2, seating_map_pdf_url = $3, seating_map_name = $4 where id = $1", [id, imageUrl, pdfUrl, name]);
    } else {
      let image: Uint8Array;
      try {
        image = await toDisplayImage(bytes);
      } catch {
        return Response.json({ error: "Formato no reconocido. Sube una imagen (JPG, PNG, WEBP, GIF, TIFF, SVG…) o un PDF." }, { status: 400 });
      }
      const imageUrl = await store(id, image, "image/webp", "webp");
      await query("update events set seating_map_url = $2, seating_map_pdf_url = null, seating_map_name = $3 where id = $1", [id, imageUrl, name]);
    }
  } catch (err) {
    console.error("[seating-map]", err);
    return Response.json({ error: "No se pudo guardar el plano. Inténtalo otra vez." }, { status: 500 });
  }
  revalidatePath(`/admin/eventos/${id}`);
  return Response.json({ ok: true });
}
