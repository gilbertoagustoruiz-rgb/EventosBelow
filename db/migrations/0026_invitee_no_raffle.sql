-- 0026 · Personal de limpieza que también está en el padrón (con DNI): no recibe ticket de sorteo
alter table invitees add column if not exists no_raffle boolean not null default false;
update invitees set no_raffle = true where document_number like 'SD-L-%';
