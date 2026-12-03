"use client";

/**
 * Convierte un plano en PDF, PowerPoint (.pptx…) o Word (.docx…) en UNA sola imagen PNG,
 * con todas sus hojas una debajo de otra. Todo se hace en el navegador.
 */
const WIDTH = 1800; // ancho final de cada hoja en la imagen
const GAP = 28; // separación entre hojas
const MAX_PAGES = 30;
const MAX_PIXELS = 60_000_000; // tope de tamaño del lienzo

export type PlanKind = "pdf" | "pptx" | "docx";

export function planKind(name: string, type = ""): PlanKind | null {
  if (type === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  if (/\.(pptx|ppsx|pptm|ppsm|potx|potm)$/i.test(name)) return "pptx";
  if (/\.(docx|docm|dotx|dotm)$/i.test(name)) return "docx";
  return null;
}

export async function planToImage(file: File, kind: PlanKind): Promise<{ image: Blob; pages: number }> {
  const buffer = await file.arrayBuffer();
  if (kind === "pptx") {
    const photo = await pptxSinglePhoto(buffer).catch(() => null);
    if (photo) return { image: photo, pages: 1 };
  }
  const pages = kind === "pdf" ? await pdfPages(buffer) : kind === "pptx" ? await pptxPages(buffer) : await docxPages(buffer);
  if (!pages.length) throw Error("sin hojas");
  return { image: await stack(pages), pages: pages.length };
}

/** Une las hojas una debajo de otra, todas al mismo ancho. */
async function stack(pages: HTMLCanvasElement[]): Promise<Blob> {
  const heights = pages.map((c) => (c.height * WIDTH) / c.width);
  let total = heights.reduce((a, b) => a + b, 0) + GAP * (pages.length - 1);
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (WIDTH * total)));
  const w = Math.round(WIDTH * scale);
  total = Math.round(total * scale);
  const out = document.createElement("canvas");
  out.width = w;
  out.height = total;
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = "#e2e8f0"; // separación gris entre hojas
  ctx.fillRect(0, 0, w, total);
  let y = 0;
  pages.forEach((c, i) => {
    const h = Math.round(heights[i] * scale);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, y, w, h);
    ctx.drawImage(c, 0, y, w, h);
    y += h + Math.round(GAP * scale);
  });
  const blob = await new Promise<Blob | null>((r) => out.toBlob(r, "image/png"));
  if (!blob) throw Error("imagen");
  return blob;
}

// --- PDF: todas las páginas con pdf.js ------------------------------------------------
async function pdfPages(buffer: ArrayBuffer) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
  const pages: HTMLCanvasElement[] = [];
  for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(6, WIDTH / base.width) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    pages.push(canvas);
  }
  return pages;
}

// --- Captura de HTML renderizado fuera de pantalla -------------------------------------
async function capture(render: (host: HTMLElement) => Promise<HTMLElement[]>, hostWidth: number) {
  const { toCanvas } = await import("html-to-image");
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;left:-20000px;top:0;width:${hostWidth}px;background:#fff;`;
  document.body.appendChild(host);
  try {
    const els = (await render(host)).slice(0, MAX_PAGES);
    await new Promise((r) => setTimeout(r, 400)); // imágenes internas y fuentes
    const pages: HTMLCanvasElement[] = [];
    for (const el of els) {
      const ratio = Math.min(3, WIDTH / Math.max(1, el.offsetWidth));
      pages.push(await toCanvas(el, { pixelRatio: ratio, backgroundColor: "#ffffff", cacheBust: true }));
    }
    return pages;
  } finally {
    host.remove();
  }
}

// --- PowerPoint: todas las diapositivas --------------------------------------------
async function pptxPages(buffer: ArrayBuffer) {
  const { init } = await import("pptx-preview");
  return capture(async (host) => {
    const previewer = init(host, { width: 1280, mode: "list" });
    await previewer.preview(buffer);
    host.querySelectorAll("[class*=pagination], [class*=-btn], [class*=button]").forEach((el) => ((el as HTMLElement).style.display = "none"));
    const slides = [...host.querySelectorAll<HTMLElement>(".pptx-preview-slide-wrapper")];
    return slides.length ? slides : [host];
  }, 1280);
}

/** Presentación de una sola diapositiva que es una foto del plano: se usa la foto original. */
async function pptxSinglePhoto(buffer: ArrayBuffer): Promise<Blob | null> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buffer);
  const slides = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
  if (slides.length !== 1) return null;
  const path = slides[0];
  const [xml, pres] = await Promise.all([zip.file(path)!.async("text"), zip.file("ppt/presentation.xml")?.async("text")]);
  const size = pres?.match(/<p:sldSz[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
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
  if (!best || best.area < slideArea * 0.6) return null;
  const rels = await zip.file(path.replace(/slides\/(slide\d+\.xml)$/, "slides/_rels/$1.rels"))?.async("text");
  const target =
    rels?.match(new RegExp(`Id="${best.id}"[^>]*Target="([^"]+)"`))?.[1] ??
    rels?.match(new RegExp(`Target="([^"]+)"[^>]*Id="${best.id}"`))?.[1];
  if (!target) return null;
  const media = "ppt/" + target.replace(/^\.\.\//, "").replace(/^\/?ppt\//, "");
  if (!/\.(png|jpe?g|gif|webp|tiff?|bmp)$/i.test(media)) return null;
  return (await zip.file(media)?.async("blob")) ?? null;
}

// --- Word: todas las páginas --------------------------------------------------------
async function docxPages(buffer: ArrayBuffer) {
  const { renderAsync } = await import("docx-preview");
  return capture(async (host) => {
    await renderAsync(buffer, host, undefined, {
      inWrapper: true,
      breakPages: true,
      ignoreLastRenderedPageBreak: false,
      ignoreWidth: false,
      ignoreHeight: false,
      renderHeaders: true,
      renderFooters: true,
    });
    const wrapper = host.querySelector<HTMLElement>(".docx-wrapper");
    if (wrapper) wrapper.style.cssText += ";background:#fff;padding:0;";
    const sections = [...host.querySelectorAll<HTMLElement>("section.docx")];
    sections.forEach((s) => (s.style.boxShadow = "none"));
    return sections.length ? sections : [host];
  }, 1000);
}
