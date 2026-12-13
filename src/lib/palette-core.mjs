// Paleta de marca a partir de un logo. Módulo JS puro: lo usan la app (TypeScript) y el script de arranque.
// Entrada: bytes de la imagen y el módulo sharp. Salida: colores listos para usar con buen contraste.

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const hex = (r, g, b) => "#" + [r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0")).join("");
const parse = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => {
    t = (t + 1) % 1;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}

const lum = (h) => {
  const [r, g, b] = parse(h).map((v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};
const mix = (a, b, t) => {
  const [p, q] = [parse(a), parse(b)];
  return hex(...p.map((v, i) => v + (q[i] - v) * t));
};
/** Oscurece (o aclara) un color hasta alcanzar el contraste pedido contra «against». */
function untilContrast(color, against, ratio, darken = true) {
  let c = color;
  for (let i = 0; i < 40 && contrast(c, against) < ratio; i++) c = mix(c, darken ? "#000000" : "#ffffff", 0.06);
  return c;
}

/**
 * Lee el logo y devuelve la paleta. Ignora fondo, blancos, negros y grises para encontrar los colores de marca;
 * si el logo es monocromático, usa su tono oscuro dominante.
 */
export async function paletteFromImage(bytes, sharp) {
  const { data, info } = await sharp(bytes, { density: 72, limitInputPixels: 100_000_000 })
    .ensureAlpha()
    .resize(120, 120, { fit: "inside", withoutEnlargement: false })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, C = info.channels;
  const px = (x, y) => {
    const i = (y * W + x) * C;
    return [data[i], data[i + 1], data[i + 2], data[i + 3]];
  };

  // Fondo: si las esquinas son opacas y parecidas, es el color de fondo de la imagen
  const corners = [px(0, 0), px(W - 1, 0), px(0, H - 1), px(W - 1, H - 1)];
  const opaqueCorners = corners.filter((c) => c[3] > 200);
  let bg = null;
  if (opaqueCorners.length >= 3) {
    const avg = [0, 1, 2].map((k) => opaqueCorners.reduce((s, c) => s + c[k], 0) / opaqueCorners.length);
    const spread = Math.max(...opaqueCorners.map((c) => Math.abs(c[0] - avg[0]) + Math.abs(c[1] - avg[1]) + Math.abs(c[2] - avg[2])));
    if (spread < 60) bg = avg;
  }
  const isBg = (r, g, b) => bg && Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]) < 70;

  const buckets = new Map(); // tono (cada 15°) → { w, r, g, b }
  const neutrals = { dark: { w: 0, r: 0, g: 0, b: 0 } };
  let opaque = 0, lightSum = 0, total = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [r, g, b, a] = px(x, y);
      if (a < 160) continue;
      total++;
      if (isBg(r, g, b)) continue;
      opaque++;
      const [h, s, l] = rgbToHsl(r, g, b);
      lightSum += l;
      if (s < 0.2 || l > 0.93 || l < 0.07) {
        if (l < 0.45) {
          const d = neutrals.dark;
          d.w++; d.r += r; d.g += g; d.b += b;
        }
        continue;
      }
      const key = Math.round(h / 15) % 24;
      const w = 0.55 + 0.45 * s; // pesa sobre todo el área; lo vivo desempata
      const e = buckets.get(key) ?? { w: 0, n: 0, r: 0, g: 0, b: 0, h: 0 };
      e.w += w; e.n++; e.r += r * w; e.g += g * w; e.b += b * w;
      buckets.set(key, e);
    }
  }

  // Une tonos vecinos y ordena por peso
  const groups = [...buckets.entries()]
    .map(([k, e]) => ({ hue: k * 15, w: e.w, n: e.n, color: hex(e.r / e.w, e.g / e.w, e.b / e.w) }))
    .sort((a, b) => b.w - a.w);
  const hueDist = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
  const picked = [];
  for (const g of groups) {
    if (picked.length >= 3) break;
    if (g.n < Math.max(4, opaque * 0.015)) continue; // ruido
    if (picked.some((p) => hueDist(p.hue, g.hue) < 35)) continue;
    picked.push(g);
  }

  // Fondo de color (logo sobre un bloque de color): ese color es la marca
  if (bg) {
    const [bh, bs, bl] = rgbToHsl(...bg);
    if (bs > 0.3 && bl > 0.1 && bl < 0.9) {
      const color = hex(...bg);
      const rest = picked.filter((p) => hueDist(p.hue, bh) >= 35);
      picked.splice(0, picked.length, { hue: bh, w: Infinity, n: total, color }, ...rest.slice(0, 2));
    }
  }

  // Dos colores con presencia parecida: el más oscuro funciona mejor como base (encabezados, botones)
  if (picked.length >= 2 && Number.isFinite(picked[0].w) && picked[1].w > picked[0].w * 0.75 && lum(picked[1].color) < lum(picked[0].color)) {
    [picked[0], picked[1]] = [picked[1], picked[0]];
  }

  const avgLight = opaque ? lightSum / opaque : 0.5;
  return {
    version: 2,
    // Logo claro sobre transparente (p. ej. blanco): se muestra sobre fondo oscuro
    logoOnDark: !bg && avgLight > 0.78,
    logoBackground: bg ? hex(...bg) : null,
    detected: picked.map((p) => p.color),
  };
}

/**
 * Paleta completa a partir del color principal del evento y, si hay, los colores detectados en el logo.
 * Pura y rápida: se calcula al mostrar cada página.
 */
export function derivePalette(primaryInput, detected = []) {
  let primary = /^#[0-9a-f]{6}$/i.test(primaryInput ?? "") ? primaryInput.toLowerCase() : "#4f46e5";
  const [ph, ps, pl] = rgbToHsl(...parse(primary));
  const monochrome = ps < 0.15;
  // Casi negro o casi blanco no sirven como color de marca en pantalla: se lleva a un tono usable
  if (pl < 0.12) primary = monochrome ? "#1f2937" : hex(...hslToRgb(ph, ps, 0.2));
  if (pl > 0.88) primary = hex(...hslToRgb(ph, ps, monochrome ? 0.25 : 0.55));
  const hueDist = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
  const second = detected.find((c) => {
    const [h, s2, l] = rgbToHsl(...parse(c));
    return s2 > 0.25 && l > 0.15 && l < 0.85 && (monochrome || hueDist(h, ph) >= 35);
  });
  const [h1, s1, l1] = rgbToHsl(...parse(primary));
  const secondary = second ?? hex(...hslToRgb(h1, monochrome ? Math.min(s1, 0.15) : clamp(s1, 0.4, 0.9), clamp(l1 * 0.62, 0.12, 0.36)));
  const onPrimary = contrast(primary, "#ffffff") >= 3 ? "#ffffff" : "#111827";
  return {
    primary,
    secondary,
    onPrimary,
    onSecondary: contrast(secondary, "#ffffff") >= 3 ? "#ffffff" : "#111827",
    ink: untilContrast(primary, "#ffffff", 4.6),
    dark: mix(primary, "#0b1020", 0.6),
    soft: mix(primary, "#ffffff", 0.93),
    tint: mix(primary, "#ffffff", 0.82),
    glow: untilContrast(mix(primary, "#ffffff", 0.1), "#0b1020", 4.5, false),
    monochrome,
  };
}
