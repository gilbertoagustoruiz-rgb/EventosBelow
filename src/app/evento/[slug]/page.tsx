import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { formatDay, formatDayShort, formatTime } from "@/lib/format";
import { brandStyle } from "@/lib/brand-style";
import { getPublicDates, getPublicEvent } from "@/lib/public-events";
import { EventHeader } from "@/components/registration/event-header";
import { RegistrationForm } from "@/components/registration/registration-form";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const event = await getPublicEvent(slug);
  // Marca blanca: solo el nombre del evento, sin la plataforma
  return event
    ? { title: { absolute: event.name }, description: event.description ?? undefined, robots: { index: false } }
    : { title: { absolute: "Evento" } };
}

export default async function PublicEventPage({ params }: Params) {
  const { slug } = await params;
  const event = await getPublicEvent(slug);
  if (!event) notFound();

  const dates = await getPublicDates(event);
  const when =
    dates.length === 1
      ? `${formatDay(dates[0].event_day)} · ${formatTime(dates[0].starts_at)}`
      : dates.length > 1
        ? `${dates.length} fechas · desde el ${formatDayShort(dates[0].event_day)}`
        : null;

  return (
    <div style={brandStyle(event)} className="flex min-h-dvh flex-col bg-brand-soft">
      <EventHeader name={event.name} logoUrl={event.logo_url} venue={event.venue} when={when} logoOnDark={Boolean(event.logo_analysis?.logoOnDark)} />
      <main className="mx-auto -mt-10 w-full max-w-3xl flex-1 px-4 pb-12 sm:px-8">
        <div className="relative overflow-hidden rounded-3xl bg-white p-5 shadow-xl shadow-[color-mix(in_srgb,var(--brand-dark)_12%,transparent)] ring-1 ring-black/5 sm:p-8">
          <div aria-hidden className="absolute inset-x-0 top-0 h-1" style={{ background: "linear-gradient(90deg, var(--brand), var(--brand-2))" }} />
          {event.access_mode === "ASISTENCIA" ? (
            <div className="py-6 text-center">
              <p className="text-lg font-semibold text-slate-900">Este evento no requiere confirmación previa</p>
              <p className="mt-2 text-slate-600">Preséntate en el ingreso con tu <b>DNI físico</b>.</p>
            </div>
          ) : event.registration_open ? (
            <RegistrationForm slug={event.slug} companionMode={event.companion_mode} maxCompanions={event.max_companions} dates={dates} timezone={event.timezone} />
          ) : (
            <p className="py-6 text-center text-slate-600">Las inscripciones para este evento están cerradas.</p>
          )}
        </div>
        {event.description && (
          <p className="mt-6 whitespace-pre-line px-1 text-sm leading-relaxed text-slate-600">{event.description}</p>
        )}
      </main>
      <footer className="pb-8 text-center text-xs text-slate-500">
        {event.logo_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={event.logo_url} alt="" className="mx-auto mb-2 h-7 w-auto max-w-[120px] object-contain opacity-80 mix-blend-multiply" />
        )}
        {event.name}
      </footer>
    </div>
  );
}
