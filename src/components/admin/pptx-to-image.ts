"use client";

/**
 * Convierte la primera diapositiva de una presentación PowerPoint (.pptx, .ppsx, .pptm, .potx…)
 * en una imagen PNG, en el navegador.
 * - Si la diapositiva es básicamente una imagen (el plano pegado como foto), se usa esa imagen tal cual.
 * - Si no, se dibuja la diapositiva (formas y textos) y se captura.
 */
const EMU_COVER = 0.6; // la imagen debe cubrir al menos el 60 % de la diapositiva

export async function pptxToImage(file: File): Promise<Blob> {
  const { default: JSZip } = await import("jszip");
  const buffer = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buffer);

  const embedded = await bigPicture(zip).catch(() => null);
  if (embedded) return embedded;
  return renderSlide(buffer);
}

async function firstSlidePath(zip: import("jszip")): Promise<string | null> {
  const pres = await zip.file("ppt/presentation.xml")?.async("text");
  const rels = await zip.file("ppt/_rels/presentation.xml.rels")?.async("text");
  if (pres && rels) {
    const firstId = pres.match(/<p:sldId [^>]*r:id="([^"]+)"/)?.[1];
    const target = firstId
      ? (rels.match(new RegExp(`Id="${firstId}"[^>]*Target="([^"]+)"`))?.[1] ??
        rels.match(new RegExp(`Target="([^"]+)"[^>]*Id="${firstId}"`))?.[1])
      : undefined;
    if (target) return "ppt/" + target.replace(/^\/?ppt\//, "").replace(/^\.\//, "");
  }
  return zip.file("ppt/slides/slide1.xml") ? "ppt/slides/slide1.xml" : null;
}

/** Imagen que ocupa casi toda la primera diapositiva, en su resolución original. */
async function bigPicture(zip: import("jszip")): Promise<Blob | null> {
  const path = await firstSlidePath(zip);
  if (!path) return null;
  const xml = await zip.file(path)?.async("text");
  const pres = await zip.file("ppt/presentation.xml")?.async("text");
  if (!xml || !pres) return null;
  const size = pres.match(/<p:sldSz[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
  if (!size) return null;
  const slideArea = Number(size[1]) * Number(size[2]);

  let best: { id: string; area: number } | null = null;
  for (const pic of xml.match(/<p:pic>[\s\S]*?<\/p:pic>/g) ?? []) {
    const id = pic.match(/r:embed="([^"]+)"/)?.[1];
    const ext = pic.match(/<a:ext cx="(\d+)" cy="(\d+)"/);
    if (!id || !ext) continue;
    const area = Number(ext[1]) * Number(ext[2]);
    if (!best || area > best.area) best = { id, area };
  }
  if (!best || best.area < slideArea * EMU_COVER) return null;

  const relsPath = path.replace(/slides\/(slide\d+\.xml)$/, "slides/_rels/$1.rels");
  const rels = await zip.file(relsPath)?.async("text");
  const target = rels?.match(new RegExp(`Id="${best.id}"[^>]*Target="([^"]+)"`))?.[1]
    ?? rels?.match(new RegExp(`Target="([^"]+)"[^>]*Id="${best.id}"`))?.[1];
  if (!target) return null;
  const media = "ppt/" + target.replace(/^\.\.\//, "").replace(/^\/?ppt\//, "");
  if (!/\.(png|jpe?g|gif|webp|tiff?|bmp)$/i.test(media)) return null; // EMF/WMF: se dibuja la diapositiva
  const data = await zip.file(media)?.async("blob");
  return data ?? null;
}

/** Dibuja la primera diapositiva fuera de pantalla y la captura como PNG. */
async function renderSlide(buffer: ArrayBuffer): Promise<Blob> {
  const [{ init }, { toBlob }] = await Promise.all([import("pptx-preview"), import("html-to-image")]);
  const width = 1920;
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;background:#fff;`;
  document.body.appendChild(host);
  try {
    const previewer = init(host, { width, mode: "slide" });
    await previewer.preview(buffer);
    await new Promise((r) => setTimeout(r, 300)); // imágenes internas
    const slide = (host.querySelector(".pptx-preview-slide-wrapper") ?? host.querySelector("[class*=slide]") ?? host) as HTMLElement;
    // Sin botones de navegación ni paginación en la captura
    host.querySelectorAll("[class*=pagination], [class*=-btn], [class*=button]").forEach((el) => ((el as HTMLElement).style.display = "none"));
    const blob = await toBlob(slide, { pixelRatio: 1.6, backgroundColor: "#ffffff", cacheBust: true });
    if (!blob) throw Error("render");
    return blob;
  } finally {
    host.remove();
  }
}
