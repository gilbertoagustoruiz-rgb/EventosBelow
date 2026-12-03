"use client";

import { useState, useTransition } from "react";
import { Check, Loader2 } from "lucide-react";
import { saveCheckinFields } from "@/app/admin/eventos/[id]/checkin-fields-actions";

interface Props {
  eventId: string;
  /** Campos elegibles: los que ya tiene la base y las columnas extra del Excel */
  options: { key: string; label: string }[];
  selected: string[];
  /** Ejemplo de un invitado para previsualizar los datos */
  sample: Record<string, string> | null;
}

/** Elegir qué columnas de la base de invitados se ven en la pantalla de acreditación. */
export function CheckinFields({ eventId, options, selected, sample }: Props) {
  const [chosen, setChosen] = useState<string[]>(selected);
  const [saved, setSaved] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const toggle = (h: string) => {
    setSaved(false);
    setChosen((c) => (c.includes(h) ? c.filter((x) => x !== h) : [...c, h]));
  };
  const save = () =>
    start(async () => {
      setError(null);
      const r = await saveCheckinFields(eventId, chosen);
      if (r.ok) setSaved(true);
      else setError(r.error ?? "No se pudo guardar.");
    });

  if (options.length === 0) {
    return <p className="text-sm text-slate-500">Carga la base de invitados en Excel para elegir qué datos mostrar.</p>;
  }
  const ordered = options.filter((o) => chosen.includes(o.key));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {options.map(({ key: h, label }) => {
          const on = chosen.includes(h);
          return (
            <button
              key={h}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(h)}
              className={[
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition",
                on ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-700 hover:border-slate-400",
              ].join(" ")}
            >
              {on && <Check className="size-3.5" />} {label}
            </button>
          );
        })}
      </div>

      {ordered.length > 0 && sample && (
        <div className="max-w-md rounded-xl bg-slate-900 p-3 text-white">
          <p className="mb-2 text-[11px] uppercase tracking-wide text-white/50">Vista previa en acreditación</p>
          <dl className="grid grid-cols-2 gap-2 rounded-lg bg-white/10 p-3">
            {ordered.map(({ key: h, label }) => (
              <div key={h} className={`min-w-0 ${(sample[h] ?? "").length > 22 ? "col-span-2" : ""}`}>
                <dt className="truncate text-[11px] uppercase tracking-wide text-white/60">{label}</dt>
                <dd className="break-words font-semibold">{sample[h] || "—"}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-brand" disabled={pending || saved} onClick={save}>
          {pending && <Loader2 className="size-4 animate-spin" />} Guardar selección
        </button>
        <span className="text-sm text-slate-500">
          {saved ? (ordered.length ? `${ordered.length} dato(s) se muestran al acreditar.` : "No se muestran datos adicionales.") : "Cambios sin guardar."}
        </span>
        {error && <span className="text-sm text-red-600">{error}</span>}
      </div>
    </div>
  );
}
