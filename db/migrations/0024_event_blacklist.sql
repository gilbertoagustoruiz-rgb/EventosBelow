create table event_blacklist (
  event_id uuid not null references events(id) on delete cascade,
  document_number text not null,
  primary key (event_id, document_number)
);

create function event_document_blocked(p_event_id uuid, p_document text) returns boolean
language sql stable as $$
  select exists (select 1 from event_blacklist where event_id = p_event_id
    and document_number = regexp_replace(upper(p_document), '[[:space:].-]', '', 'g'));
$$;

create or replace function check_in(
  p_registration_id uuid,
  p_event_date_id   uuid,
  p_holder          boolean,
  p_companion_ids   uuid[],
  p_user_id         uuid,
  p_employee_id     uuid,
  p_method          text
) returns jsonb
language plpgsql as $$
declare
  r       registrations%rowtype;
  v_event_id uuid;
  v_now   timestamptz := now();
  v_hold  boolean;
  v_comp  int;
begin
  select event_id into v_event_id from registrations where id = p_registration_id;
  perform 1 from events where id = v_event_id for share;
  select * into r from registrations where id = p_registration_id for update;
  if not found then return jsonb_build_object('result', 'NOT_FOUND'); end if;

  if event_document_blocked(r.event_id, r.document_number) or exists (
    select 1 from companions c where c.registration_id = r.id
      and c.id = any(coalesce(p_companion_ids, '{}'))
      and event_document_blocked(r.event_id, c.document_number)
  ) then
    return jsonb_build_object('result', 'DENIED');
  end if;

  if r.status = 'CANCELADO' then
    insert into checkin_log (event_id, event_date_id, registration_id, employee_id, result, method)
    values (r.event_id, p_event_date_id, r.id, p_employee_id, 'CANCELADO', p_method);
    return jsonb_build_object('result', 'CANCELLED');
  end if;
  if r.event_date_id <> p_event_date_id then
    insert into checkin_log (event_id, event_date_id, registration_id, employee_id, result, method)
    values (r.event_id, p_event_date_id, r.id, p_employee_id, 'FECHA_INCORRECTA', p_method);
    return jsonb_build_object('result', 'WRONG_DATE', 'event_date_id', r.event_date_id);
  end if;

  v_hold := p_holder and r.holder_checked_in_at is null;

  update companions set checked_in_at = v_now, checked_in_by = p_user_id
   where registration_id = r.id and id = any (coalesce(p_companion_ids, '{}')) and checked_in_at is null;
  get diagnostics v_comp = row_count;

  if not v_hold and v_comp = 0 then
    insert into checkin_log (event_id, event_date_id, registration_id, employee_id, result, method)
    values (r.event_id, p_event_date_id, r.id, p_employee_id, 'YA_INGRESO', p_method);
    return jsonb_build_object('result', 'ALREADY', 'holder_checked_in_at', r.holder_checked_in_at);
  end if;

  update registrations set
    holder_checked_in_at = case when v_hold then v_now else holder_checked_in_at end,
    status = case when v_hold or holder_checked_in_at is not null then 'CHECKED_IN'::registration_status else status end,
    checked_in_by = p_user_id
  where id = r.id;

  insert into checkin_log (event_id, event_date_id, registration_id, employee_id, result, persons, method, detail)
  values (r.event_id, p_event_date_id, r.id, p_employee_id, 'INGRESO', (case when v_hold then 1 else 0 end) + v_comp, p_method,
          concat_ws(' + ', case when v_hold then 'titular' end,
                    case when v_comp = 1 then '1 acompañante' when v_comp > 1 then v_comp || ' acompañantes' end));

  return jsonb_build_object('result', 'OK', 'persons', (case when v_hold then 1 else 0 end) + v_comp);
end $$;
