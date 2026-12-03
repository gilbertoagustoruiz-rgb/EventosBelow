"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Trash2, Upload } from "lucide-react";
import { SeatingMapViewer } from "@/components/seating-map-viewer";
import { pptxToImage } from "./pptx-to-image";

const PPTX = /\.(pptx|ppsx|pptm|ppsm|potx|potm)$/i;
const OLD_OFFICE = /\.(ppt|pps|pot|odp|key)$/i;

interface Props {
  eventId: string;
  imageUrl: string | null;
  pdfUrl: string | null;
  name: string | null;
}

/** Primera página del PDF como PNG (≈3000 px de ancho), generada en el navegador con pdf.js */
async function pdfPreview(file: File): Promise<Blob> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const page = await doc.getPage(1);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(6, 3000 / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport }).promise;
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw Error("preview");
  return blob;
}

/** Subir, reemplazar o quitar el plano de asientos del evento. */
export function SeatingMapUpload({ eventId, imageUrl, pdfUrl, name }: Props) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"" | "upload" | "remove">("");
  const [error, setError] = useState<string | null>(null);

  async function send(fd: FormData) {
    const res = await fetch(`/admin/eventos/${eventId}/plano`, { method: "POST", body: fd });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw Error(data.error || "No se pudo guardar el plano.");
  }

  async function upload(file: File) {
    setError(null);
    if (file.size > 20 * 1024 * 1024) return setError("El archivo no debe superar 20 MB.");
    setBusy("upload");
    try {
      const fd = new FormData();
      fd.set("file", file);
      if (OLD_OFFICE.test(file.name)) {
        throw Error("Este formato de presentación es antiguo. Ábrelo en PowerPoint y guárdalo como .pptx o .pdf, y súbelo otra vez.");
      }
      const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
      if (isPdf) {
        try {
          fd.set("preview", await pdfPreview(file), "preview.png");
        } catch {
          throw Error("No se pudo leer el PDF. Prueba con una imagen (JPG o PNG) del plano.");
        }
      } else if (PPTX.test(file.name)) {
        try {
          fd.set("preview", await pptxToImage(file), "preview.png");
        } catch (err) {
          console.error(err);
          throw Error("No se pudo leer el PowerPoint. Guárdalo como PDF o imagen y súbelo otra vez.");
        }
      }
      await send(fd);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar el plano.");
    } finally {
      setBusy("");
      if (input.current) input.current.value = "";
    }
  }

  async function remove() {
    if (!confirm("¿Quitar el plano de asientos de este evento?")) return;
    setBusy("remove");
    setError(null);
    try {
      const fd = new FormData();
      fd.set("remove", "1");
      await send(fd);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo quitar el plano.");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-4">
        {imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={imageUrl} alt="Plano de asientos" className="h-24 w-36 rounded-lg border border-slate-200 bg-white object-contain" />
        )}
        <div className="flex flex-wrap items-center gap-2">
          {imageUrl && <SeatingMapViewer imageUrl={imageUrl} pdfUrl={pdfUrl} name={name} label="Ver plano" />}
          <button type="button" className="btn-ghost" disabled={Boolean(busy)} onClick={() => input.current?.click()}>
            {busy === "upload" ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
            {busy === "upload" ? "Subiendo…" : imageUrl ? "Reemplazar plano" : "Subir plano"}
          </button>
          {imageUrl && (
            <button type="button" disabled={Boolean(busy)} onClick={remove} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm text-slate-500 hover:bg-red-50 hover:text-red-600">
              {busy === "remove" ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Quitar
            </button>
          )}
        </div>
        <input
          ref={input}
          type="file"
          hidden
          accept="image/*,application/pdf,.pdf,.pptx,.ppsx,.pptm,.ppsm,.potx,.potm,.ppt,.pps,.pot,.odp,.png,.jpg,.jpeg,.webp,.gif,.tif,.tiff,.svg,.heic,.heif"
          onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
        />
      </div>
      {imageUrl && name && <p className="text-xs text-slate-500">Archivo: {name}{pdfUrl ? (/\.pdf$/i.test(name) ? " · se muestra la primera página; el PDF completo se abre con «Ver PDF»" : " · se muestra la primera diapositiva; la presentación se descarga con «Descargar original»") : ""}</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
