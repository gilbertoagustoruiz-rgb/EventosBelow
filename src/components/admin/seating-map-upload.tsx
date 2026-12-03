"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Trash2, Upload } from "lucide-react";
import { SeatingMapViewer } from "@/components/seating-map-viewer";
import { planKind, planToImage } from "./plan-render";

const OLD_OFFICE = /\.(ppt|pps|pot|odp|key|doc|dot|odt|rtf)$/i;
const KIND_NAME = { pdf: "PDF", pptx: "PowerPoint", docx: "Word" } as const;

interface Props {
  eventId: string;
  imageUrl: string | null;
  pdfUrl: string | null;
  name: string | null;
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
        throw Error("Este formato es antiguo. Ábrelo en PowerPoint o Word y guárdalo como .pptx, .docx o .pdf, y súbelo otra vez.");
      }
      const kind = planKind(file.name, file.type);
      if (kind) {
        try {
          // Todas las hojas se unen en una sola imagen
          const { image, pages } = await planToImage(file, kind);
          fd.set("preview", image, "preview.png");
          fd.set("pages", String(pages));
        } catch (err) {
          console.error(err);
          throw Error(`No se pudo leer el ${KIND_NAME[kind]}. Guárdalo como PDF o imagen y súbelo otra vez.`);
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
          accept="image/*,application/pdf,.pdf,.docx,.docm,.dotx,.doc,.pptx,.ppsx,.pptm,.ppsm,.potx,.potm,.ppt,.pps,.pot,.odp,.png,.jpg,.jpeg,.webp,.gif,.tif,.tiff,.svg,.heic,.heif"
          onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
        />
      </div>
      {imageUrl && name && <p className="text-xs text-slate-500">Archivo: {name}{pdfUrl ? " · todas las hojas se muestran juntas en un solo plano; el archivo original se abre con el botón del visor" : ""}</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
