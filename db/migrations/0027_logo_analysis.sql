-- 0027 · Branding automático: análisis del logo de cada evento (colores detectados, fondo, si es un logo claro)
alter table events
  add column if not exists logo_analysis jsonb,
  add column if not exists logo_analysis_source text;
