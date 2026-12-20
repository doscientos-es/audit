-- Install once as a database migration, not from a browser or request.
-- All private objects remain outside the PostgREST exposed schemas.
create schema audit_private;
revoke all on schema audit_private from public, anon, authenticated, service_role;

create table audit_private.definitions (
  entity_type text not null check (entity_type ~ '^[a-z][a-z0-9_.-]{0,79}$'),
  action text not null check (action ~ '^[a-z][a-z0-9_.-]{0,79}$'),
  change_fields text[] not null default '{}',
  metadata_fields text[] not null default '{}',
  change_only_fields text[] not null default '{}',
  decimal_fields text[] not null default '{}',
  primary key (entity_type, action),
  check (cardinality(change_fields) + cardinality(change_only_fields) <= 32 and cardinality(metadata_fields) <= 32),
  check (not (change_fields && change_only_fields) and decimal_fields <@ change_fields)
);
create table audit_private.events (
  id uuid primary key default gen_random_uuid(),
  occurred_at timestamptz not null default clock_timestamp(),
  scope text not null,
  actor_kind text not null,
  actor_id text,
  on_behalf_of text,
  person_id text generated always as (case when actor_kind = 'user' then actor_id else on_behalf_of end) stored,
  entity_type text not null,
  entity_id text not null,
  action text not null,
  outcome text not null,
  source text not null,
  request_id text,
  idempotency_key text,
  payload jsonb not null
);
alter table audit_private.events enable row level security;
alter table audit_private.definitions enable row level security;
revoke all on all tables in schema audit_private from public, anon, authenticated, service_role;
create index audit_events_scope_time on audit_private.events (scope, occurred_at desc, id desc);
create index audit_events_entity_time on audit_private.events (scope, entity_type, entity_id, occurred_at desc, id desc);
create index audit_events_actor_time on audit_private.events (scope, actor_id, occurred_at desc, id desc) where actor_id is not null;
create index audit_events_person_time on audit_private.events (scope, person_id, occurred_at desc, id desc) where person_id is not null;
create index audit_events_request on audit_private.events (scope, request_id) where request_id is not null;
create unique index audit_events_dedup on audit_private.events (scope, source, idempotency_key) where idempotency_key is not null;

create function audit_private.valid_id(v jsonb) returns boolean language sql immutable set search_path = '' as $$
  select coalesce(jsonb_typeof(v) = 'string' and length(v #>> '{}') between 1 and 160
    and (v #>> '{}') !~ '^[[:space:]]*$' and (v #>> '{}') !~ '[[:cntrl:]]', false);
$$;
create function audit_private.valid_field(v text) returns boolean language sql immutable set search_path = '' as $$
  select v ~ '^[a-z][a-z0-9_.-]{0,79}$' and v !~* '(password|passwd|secret|token|authorization|cookie|credential|private.?key|api.?key|session|signature|body|content)';
$$;
-- Validate catalog at configuration time, not on the first business mutation.
create function audit_private.validate_definition() returns trigger
language plpgsql set search_path = '' as $$
declare k text;
begin
  if cardinality(new.change_fields || new.change_only_fields) <> (select count(distinct x) from unnest(new.change_fields || new.change_only_fields) x)
     or cardinality(new.metadata_fields) <> (select count(distinct x) from unnest(new.metadata_fields) x)
     or cardinality(new.decimal_fields) <> (select count(distinct x) from unnest(new.decimal_fields) x) then
    raise exception 'Duplicate or null audit field' using errcode = '22023';
  end if;
  foreach k in array (new.change_fields || new.change_only_fields || new.metadata_fields || new.decimal_fields) loop
    if audit_private.valid_field(k) is not true then
      raise exception 'Invalid audit catalog field' using errcode = '22023';
    end if;
  end loop;
  return new;
end;
$$;
create trigger audit_validate_definition before insert or update on audit_private.definitions
for each row execute function audit_private.validate_definition();

create function audit_private.valid_value(v jsonb) returns boolean language sql immutable set search_path = '' as $$
  select coalesce(case jsonb_typeof(v)
    when 'string' then length(v #>> '{}') <= 512 and (v #>> '{}') !~ '[[:cntrl:]]'
    when 'number' then abs((v #>> '{}')::numeric) <= 9007199254740991
    when 'boolean' then true when 'null' then true else false end, false);
$$;

-- Central validation for both explicit events and row triggers. Not callable by clients.
create function audit_private.append(p_event jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  d audit_private.definitions%rowtype;
  k text; v jsonb; change_key text; change_value jsonb;
  result uuid; existing jsonb;
begin
  if jsonb_typeof(p_event) is distinct from 'object' or octet_length(p_event::text) > 16384
    or p_event->'schemaVersion' is distinct from '1'::jsonb
    or (p_event - array['schemaVersion','scope','actor','onBehalfOf','action','entity','source','outcome','requestId','idempotencyKey','location','changes','metadata']) <> '{}'::jsonb
    or not audit_private.valid_id(p_event->'scope')
    or jsonb_typeof(p_event->'entity') is distinct from 'object'
    or ((p_event->'entity') - array['type','id']) <> '{}'::jsonb
    or not audit_private.valid_id(p_event#>'{entity,id}')
    or jsonb_typeof(p_event#>'{entity,type}') is distinct from 'string'
    or jsonb_typeof(p_event->'action') is distinct from 'string'
    or jsonb_typeof(p_event->'actor') is distinct from 'object'
    or ((p_event->'actor') - array['kind','id']) <> '{}'::jsonb
    or coalesce(p_event#>>'{actor,kind}','') not in ('user','service','automation','ai','mcp','unknown')
    or (p_event#>>'{actor,kind}' = 'unknown' and (p_event->'actor') ? 'id')
    or (p_event#>>'{actor,kind}' <> 'unknown' and not audit_private.valid_id(p_event#>'{actor,id}'))
    or coalesce(p_event->>'source','') not in ('web','mobile','api','database','job','mcp','ai','integration')
    or coalesce(p_event->>'outcome','') not in ('success','failure','denied')
    or (p_event ? 'onBehalfOf' and p_event#>>'{actor,kind}' in ('unknown','user'))
  then raise exception 'Invalid audit event' using errcode = '22023'; end if;
  foreach k in array array['onBehalfOf','requestId','idempotencyKey','location'] loop
    if p_event ? k and not audit_private.valid_id(p_event->k) then
      raise exception 'Invalid audit identifier' using errcode = '22023';
    end if;
  end loop;
  select * into d from audit_private.definitions where entity_type = p_event#>>'{entity,type}' and action = p_event->>'action';
  if not found then raise exception 'Unregistered audit action' using errcode = '22023'; end if;
  if p_event ? 'metadata' then
    if jsonb_typeof(p_event->'metadata') <> 'object' then raise exception 'Invalid metadata'; end if;
    for k,v in select * from jsonb_each(p_event->'metadata') loop
      if not audit_private.valid_field(k) or not coalesce(k = any(d.metadata_fields), false) or not audit_private.valid_value(v) then
        raise exception 'Invalid audit metadata field' using errcode = '22023';
      end if;
    end loop;
  end if;
  if p_event ? 'changes' then
    if jsonb_typeof(p_event->'changes') <> 'object' then raise exception 'Invalid changes'; end if;
    for k,v in select * from jsonb_each(p_event->'changes') loop
      if not audit_private.valid_field(k) then raise exception 'Invalid audit change field' using errcode = '22023'; end if;
      if v = '{"changed":true}'::jsonb then
        if not coalesce(k = any(d.change_only_fields), false) then raise exception 'Invalid audit marker' using errcode = '22023'; end if;
        continue;
      end if;
      if not coalesce(k = any(d.change_fields), false)
        or jsonb_typeof(v) <> 'object' or v = '{}'::jsonb or (v - array['before','after']) <> '{}'::jsonb
        or (v ? 'before' and v ? 'after' and v->'before' = v->'after')
      then raise exception 'Invalid audit change' using errcode = '22023'; end if;
      for change_key,change_value in select * from jsonb_each(v) loop
        if not audit_private.valid_value(change_value) then raise exception 'Invalid audit change value' using errcode = '22023'; end if;
        if k = any(d.decimal_fields) and change_value <> 'null'::jsonb and
          (jsonb_typeof(change_value) <> 'string' or (change_value #>> '{}') !~ '^-?(0|[1-9][0-9]*)([.][0-9]+)?$')
        then raise exception 'Invalid decimal audit value' using errcode = '22023'; end if;
      end loop;
    end loop;
  end if;
  insert into audit_private.events(scope,actor_kind,actor_id,on_behalf_of,entity_type,entity_id,action,outcome,source,request_id,idempotency_key,payload)
  values (p_event->>'scope',p_event#>>'{actor,kind}',p_event#>>'{actor,id}',p_event->>'onBehalfOf',p_event#>>'{entity,type}',p_event#>>'{entity,id}',p_event->>'action',p_event->>'outcome',p_event->>'source',p_event->>'requestId',p_event->>'idempotencyKey',p_event)
  on conflict (scope,source,idempotency_key) where idempotency_key is not null do nothing
  returning id into result;
  if result is null then
    select id,payload into result,existing from audit_private.events
      where scope = p_event->>'scope' and source = p_event->>'source' and idempotency_key = p_event->>'idempotencyKey';
    if result is null or existing is distinct from p_event then
      raise exception 'Audit idempotency conflict' using errcode = '23505';
    end if;
  end if;
  return result;
end;
$$;

-- Explicit workflow recording is service-only. The caller must verify identity and domain authorization.
-- Never proxy this RPC accepting arbitrary event JSON from the browser.
create function public.doscientos_audit_append(p_event jsonb) returns uuid
language sql security definer set search_path = '' as $$
  select audit_private.append(p_event);
$$;
revoke all on function public.doscientos_audit_append(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.doscientos_audit_append(jsonb) to service_role;

-- App-owned membership/role mapping. Only current, active membership may return own/team.
-- Default denies access. Team means permission to query allowed events of other people.
create function audit_private.access_level(p_scope text)
returns text language sql stable security definer set search_path = '' as $$
  select 'none'::text;
$$;
-- Domain authorization in addition to the mandatory scope/person gate. Default deny.
-- May restrict by cases, HR, entities, action, actor, source or logical location.
create function audit_private.can_read_event(
  p_scope text, p_entity_type text, p_entity_id text, p_actor_id text, p_action text, p_actor_kind text,
  p_person_id text, p_location text, p_source text, p_view text
) returns boolean language sql stable security definer set search_path = '' as $$
  select false;
$$;
create function public.doscientos_audit_access(p_scope text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare access text;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not audit_private.valid_id(to_jsonb(p_scope)) then raise exception 'Invalid audit scope' using errcode = '22023'; end if;
  access := audit_private.access_level(p_scope);
  return case when access in ('own','team') then access else 'none' end;
end;
$$;
revoke all on function public.doscientos_audit_access(text) from public, anon, authenticated, service_role;
grant execute on function public.doscientos_audit_access(text) to authenticated;

create function public.doscientos_audit_list(
  p_scope text, p_entity_type text default null, p_entity_id text default null,
  p_actor_id text default null, p_action text default null, p_outcome text default null,
  p_request_id text default null, p_from timestamptz default null, p_until timestamptz default null,
  p_cursor_at timestamptz default null, p_cursor_id uuid default null, p_limit integer default 51,
  p_person_id text default null, p_location text default null, p_source text default null,
  p_view text default 'own'
) returns setof jsonb language plpgsql stable security definer
set search_path = '' set plan_cache_mode = force_custom_plan as $$
declare
  uid text := auth.uid()::text;
  access text;
  effective_person text;
begin
  if uid is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not audit_private.valid_id(to_jsonb(p_scope)) or p_limit is null or p_limit not between 1 and 101
    or (p_cursor_at is null) <> (p_cursor_id is null)
    or (p_entity_id is not null and p_entity_type is null)
    or (p_from is not null and p_until is not null and p_from > p_until)
    or p_view is null or p_view not in ('own','team')
    or (p_person_id is not null and not audit_private.valid_id(to_jsonb(p_person_id)))
    or (p_actor_id is not null and not audit_private.valid_id(to_jsonb(p_actor_id)))
    or (p_entity_id is not null and not audit_private.valid_id(to_jsonb(p_entity_id)))
    or (p_request_id is not null and not audit_private.valid_id(to_jsonb(p_request_id)))
    or (p_location is not null and not audit_private.valid_id(to_jsonb(p_location)))
    or (p_entity_type is not null and p_entity_type !~ '^[a-z][a-z0-9_.-]{0,79}$')
    or (p_action is not null and p_action !~ '^[a-z][a-z0-9_.-]{0,79}$')
    or (p_outcome is not null and p_outcome not in ('success','failure','denied'))
    or (p_source is not null and p_source not in ('web','mobile','api','database','job','mcp','ai','integration'))
  then raise exception 'Invalid audit query' using errcode = '22023'; end if;
  access := public.doscientos_audit_access(p_scope);
  if access = 'none' or (p_view = 'team' and access <> 'team')
    or (p_view = 'own' and p_person_id is not null and p_person_id <> uid)
  then raise exception 'Audit access denied' using errcode = '42501'; end if;
  effective_person := case when p_view = 'own' then uid else p_person_id end;
  return query select (e.payload - 'idempotencyKey') || jsonb_build_object('id', e.id, 'occurredAt', to_char(e.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
    from audit_private.events e
    where e.scope = p_scope
      and (p_entity_type is null or e.entity_type = p_entity_type)
      and (p_entity_id is null or e.entity_id = p_entity_id)
      and (p_actor_id is null or e.actor_id = p_actor_id)
      and (effective_person is null or e.person_id = effective_person)
      and (p_location is null or e.payload->>'location' = p_location)
      and (p_source is null or e.source = p_source)
      and (p_action is null or e.action = p_action)
      and (p_outcome is null or e.outcome = p_outcome)
      and (p_request_id is null or e.request_id = p_request_id)
      and (p_from is null or e.occurred_at >= p_from)
      and (p_until is null or e.occurred_at < p_until)
      and (p_cursor_at is null or (e.occurred_at,e.id) < (p_cursor_at,p_cursor_id))
      and audit_private.can_read_event(e.scope,e.entity_type,e.entity_id,e.actor_id,e.action,e.actor_kind,e.person_id,e.payload->>'location',e.source,p_view)
    order by e.occurred_at desc,e.id desc limit p_limit;
end;
$$;
revoke all on function public.doscientos_audit_list(text,text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,uuid,integer,text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.doscientos_audit_list(text,text,text,text,text,text,text,timestamptz,timestamptz,timestamptz,uuid,integer,text,text,text,text) to authenticated;

-- Opt-in AFTER row trigger: arguments entity type, scope column, identifier column, optional location column.
-- Use a real scope column (constant generated column for single-company applications).
-- Only configured field changes are logged, and failure rolls back the business transaction.
create function audit_private.capture_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  old_row jsonb; new_row jsonb; row_data jsonb; d audit_private.definitions%rowtype;
  field text; old_value jsonb; new_value jsonb; changes jsonb := '{}'; item jsonb; actor jsonb; event jsonb;
  event_action text; uid uuid := auth.uid();
begin
  if tg_nargs not in (3,4) or tg_level <> 'ROW' or tg_when <> 'AFTER' then raise exception 'Invalid audit trigger configuration'; end if;
  if tg_op <> 'INSERT' then old_row := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then new_row := to_jsonb(new); end if;
  row_data := coalesce(new_row, old_row);
  if tg_op = 'UPDATE' and (old_row->tg_argv[1] is distinct from new_row->tg_argv[1] or old_row->tg_argv[2] is distinct from new_row->tg_argv[2]) then
    raise exception 'Audit scope and entity ID must be immutable for row capture';
  end if;
  event_action := case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'updated' when 'DELETE' then 'deleted' end;
  select * into d from audit_private.definitions where entity_type = tg_argv[0] and action = event_action;
  if not found then raise exception 'Audit trigger action not registered'; end if;
  foreach field in array d.change_fields loop
    if not audit_private.valid_field(field) or not (row_data ? field) then raise exception 'Invalid audited column'; end if;
    if tg_op = 'UPDATE' and old_row->field is not distinct from new_row->field then continue; end if;
    item := '{}';
    old_value := old_row->field;
    new_value := new_row->field;
    if field = any(d.decimal_fields) then
      if old_value is not null and old_value <> 'null'::jsonb then old_value := to_jsonb(old_row->>field); end if;
      if new_value is not null and new_value <> 'null'::jsonb then new_value := to_jsonb(new_row->>field); end if;
    end if;
    if old_row is not null then item := item || jsonb_build_object('before',old_value); end if;
    if new_row is not null then item := item || jsonb_build_object('after',new_value); end if;
    changes := changes || jsonb_build_object(field,item);
  end loop;
  foreach field in array d.change_only_fields loop
    if not audit_private.valid_field(field) or not (row_data ? field) then raise exception 'Invalid audited marker column'; end if;
    if tg_op = 'UPDATE' and old_row->field is not distinct from new_row->field then continue; end if;
    changes := changes || jsonb_build_object(field,jsonb_build_object('changed',true));
  end loop;
  if tg_op = 'UPDATE' and changes = '{}' then return null; end if;
  actor := case when uid is null then '{"kind":"unknown"}'::jsonb else jsonb_build_object('kind','user','id',uid::text) end;
  event := jsonb_build_object('schemaVersion',1,'scope',row_data->>tg_argv[1],'actor',actor,'action',event_action,
    'entity',jsonb_build_object('type',tg_argv[0],'id',row_data->>tg_argv[2]),'source','database','outcome','success','changes',changes);
  if tg_nargs = 4 then
    if not (row_data ? tg_argv[3]) then raise exception 'Invalid audit location column'; end if;
    if row_data->>tg_argv[3] is not null then event := event || jsonb_build_object('location',row_data->>tg_argv[3]); end if;
  end if;
  perform audit_private.append(event);
  return null;
end;
$$;
revoke all on all functions in schema audit_private from public, anon, authenticated, service_role;
