"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileText, Map as MapIcon, Maximize2, Minus, Plus, X } from "lucide-react";

interface Props {
  imageUrl: string;
  pdfUrl?: string | null;
  name?: string | null;
  /** Estilo del botón que abre el plano */
  className?: string;
  label?: string;
}

const STEPS = [1, 1.5, 2, 3, 4];

/** Botón «Plano de asientos» que abre el plano a pantalla completa, con zoom y desplazamiento. */
export function SeatingMapViewer({ imageUrl, pdfUrl, name, className, label = "Plano de asientos" }: Props) {
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
      if (e.key === "+" || e.key === "=") setZoom((z) => STEPS.find((s) => s > z) ?? z);
      if (e.key === "-") setZoom((z) => [...STEPS].reverse().find((s) => s < z) ?? z);
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open]);

  // Al cambiar el zoom, mantenemos centrado lo que se estaba viendo
  const changeZoom = (next: number) => {
    const el = box.current;
    if (el) {
      const cx = (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth;
      const cy = (el.scrollTop + el.clientHeight / 2) / el.scrollHeight;
      requestAnimationFrame(() => {
        el.scrollLeft = cx * el.scrollWidth - el.clientWidth / 2;
        el.scrollTop = cy * el.scrollHeight - el.clientHeight / 2;
      });
    }
    setZoom(next);
  };
  const zoomIn = () => changeZoom(STEPS.find((s) => s > zoom) ?? zoom);
  const zoomOut = () => changeZoom([...STEPS].reverse().find((s) => s < zoom) ?? zoom);

  return (
    <>
      <button
        type="button"
        onClick={() => { setZoom(1); setOpen(true); }}
        className={className ?? "inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-50"}
      >
        <MapIcon className="size-4" /> {label}
      </button>

      {open && createPortal(
        <div role="dialog" aria-modal="true" aria-label={label} className="fixed inset-0 z-50 flex flex-col bg-slate-950 text-white">
          <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-3 py-2 sm:px-4">
            <MapIcon className="size-5 shrink-0" />
            <p className="min-w-0 flex-1 truncate text-sm font-semibold">{name || label}</p>
            <div className="flex items-center gap-1 rounded-lg bg-white/10 p-1">
              <button type="button" onClick={zoomOut} disabled={zoom <= STEPS[0]} className="rounded-md p-1.5 hover:bg-white/15 disabled:opacity-40" aria-label="Alejar">
                <Minus className="size-4" />
              </button>
              <span className="w-12 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>
              <button type="button" onClick={zoomIn} disabled={zoom >= STEPS[STEPS.length - 1]} className="rounded-md p-1.5 hover:bg-white/15 disabled:opacity-40" aria-label="Acercar">
                <Plus className="size-4" />
              </button>
              <button type="button" onClick={() => changeZoom(1)} className="rounded-md p-1.5 hover:bg-white/15" aria-label="Ajustar a la pantalla">
                <Maximize2 className="size-4" />
              </button>
            </div>
            {pdfUrl && (
              <a href={pdfUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-medium hover:bg-white/15">
                <FileText className="size-4" /> {/\.pdf$/i.test(name ?? "") || !name ? "Ver PDF" : "Descargar original"}
              </a>
            )}
            <button type="button" onClick={() => setOpen(false)} className="rounded-lg bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-900" aria-label="Cerrar plano">
              <X className="size-4" />
            </button>
          </div>
          <div
            ref={box}
            className={`flex-1 overflow-auto ${zoom > 1 ? "cursor-grab active:cursor-grabbing" : ""}`}
            style={{ touchAction: "pan-x pan-y pinch-zoom" }}
            onPointerDown={(e) => {
              if (e.pointerType !== "mouse" || zoom <= 1) return;
              drag.current = { x: e.clientX, y: e.clientY, left: box.current!.scrollLeft, top: box.current!.scrollTop };
            }}
            onPointerMove={(e) => {
              if (!drag.current) return;
              box.current!.scrollLeft = drag.current.left - (e.clientX - drag.current.x);
              box.current!.scrollTop = drag.current.top - (e.clientY - drag.current.y);
            }}
            onPointerUp={() => (drag.current = null)}
            onPointerLeave={() => (drag.current = null)}
          >
            <div className="flex min-h-full items-center justify-center p-2 sm:p-4" style={{ width: `${zoom * 100}%` }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={imageUrl}
                alt={name || label}
                draggable={false}
                onDoubleClick={() => changeZoom(zoom > 1 ? 1 : 2)}
                className="select-none rounded bg-white"
                style={zoom > 1 ? { width: "100%", height: "auto", maxWidth: "none" } : { maxWidth: "100%", maxHeight: "calc(100dvh - 5rem)", objectFit: "contain" }}
              />
            </div>
          </div>
          <p className="py-1.5 text-center text-[11px] text-white/50">Usa + / − o doble clic para acercar · arrastra para moverte</p>
        </div>,
        document.body,
      )}
    </>
  );
}
