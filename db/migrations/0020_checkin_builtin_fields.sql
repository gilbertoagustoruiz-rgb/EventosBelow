-- =====================================================================
-- 0020 · Datos en acreditación sin recargar la base
--   Además de las columnas extra del Excel (invitees.extra), se pueden elegir los campos
--   que la base ya tiene: @code, @company, @job_title, @email, @phone, @date
-- =====================================================================
create or replace function invitee_field_label(p_key text) returns text
language sql immutable as $$
  select case p_key
    when '@code' then 'Código'
    when '@company' then 'Empresa'
    when '@job_title' then 'Cargo'
    when '@email' then 'Correo'
    when '@phone' then 'Celular'
    when '@date' then 'Fecha asignada'
    else p_key
  end
$$;

create or replace function invitee_field(i invitees, p_key text) returns text
language sql stable as $$
  select case p_key
    when '@code' then i.employee_code
    when '@company' then i.company
    when '@job_title' then i.job_title
    when '@email' then i.email
    when '@phone' then i.phone
    when '@date' then (select to_char(d.event_day, 'DD/MM/YYYY') from event_dates d where d.id = i.event_date_id)
    else i.extra ->> p_key
  end
$$;
