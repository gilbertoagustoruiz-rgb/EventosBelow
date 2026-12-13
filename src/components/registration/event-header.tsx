import { CalendarDays, MapPin } from "lucide-react";

/**
 * Portada del evento con la marca de la empresa: degradado con sus colores, logo destacado y datos clave.
 * Se adapta a celular (el logo y el título se apilan).
 */
export function EventHeader({
  name,
  logoUrl,
  venue,
  description,
  when,
  logoOnDark = false,
}: {
  name: string;
  logoUrl: string | null;
  venue: string | null;
  description?: string | null;
  /** Resumen de la fecha, p. ej. «Sábado 21 de noviembre · 19:00» */
  when?: string | null;
  /** Logo claro (blanco): se muestra directo sobre el fondo oscuro de la portada */
  logoOnDark?: boolean;
}) {
  return (
    <header className="relative isolate overflow-hidden text-white">
      {/* Fondo de marca: base oscura del color principal con destellos del color secundario */}
      <div
        aria-hidden
        className="absolute inset-0 -z-10"
        style={{
          background:
            "radial-gradient(90% 120% at 100% 0%, color-mix(in srgb, var(--brand-2) 70%, transparent) 0%, transparent 60%)," +
            "radial-gradient(70% 90% at 0% 100%, color-mix(in srgb, var(--brand) 55%, transparent) 0%, transparent 70%)," +
            "linear-gradient(150deg, var(--brand-dark) 0%, color-mix(in srgb, var(--brand) 75%, var(--brand-dark)) 100%)",
        }}
      />
      <div aria-hidden className="absolute -right-16 -top-20 -z-10 size-72 rounded-full border-[28px] border-white/[0.06]" />
      <div aria-hidden className="absolute -bottom-24 -left-10 -z-10 size-56 rounded-full bg-white/[0.04]" />
      <div aria-hidden className="absolute inset-x-0 bottom-0 -z-10 h-1.5" style={{ background: "linear-gradient(90deg, var(--brand), var(--brand-2))" }} />

      <div className="mx-auto max-w-3xl px-5 pb-16 pt-7 sm:px-8 sm:pb-20 sm:pt-10">
        {logoUrl && (
          <div
            className={
              logoOnDark
                ? "mb-6 inline-flex"
                : "mb-6 inline-flex rounded-2xl bg-white px-4 py-3 shadow-lg shadow-black/20 ring-1 ring-black/5"
            }
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logoUrl} alt="" className="h-11 w-auto max-w-[200px] object-contain sm:h-14 sm:max-w-[240px]" />
          </div>
        )}
        <h1 className="text-balance text-[1.7rem] font-extrabold leading-[1.1] tracking-tight drop-shadow-sm sm:text-4xl">{name}</h1>
        {(when || venue) && (
          <div className="mt-4 flex flex-wrap gap-2 text-sm">
            {when && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 font-medium ring-1 ring-white/20 backdrop-blur">
                <CalendarDays className="size-4" /> {when}
              </span>
            )}
            {venue && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 font-medium ring-1 ring-white/20 backdrop-blur">
                <MapPin className="size-4" /> {venue}
              </span>
            )}
          </div>
        )}
        {description && <p className="mt-5 max-w-2xl whitespace-pre-line text-white/85">{description}</p>}
      </div>
    </header>
  );
}
