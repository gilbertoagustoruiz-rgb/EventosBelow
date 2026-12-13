import Link from "next/link";
import { ArrowLeft } from "lucide-react";

/** Fondo con la marca del evento (mismo estilo que la portada del portal). */
export const BRAND_GRADIENT =
  "radial-gradient(90% 140% at 100% 0%, color-mix(in srgb, var(--brand-2) 70%, transparent) 0%, transparent 60%)," +
  "radial-gradient(70% 120% at 0% 100%, color-mix(in srgb, var(--brand) 55%, transparent) 0%, transparent 70%)," +
  "linear-gradient(150deg, var(--brand-dark) 0%, color-mix(in srgb, var(--brand) 75%, var(--brand-dark)) 100%)";

/** Botones sobre la portada de marca */
export const heroButton =
  "inline-flex items-center gap-2 rounded-xl bg-white/15 px-3.5 py-2 text-sm font-semibold text-white ring-1 ring-white/25 backdrop-blur transition hover:bg-white/25";
export const heroButtonPrimary =
  "inline-flex items-center gap-2 rounded-xl bg-white px-3.5 py-2 text-sm font-semibold text-brand-ink shadow-sm transition hover:bg-brand-soft";

/**
 * Encabezado de las pantallas del evento con su marca: degradado, logo, título y acciones.
 * Debe ir dentro de un contenedor con brandStyle(event).
 */
export function BrandHero({
  back,
  eyebrow,
  title,
  logoUrl,
  logoOnDark = false,
  children,
  meta,
}: {
  back?: { href: string; label: string };
  eyebrow?: React.ReactNode;
  title: string;
  logoUrl: string | null;
  logoOnDark?: boolean;
  /** Botones de acción (usa heroButton / heroButtonPrimary) */
  children?: React.ReactNode;
  /** Datos bajo el título (fecha, lugar…) */
  meta?: React.ReactNode;
}) {
  return (
    <section className="relative isolate overflow-hidden rounded-3xl text-white shadow-lg shadow-[color-mix(in_srgb,var(--brand-dark)_25%,transparent)]">
      <div aria-hidden className="absolute inset-0 -z-10" style={{ background: BRAND_GRADIENT }} />
      <div aria-hidden className="absolute -right-14 -top-20 -z-10 size-64 rounded-full border-[26px] border-white/[0.06]" />
      <div aria-hidden className="absolute inset-x-0 bottom-0 -z-10 h-1.5" style={{ background: "linear-gradient(90deg, var(--brand), var(--brand-2))" }} />
      <div className="p-5 sm:p-7">
        {back && (
          <Link href={back.href} className="mb-4 inline-flex items-center gap-1.5 text-sm text-white/75 hover:text-white">
            <ArrowLeft className="size-4" /> {back.label}
          </Link>
        )}
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-center">
            {logoUrl && (
              <span className={`inline-flex shrink-0 self-start sm:self-auto ${logoOnDark ? "" : "rounded-2xl bg-white px-3.5 py-2.5 shadow-md"}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={logoUrl} alt="" className="h-11 w-auto max-w-40 object-contain sm:h-12" />
              </span>
            )}
            <div className="min-w-0">
              {eyebrow && <p className="text-xs font-semibold uppercase tracking-[0.18em] text-white/70">{eyebrow}</p>}
              <h1 className="mt-1 text-balance break-words text-2xl font-extrabold leading-tight tracking-tight sm:text-3xl">{title}</h1>
              {meta && <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-white/85">{meta}</div>}
            </div>
          </div>
          {children && <div className="flex flex-wrap gap-2">{children}</div>}
        </div>
      </div>
    </section>
  );
}
