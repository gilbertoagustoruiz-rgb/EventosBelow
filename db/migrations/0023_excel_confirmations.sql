alter table companions
  alter column document_type drop not null,
  alter column document_number drop not null,
  add constraint companions_document_pair_ck check ((document_type is null) = (document_number is null));

create or replace function register_attendee(
  p_event_date_id   uuid,
  p_invitee_id      uuid,
  p_full_name       text,
  p_email           text,
  p_phone           text,
  p_document_type   document_type,
  p_document_number text,
  p_employee_code   text,
  p_company         text,
  p_job_title       text,
  p_companions      jsonb default '[]'::jsonb,
  p_admin           boolean default false
) returns table (out_registration_id uuid, out_token text)
language plpgsql as $$
declare
  v_date  event_dates%rowtype;
  v_event events%rowtype;
  v_inv   invitees%rowtype;
  v_n     int := coalesce(jsonb_array_length(p_companions), 0);
  v_doc   text := upper(trim(p_document_number));
  v_type  document_type := p_document_type;
  c       jsonb;
  i       int := 0;
begin
  select * into v_date from event_dates where id = p_event_date_id;
  if not found then raise exception 'DATE_NOT_FOUND'; end if;
  select * into v_event from events where id = v_date.event_id;

  if not p_admin then
    if not v_event.is_published or not v_event.registration_open then raise exception 'EVENT_CLOSED'; end if;
    if v_date.event_day < (now() at time zone v_event.timezone)::date then raise exception 'DATE_PAST'; end if;
    if v_date.registration_closes_at is not null and now() >= v_date.registration_closes_at then raise exception 'DATE_CLOSED'; end if;
    if p_invitee_id is null then raise exception 'NOT_INVITED'; end if;
  end if;

  if p_invitee_id is not null then
    select * into v_inv from invitees where id = p_invitee_id and event_id = v_event.id;
    if not found then raise exception 'NOT_INVITED'; end if;
    v_doc := v_inv.document_number;
    v_type := v_inv.document_type;
    -- Fecha asignada en la base: el invitado solo confirma esa fecha
    if not p_admin and v_inv.event_date_id is not null and v_inv.event_date_id <> p_event_date_id then
      raise exception 'WRONG_DATE_ASSIGNED';
    end if;
  end if;

  if v_n > v_event.max_companions or (v_n > 0 and v_event.companion_mode = 'NONE') then raise exception 'TOO_MANY_COMPANIONS'; end if;
  if v_event.companion_mode = 'REQUIRED' and v_n = 0 then raise exception 'COMPANION_REQUIRED'; end if;

  -- El aforo cuenta solo titulares: los acompañantes no ocupan cupo
  update event_dates set registered_count = registered_count + 1
   where id = p_event_date_id and registered_count + 1 <= capacity;
  if not found then raise exception 'SOLD_OUT'; end if;

  begin
    insert into registrations (
      event_id, event_date_id, invitee_id, full_name, email, phone, document_type, document_number,
      employee_code, company, job_title, companions_count
    ) values (
      v_event.id, p_event_date_id, p_invitee_id,
      coalesce(v_inv.full_name, trim(p_full_name)),
      lower(trim(coalesce(v_inv.email, p_email))),
      coalesce(nullif(trim(p_phone), ''), v_inv.phone),
      v_type, v_doc,
      coalesce(v_inv.employee_code, nullif(trim(p_employee_code), '')),
      coalesce(v_inv.company, nullif(trim(p_company), '')),
      coalesce(v_inv.job_title, nullif(trim(p_job_title), '')),
      v_n
    ) returning id, registrations.token into out_registration_id, out_token;
  exception when unique_violation then
    raise exception 'DUPLICATE';
  end;

  for c in select * from jsonb_array_elements(coalesce(p_companions, '[]'::jsonb)) loop
    if nullif(trim(c ->> 'document_number'), '') is null and not p_admin then
      raise exception 'INVALID';
    end if;
    i := i + 1;
    if upper(trim(c ->> 'document_number')) = v_doc then raise exception 'COMPANION_IS_HOLDER'; end if;
    begin
      insert into companions (registration_id, position, full_name, document_type, document_number)
      values (out_registration_id, i, trim(c ->> 'full_name'), (c ->> 'document_type')::document_type,
              nullif(upper(trim(c ->> 'document_number')), ''));
    exception when unique_violation then
      raise exception 'COMPANION_DUPLICATE';
    end;
  end loop;

  return next;
end $$;

create or replace function add_companion(
  p_registration_id uuid,
  p_full_name       text,
  p_document_type   document_type,
  p_document_number text,
  p_admin           boolean default false
) returns uuid
language plpgsql as $$
declare
  r       registrations%rowtype;
  v_event events%rowtype;
  v_date  event_dates%rowtype;
  v_doc   text := upper(trim(p_document_number));
  v_id    uuid;
begin
  select * into r from registrations where id = p_registration_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if r.status = 'CANCELADO' then raise exception 'CANCELLED'; end if;
  select * into v_event from events where id = r.event_id;
  select * into v_date from event_dates where id = r.event_date_id;

  if not p_admin then
    if not v_event.is_published or not v_event.registration_open then raise exception 'EVENT_CLOSED'; end if;
    if v_date.event_day < (now() at time zone v_event.timezone)::date then raise exception 'DATE_PAST'; end if;
    if v_date.registration_closes_at is not null and now() >= v_date.registration_closes_at then raise exception 'DATE_CLOSED'; end if;
  end if;
  if v_event.companion_mode = 'NONE' or r.companions_count + 1 > v_event.max_companions then
    raise exception 'TOO_MANY_COMPANIONS';
  end if;
  if length(trim(coalesce(p_full_name, ''))) < 3 or (v_doc is null and not p_admin) or length(v_doc) < 3 then raise exception 'INVALID'; end if;
  if v_doc = upper(r.document_number) then raise exception 'COMPANION_IS_HOLDER'; end if;


  begin
    insert into companions (registration_id, position, full_name, document_type, document_number)
    values (r.id,
            (select n from generate_series(1, 10) n where not exists
               (select 1 from companions where registration_id = r.id and position = n) order by n limit 1),
            trim(p_full_name), p_document_type, v_doc)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'COMPANION_DUPLICATE';
  end;

  update registrations set companions_count = companions_count + 1 where id = r.id;
  return v_id;
end $$;

-- Preserve registration tokens and check-ins while adding newly confirmed companions.
create function import_attendee_confirmation(
  p_event_id uuid, p_invitee_id uuid, p_date_id uuid, p_companions jsonb
) returns boolean
language plpgsql as $$
declare
  v_inv invitees%rowtype;
  v_reg registrations%rowtype;
  v_name text;
  v_first_error text;
begin
  select * into v_inv from invitees where id = p_invitee_id and event_id = p_event_id for no key update;
  if not found then raise exception 'NOT_INVITED'; end if;

  if p_date_id is null then
    select (array_agg(id))[1] into p_date_id
      from event_dates where event_id = p_event_id having count(*) = 1;
    if p_date_id is null then raise exception 'IMPORT_DATE_REQUIRED'; end if;
  end if;
  perform 1 from event_dates where id = p_date_id and event_id = p_event_id;
  if not found then raise exception 'DATE_NOT_FOUND'; end if;

  -- A public registration can win between lookup and creation.
  loop
    select * into v_reg from registrations
     where event_id = p_event_id and status <> 'CANCELADO'
       and (invitee_id = p_invitee_id or
            (document_type = v_inv.document_type and document_number = v_inv.document_number))
     order by (event_date_id = p_date_id) desc, id limit 1 for update;
    if found then
      if v_reg.event_date_id <> p_date_id then raise exception 'IMPORT_DATE_CONFLICT'; end if;
      for v_name in select value ->> 'full_name' from jsonb_array_elements(p_companions) loop
        if not exists (
          select 1 from companions where registration_id = v_reg.id
            and lower(regexp_replace(trim(full_name), '\s+', ' ', 'g')) = lower(v_name)
        ) then
          perform add_companion(v_reg.id, v_name, null, null, true);
        end if;
      end loop;
      return false;
    end if;

    if v_first_error is not null then raise exception '%', v_first_error; end if;
    begin
      perform * from register_attendee(p_date_id, p_invitee_id, v_inv.full_name, v_inv.email, v_inv.phone,
        v_inv.document_type, v_inv.document_number, v_inv.employee_code, v_inv.company, v_inv.job_title, p_companions, true);
      return true;
    exception when raise_exception then
      if sqlerrm not in ('DUPLICATE', 'SOLD_OUT') then raise; end if;
      v_first_error := sqlerrm;
    end;
  end loop;
end $$;
