-- 0025 · La bitácora registra también los intentos de ingreso de la lista negra
alter table checkin_log drop constraint if exists checkin_log_result_check;
alter table checkin_log add constraint checkin_log_result_check
  check (result in ('INGRESO', 'YA_INGRESO', 'FECHA_INCORRECTA', 'CANCELADO', 'NO_ENCONTRADO', 'DENEGADO'));
