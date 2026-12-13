export interface LogoAnalysis {
  version: number;
  logoOnDark: boolean;
  logoBackground: string | null;
  detected: string[];
}
export interface BrandPalette {
  primary: string;
  secondary: string;
  onPrimary: string;
  onSecondary: string;
  ink: string;
  dark: string;
  soft: string;
  tint: string;
  glow: string;
  monochrome: boolean;
}
export function paletteFromImage(bytes: Uint8Array | Buffer, sharp: unknown): Promise<LogoAnalysis>;
export function derivePalette(primary: string | null | undefined, detected?: string[]): BrandPalette;
export function contrast(a: string, b: string): number;
