-- =====================================================================
-- 0028 · Invitados del titular que vienen en la base (una fila por invitado, p. ej. sus hijos)
--   invitees.companions: [{full_name, document_type, document_number, extra}]
--   companions.extra: datos del invitado (sexo, edad, fecha de nacimiento…)
--   attach_base_companions: pasa los invitados de la base a la inscripción del titular
--   (con p_add = false solo completa los datos de los que ya están inscritos)
--   (no aplica el máximo de acompañantes del evento: la base es la que manda)
-- =====================================================================
alter table invitees add column if not exists companions jsonb not null default '[]'::jsonb;
alter table companions add column if not exists extra jsonb not null default '{}'::jsonb;

create or replace function attach_base_companions(p_registration_id uuid, p_add boolean default true) returns int
language plpgsql as $$
declare
  r      registrations%rowtype;
  v_list jsonb;
  c      jsonb;
  v_doc  text;
  v_name text;
  v_id   uuid;
  v_pos  int;
  v_added int := 0;
begin
  select * into r from registrations where id = p_registration_id for update;
  if not found or r.invitee_id is null then return 0; end if;
  select companions into v_list from invitees where id = r.invitee_id;
  for c in select * from jsonb_array_elements(coalesce(v_list, '[]'::jsonb)) loop
    v_doc := nullif(upper(trim(coalesce(c ->> 'document_number', ''))), '');
    v_name := trim(c ->> 'full_name');
    if v_name is null or length(v_name) < 2 then continue; end if;
    select id into v_id from companions
     where registration_id = r.id
       and ((v_doc is not null and document_number = v_doc) or lower(full_name) = lower(v_name))
     limit 1;
    if v_id is not null then
      update companions set extra = coalesce(c -> 'extra', '{}'::jsonb) where id = v_id;
      -- Completa el DNI si el invitado se registró sin él
      if v_doc is not null then
        begin
          update companions set document_type = coalesce((c ->> 'document_type')::document_type, 'DNI'), document_number = v_doc
           where id = v_id and document_number is null;
        exception when unique_violation then null;
        end;
      end if;
      continue;
    end if;
    if not p_add then continue; end if;
    select coalesce(max(position), 0) + 1 into v_pos from companions where registration_id = r.id;
    if v_pos > 10 then exit; end if;
    begin
      insert into companions (registration_id, position, full_name, document_type, document_number, extra)
      values (r.id, v_pos, v_name, case when v_doc is null then null else coalesce((c ->> 'document_type')::document_type, 'DNI') end,
              v_doc, coalesce(c -> 'extra', '{}'::jsonb));
    exception when unique_violation then
      insert into companions (registration_id, position, full_name, extra)
      values (r.id, v_pos, v_name, coalesce(c -> 'extra', '{}'::jsonb));
    end;
    v_added := v_added + 1;
  end loop;
  if v_added > 0 then
    update registrations set companions_count = (select count(*) from companions where registration_id = r.id) where id = r.id;
  end if;
  return v_added;
end $$;
