import type { CSSProperties } from "react";
import { derivePalette, type LogoAnalysis } from "./palette-core.mjs";

export type { LogoAnalysis };

/** Lo que una página necesita para pintar la marca del evento */
export interface BrandSource {
  primary_color: string;
  logo_analysis?: LogoAnalysis | null;
}

/**
 * Variables CSS de la marca del evento (color principal + colores del logo).
 * Acepta solo un color (páginas sin evento) o el evento con su análisis de logo.
 */
export function brandVars(input: string | BrandSource): CSSProperties {
  const src = typeof input === "string" ? { primary_color: input } : input;
  const p = derivePalette(src.primary_color, src.logo_analysis?.detected ?? []);
  return {
    "--brand": p.primary,
    "--brand-fg": p.onPrimary,
    "--brand-2": p.secondary,
    "--brand-2-fg": p.onSecondary,
    "--brand-ink": p.ink,
    "--brand-dark": p.dark,
    "--brand-soft": p.soft,
    "--brand-tint": p.tint,
    "--brand-glow": p.glow,
  } as CSSProperties;
}

/** Logo claro (blanco) sobre transparente: debe ir sobre fondo oscuro. */
export const logoNeedsDark = (src: BrandSource) => Boolean(src.logo_analysis?.logoOnDark);


/** Alias usado por las páginas */
export const brandStyle = brandVars;
