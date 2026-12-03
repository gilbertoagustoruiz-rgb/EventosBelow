-- =====================================================================
-- 0019 · Todos los datos de la base de invitados
--   invitees.extra: cada columna del Excel tal como venía ({"Encabezado": "valor"})
--   events.import_columns: encabezados de la base cargada, en orden
--   events.checkin_fields: encabezados elegidos para mostrarse al acreditar
-- =====================================================================
alter table invitees add column if not exists extra jsonb not null default '{}'::jsonb;
alter table events
  add column if not exists import_columns text[] not null default '{}',
  add column if not exists checkin_fields text[] not null default '{}';
