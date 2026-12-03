-- =====================================================================
-- 0018 · Plano de distribución de asientos (opcional) por evento
--   seating_map_url: imagen que se muestra en acreditación (si se subió un PDF, su 1.ª página)
--   seating_map_pdf_url: PDF original, para abrirlo o descargarlo
-- Los assets admiten planos más grandes y PDF.
-- =====================================================================
alter table events
  add column if not exists seating_map_url text,
  add column if not exists seating_map_pdf_url text,
  add column if not exists seating_map_name text;

alter table assets drop constraint if exists assets_content_type_check;
alter table assets add constraint assets_content_type_check
  check (content_type in ('image/png', 'image/jpeg', 'image/webp', 'application/pdf'));
alter table assets drop constraint if exists assets_data_check;
alter table assets add constraint assets_data_check check (octet_length(data) <= 20 * 1024 * 1024);
