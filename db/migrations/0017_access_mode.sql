-- =====================================================================
-- 0017 · Modalidad del evento
--   CONFIRMACION: portal de confirmación (enlace + QR) y acreditación en puerta
--   ASISTENCIA:   solo acreditación en puerta contra la base de invitados
--                 (sin portal de confirmación; la inscripción se crea al ingresar)
-- =====================================================================
alter table events add column if not exists access_mode text not null default 'CONFIRMACION'
  check (access_mode in ('CONFIRMACION', 'ASISTENCIA'));
