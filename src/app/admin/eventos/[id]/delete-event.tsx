"use client";

import { useActionState, useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { deleteEvent } from "./reset-actions";
import type { FormState } from "@/app/admin/actions";
import { FieldError, FormMessage } from "@/components/admin/ui";

/** Eliminar el evento por completo (solo administrador). */
export function DeleteEvent({ eventId, eventName, registrations, invitees }: { eventId: string; eventName: string; registrations: number; invitees: number }) {
  const [state, action, pending] = useActionState<FormState, FormData>(deleteEvent, {});
  const [word, setWord] = useState("");
  const ready = word.trim().toUpperCase() === "ELIMINAR";

  return (
    <section id="eliminar" className="card border-red-300 bg-red-50/40 p-4 sm:p-6">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-red-700">
        <Trash2 className="size-5" /> Eliminar evento
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        Borra <b>{eventName}</b> con todas sus fechas, la base de invitados ({invitees}), las confirmaciones ({registrations}),
        los ingresos, la lista negra, el personal asignado, el plano y el logo. <b>No se puede deshacer.</b> Si solo quieres
        empezar de cero, usa «Reiniciar evento».
      </p>
      <form
        action={action}
        className="mt-4 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          if (!confirm(`¿Eliminar definitivamente «${eventName}»? No se puede deshacer.`)) e.preventDefault();
        }}
      >
        <input type="hidden" name="eventId" value={eventId} />
        <div className="w-full max-w-xs">
          <label className="label" htmlFor="delete-confirm">Escribe ELIMINAR para confirmar</label>
          <input id="delete-confirm" name="confirm" className="input" autoComplete="off" value={word} onChange={(e) => setWord(e.target.value)} />
          <FieldError error={state.fieldErrors?.confirm} />
        </div>
        <button
          type="submit"
          disabled={!ready || pending}
          className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
        >
          {pending ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Eliminar evento
        </button>
      </form>
      <FormMessage state={state} />
    </section>
  );
}
