"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Ban, Loader2, Trash2 } from "lucide-react";
import { addToBlacklist, removeFromBlacklist } from "@/app/admin/eventos/[id]/blacklist-actions";

interface Entry {
  document: string;
  name: string | null;
}

/** Ver, agregar y quitar documentos de la lista negra del evento. */
export function BlacklistManager({ eventId, entries }: { eventId: string; entries: Entry[] }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [filter, setFilter] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const run = (fn: () => Promise<{ ok: boolean; message: string }>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      setMessage({ ok: r.ok, text: r.message });
      if (r.ok) {
        after?.();
        router.refresh();
      }
    });

  const f = filter.trim().toUpperCase();
  const shown = f ? entries.filter((e) => e.document.includes(f) || (e.name ?? "").toUpperCase().includes(f)) : entries;

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <label htmlFor="blacklist-add" className="text-sm font-medium">Agregar documentos (uno por línea)</label>
        <textarea
          id="blacklist-add"
          rows={3}
          className="input font-mono"
          placeholder={"45678912\n001234567"}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="button" className="btn-dark" disabled={pending || !text.trim()} onClick={() => run(() => addToBlacklist(eventId, text), () => setText(""))}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : <Ban className="size-4" />} Agregar a la lista negra
        </button>
      </div>

      {message && <p role="status" className={`text-sm ${message.ok ? "text-emerald-700" : "text-red-600"}`}>{message.text}</p>}

      {entries.length > 0 ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-600"><b>{entries.length}</b> documento(s) bloqueado(s)</p>
            <div className="flex flex-wrap gap-2">
              {entries.length > 8 && (
                <input className="input w-56 py-1.5 text-sm" placeholder="Buscar documento o nombre" value={filter} onChange={(e) => setFilter(e.target.value)} />
              )}
              <button
                type="button"
                disabled={pending}
                className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm text-red-600 hover:bg-red-50"
                onClick={() => confirm(`¿Quitar los ${entries.length} documentos de la lista negra? Podrán ingresar.`) && run(() => removeFromBlacklist(eventId, null))}
              >
                <Trash2 className="size-4" /> Vaciar lista
              </button>
            </div>
          </div>
          <ul className="max-h-72 divide-y divide-slate-100 overflow-auto rounded-xl border border-slate-200">
            {shown.map((e) => (
              <li key={e.document} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="font-mono">{e.document}</span>
                <span className="min-w-0 flex-1 truncate text-slate-500">{e.name ?? "No está en la base de invitados"}</span>
                <button
                  type="button"
                  disabled={pending}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                  aria-label={`Quitar ${e.document} de la lista negra`}
                  onClick={() => run(() => removeFromBlacklist(eventId, e.document))}
                >
                  <Trash2 className="size-4" />
                </button>
              </li>
            ))}
            {shown.length === 0 && <li className="px-3 py-4 text-center text-sm text-slate-500">Sin resultados.</li>}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-slate-500">No hay documentos bloqueados.</p>
      )}
    </div>
  );
}
