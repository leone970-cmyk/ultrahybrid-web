-- HYROX teams: reviewed migration candidate. Apply with Supabase apply_migration.
-- Every operation uses auth.uid(); no athlete_data payload or service-role client.
-- The private schema is intentionally outside the Data API's exposed schemas.

create schema if not exists hyrox_private;
revoke all on schema hyrox_private from public, anon, authenticated;
grant usage on schema hyrox_private to authenticated;

create table hyrox_private.teams (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  format text not null check (format in ('doubles', 'relay')),
  data_version integer not null default 1 check (data_version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index hyrox_teams_owner on hyrox_private.teams(owner_id);

create table hyrox_private.members (
  team_id uuid not null references hyrox_private.teams(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 80),
  performance jsonb,
  shared_at timestamptz,
  joined_at timestamptz not null default now(),
  primary key(team_id, user_id),
  check ((performance is null) = (shared_at is null))
);
create index hyrox_members_user on hyrox_private.members(user_id, team_id);

create table hyrox_private.invites (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references hyrox_private.teams(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  consumed_by uuid references auth.users(id) on delete set null,
  revoked_at timestamptz
);
create index hyrox_invites_team_created on hyrox_private.invites(team_id, created_at);
create index hyrox_invites_creator on hyrox_private.invites(created_by);
create index hyrox_invites_consumer on hyrox_private.invites(consumed_by) where consumed_by is not null;

create table hyrox_private.plans (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references hyrox_private.teams(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 80),
  strategy jsonb not null,
  version integer not null default 1 check (version > 0),
  data_version integer not null check (data_version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index hyrox_plans_team_author on hyrox_private.plans(team_id, author_id);
create index hyrox_plans_author on hyrox_private.plans(author_id);

alter table hyrox_private.teams enable row level security;
alter table hyrox_private.members enable row level security;
alter table hyrox_private.invites enable row level security;
alter table hyrox_private.plans enable row level security;
-- No direct client table access. All reads and writes pass the checked dispatcher.
revoke all on all tables in schema hyrox_private from public, anon, authenticated;

create function hyrox_private.check_object(p_value jsonb, p_allowed text[], p_label text)
returns void language plpgsql immutable security invoker set search_path = '' as $$
begin
  if p_value is null or jsonb_typeof(p_value) <> 'object' then
    raise sqlstate 'PT400' using message = p_label || ' inválido.';
  end if;
  if exists (select 1 from jsonb_object_keys(p_value) k where not (k = any(p_allowed))) then
    raise sqlstate 'PT400' using message = p_label || ' contém um campo não permitido.';
  end if;
end;
$$;

create function hyrox_private.clean_text(p_value jsonb, p_max integer, p_label text, p_required boolean default false, p_multiline boolean default false)
returns text language plpgsql immutable security invoker set search_path = '' as $$
declare v_text text;
begin
  if p_value is null or p_value = 'null'::jsonb then
    if not p_required then return ''; end if;
    raise sqlstate 'PT400' using message = 'Confira ' || p_label || '.';
  end if;
  if jsonb_typeof(p_value) <> 'string' then
    raise sqlstate 'PT400' using message = p_label || ' inválido.';
  end if;
  v_text := p_value #>> '{}';
  if (case when p_multiline then translate(v_text,E'\n\r\t','') else v_text end) ~ '[[:cntrl:]]' then
    raise sqlstate 'PT400' using message = p_label || ' inválido.';
  end if;
  v_text := btrim(replace(replace(v_text,E'\r\n',E'\n'),E'\r',E'\n'),E' \n\r\t');
  if char_length(v_text) > p_max or (p_required and v_text = '') then
    raise sqlstate 'PT400' using message = 'Confira ' || p_label || '.';
  end if;
  return v_text;
end;
$$;

create function hyrox_private.clean_number(p_value jsonb, p_min numeric, p_max numeric, p_label text)
returns numeric language plpgsql immutable security invoker set search_path = '' as $$
declare v_number numeric;
begin
  if p_value is null or p_value = 'null'::jsonb or p_value = '""'::jsonb then return null; end if;
  if jsonb_typeof(p_value) <> 'number' then
    raise sqlstate 'PT400' using message = p_label || ' inválido.';
  end if;
  v_number := (p_value #>> '{}')::numeric;
  if v_number < p_min or v_number > p_max then
    raise sqlstate 'PT400' using message = p_label || ' inválido.';
  end if;
  return round(v_number, 3);
end;
$$;

create function hyrox_private.clean_uuid(p_value jsonb)
returns uuid language plpgsql immutable security invoker set search_path = '' as $$
declare v_text text;
begin
  v_text := hyrox_private.clean_text(p_value, 36, 'Identificador', true);
  if v_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise sqlstate 'PT400' using message = 'Identificador inválido.';
  end if;
  return v_text::uuid;
end;
$$;

create function hyrox_private.clean_version(p_value jsonb)
returns integer language plpgsql immutable security invoker set search_path = '' as $$
declare v_number numeric;
begin
  v_number := hyrox_private.clean_number(p_value, 1, 2147483647, 'Versão');
  if v_number is null or (p_value #>> '{}')::numeric <> trunc((p_value #>> '{}')::numeric) then
    raise sqlstate 'PT400' using message = 'Atualize os dados antes de salvar novamente.';
  end if;
  return v_number::integer;
end;
$$;

create function hyrox_private.clean_performance(p_value jsonb)
returns jsonb language plpgsql immutable security invoker set search_path = '' as $$
declare
  v_source jsonb; v_stations jsonb; v_normalized jsonb := '{}'::jsonb;
  v_basis text; v_kind text; v_date text; v_date_value date; v_key text;
  v_official numeric; v_penalty numeric;
  v_keys constant text[] := array['ski','sled_push','sled_pull','burpee','row','farmers','lunge','wallball'];
begin
  perform hyrox_private.check_object(p_value, array['schema','basis','runPaceSec','stationSeconds','source','officialTotalSec','penaltySec','adjustedTotalSec','context'], 'Resumo de desempenho');
  if p_value ? 'schema' and p_value->'schema' not in ('1'::jsonb, 'null'::jsonb) then
    raise sqlstate 'PT400' using message = 'Versão de resumo não suportada.';
  end if;
  v_basis := hyrox_private.clean_text(p_value->'basis', 20, 'Base do desempenho', true);
  if v_basis not in ('individual','team','manual') then
    raise sqlstate 'PT400' using message = 'Informe se os tempos são individuais, de equipe ou informados manualmente.';
  end if;
  v_stations := coalesce(nullif(p_value->'stationSeconds', 'null'::jsonb), '{}'::jsonb);
  perform hyrox_private.check_object(v_stations, v_keys, 'Tempos de estações');
  foreach v_key in array v_keys loop
    v_normalized := v_normalized || jsonb_build_object(v_key, hyrox_private.clean_number(v_stations->v_key, 0.001, 21600, 'Tempo de estação'));
  end loop;
  v_source := coalesce(nullif(p_value->'source', 'null'::jsonb), '{"kind":"manual"}'::jsonb);
  perform hyrox_private.check_object(v_source, array['kind','event','date','category','sourceId'], 'Origem');
  v_kind := hyrox_private.clean_text(v_source->'kind', 10, 'Origem', true);
  if v_kind not in ('manual','race') then raise sqlstate 'PT400' using message = 'Origem inválida.'; end if;
  v_date := hyrox_private.clean_text(v_source->'date', 10, 'Data');
  if v_date <> '' then
    if v_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise sqlstate 'PT400' using message = 'Data inválida.'; end if;
    begin v_date_value := v_date::date;
    exception when invalid_datetime_format or datetime_field_overflow then
      raise sqlstate 'PT400' using message = 'Data inválida.';
    end;
    if to_char(v_date_value, 'YYYY-MM-DD') <> v_date then raise sqlstate 'PT400' using message = 'Data inválida.'; end if;
  end if;
  v_official := hyrox_private.clean_number(p_value->'officialTotalSec', 0.001, 86400, 'Tempo oficial');
  v_penalty := hyrox_private.clean_number(p_value->'penaltySec', 0, 86400, 'Penalidade');
  if v_official is not null and v_penalty is not null and v_penalty >= v_official then
    raise sqlstate 'PT400' using message = 'A penalidade deve ser menor que o tempo oficial.';
  end if;
  return jsonb_build_object(
    'schema', 1, 'basis', v_basis,
    'runPaceSec', hyrox_private.clean_number(p_value->'runPaceSec', 60, 1800, 'Ritmo de corrida'),
    'stationSeconds', v_normalized,
    'source', jsonb_build_object('kind',v_kind,'event',hyrox_private.clean_text(v_source->'event',120,'Evento'),'date',v_date,'category',hyrox_private.clean_text(v_source->'category',80,'Categoria'),'sourceId',hyrox_private.clean_text(v_source->'sourceId',200,'Identidade da prova')),
    'officialTotalSec', v_official, 'penaltySec', v_penalty,
    'adjustedTotalSec', case when v_official is not null and v_penalty is not null then v_official-v_penalty else null end,
    'context', hyrox_private.clean_text(p_value->'context',500,'Contexto',false,true)
  );
end;
$$;

create function hyrox_private.clean_strategy(p_value jsonb, p_format text, p_members uuid[])
returns jsonb language plpgsql immutable security invoker set search_path = '' as $$
declare
  v_keys constant text[] := array['ski','sled_push','sled_pull','burpee','row','farmers','lunge','wallball'];
  v_status text; v_rows jsonb; v_row jsonb; v_items jsonb; v_item jsonb; v_key text;
  v_rows_out jsonb := '[]'::jsonb; v_items_out jsonb;
  v_seen text[] := array[]::text[]; v_in_row uuid[]; v_assigned uuid[] := array[]::uuid[];
  v_user uuid; v_share numeric; v_total numeric; v_count integer;
begin
  perform hyrox_private.check_object(p_value, array['schema','status','targetSec','runPaceSec','roxzoneSec','transitionSec','notes','stations'], 'Estratégia');
  if p_value ? 'schema' and p_value->'schema' not in ('1'::jsonb, 'null'::jsonb) then
    raise sqlstate 'PT400' using message = 'Versão de estratégia não suportada.';
  end if;
  if p_format not in ('doubles','relay') or p_members is null then raise sqlstate 'PT400' using message = 'Equipe inválida.'; end if;
  v_status := coalesce(nullif(hyrox_private.clean_text(p_value->'status',10,'Situação da estratégia'), ''), 'draft');
  if v_status not in ('draft','ready') then raise sqlstate 'PT400' using message = 'Situação da estratégia inválida.'; end if;
  v_rows := coalesce(nullif(p_value->'stations','null'::jsonb),'[]'::jsonb);
  if jsonb_typeof(v_rows) <> 'array' then raise sqlstate 'PT400' using message = 'Estações inválidas.'; end if;
  if jsonb_array_length(v_rows) > 8 then raise sqlstate 'PT400' using message = 'A estratégia deve conter no máximo oito estações.'; end if;
  for v_row in select value from jsonb_array_elements(v_rows) loop
    perform hyrox_private.check_object(v_row,array['key','allocations','targetSec'],'Estação');
    v_key := hyrox_private.clean_text(v_row->'key',20,'Estação',true);
    if not (v_key = any(v_keys)) or v_key = any(v_seen) then raise sqlstate 'PT400' using message = 'Estação inválida ou repetida.'; end if;
    v_seen := array_append(v_seen,v_key);
    v_items := coalesce(nullif(v_row->'allocations','null'::jsonb),'[]'::jsonb);
    if jsonb_typeof(v_items) <> 'array' then raise sqlstate 'PT400' using message = 'Distribuição da estação inválida.'; end if;
    if jsonb_array_length(v_items) > 4 then raise sqlstate 'PT400' using message = 'Distribuição da estação inválida.'; end if;
    v_items_out := '[]'::jsonb; v_in_row := array[]::uuid[]; v_total := 0;
    for v_item in select value from jsonb_array_elements(v_items) loop
      perform hyrox_private.check_object(v_item,array['userId','share'],'Participação');
      v_user := hyrox_private.clean_uuid(v_item->'userId');
      if not (v_user = any(p_members)) or v_user = any(v_in_row) then
        raise sqlstate 'PT400' using message = 'A distribuição deve usar os participantes atuais da equipe.';
      end if;
      v_share := hyrox_private.clean_number(v_item->'share',0.001,100,'Percentual');
      if v_share is null then raise sqlstate 'PT400' using message = 'Informe a participação na estação.'; end if;
      v_total := v_total+v_share;
      v_in_row := array_append(v_in_row,v_user); v_assigned := array_append(v_assigned,v_user);
      v_items_out := v_items_out || jsonb_build_array(jsonb_build_object('userId',v_user,'share',v_share));
    end loop;
    if cardinality(v_in_row) > 0 and abs(v_total-100) > 0.001 then
      raise sqlstate 'PT400' using message = 'A distribuição de cada estação deve somar 100%.';
    end if;
    if v_status = 'ready' and cardinality(v_in_row) = 0 then
      raise sqlstate 'PT400' using message = 'Distribua todas as estações antes de marcar a estratégia como pronta.';
    end if;
    if p_format = 'relay' and cardinality(v_in_row) > 0 and (cardinality(v_in_row) <> 1 or v_total <> 100) then
      raise sqlstate 'PT400' using message = 'No quarteto, uma pessoa completa cada bloco de corrida e estação.';
    end if;
    v_rows_out := v_rows_out || jsonb_build_array(jsonb_build_object('key',v_key,'allocations',v_items_out,'targetSec',hyrox_private.clean_number(v_row->'targetSec',0.001,21600,'Meta de estação')));
  end loop;
  if v_status = 'ready' then
    if jsonb_array_length(v_rows) <> 8 then raise sqlstate 'PT400' using message = 'Uma estratégia pronta precisa das oito estações.'; end if;
    if cardinality(p_members) <> (case when p_format = 'relay' then 4 else 2 end) then
      raise sqlstate 'PT400' using message = 'Complete a equipe antes de marcar a estratégia como pronta.';
    end if;
    if p_format = 'relay' then
      foreach v_user in array p_members loop
        select count(*) into v_count from unnest(v_assigned) a where a = v_user;
        if v_count <> 2 then raise sqlstate 'PT400' using message = 'No quarteto, cada participante deve completar exatamente dois blocos.'; end if;
      end loop;
    end if;
  end if;
  return jsonb_build_object('schema',1,'status',v_status,
    'targetSec',hyrox_private.clean_number(p_value->'targetSec',0.001,86400,'Meta total'),
    'runPaceSec',hyrox_private.clean_number(p_value->'runPaceSec',60,1800,'Ritmo de corrida'),
    'roxzoneSec',hyrox_private.clean_number(p_value->'roxzoneSec',0,21600,'Roxzone'),
    'transitionSec',hyrox_private.clean_number(p_value->'transitionSec',0,21600,'Transições'),
    'notes',hyrox_private.clean_text(p_value->'notes',1000,'Observações',false,true),'stations',v_rows_out);
end;
$$;

-- A membership/snapshot change also invalidates older plans. The trigger covers
-- account deletion cascades in addition to the authenticated application paths.
create function hyrox_private.touch_member_team()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  update hyrox_private.teams set data_version=data_version+1, updated_at=now()
  where id=coalesce(new.team_id,old.team_id);
  return null;
end;
$$;
create trigger hyrox_member_change after insert or update or delete on hyrox_private.members
for each row execute function hyrox_private.touch_member_team();

create function hyrox_private.team_document(p_team_id uuid, p_user_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare v_team hyrox_private.teams%rowtype; v_members jsonb; v_plans jsonb;
begin
  if auth.uid() is null or p_user_id is distinct from auth.uid() or not exists (
    select 1 from hyrox_private.members m where m.team_id=p_team_id and m.user_id=p_user_id
  ) then raise sqlstate 'PT403' using message = 'Você não participa desta equipe.'; end if;
  select * into v_team from hyrox_private.teams where id=p_team_id;
  if not found then raise sqlstate 'PT403' using message = 'Você não participa desta equipe.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name,'performance',m.performance,'sharedAt',m.shared_at,'joinedAt',m.joined_at) order by m.joined_at,m.user_id),'[]'::jsonb)
  into v_members from hyrox_private.members m where m.team_id=p_team_id;
  select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'authorId',p.author_id,'title',p.title,'strategy',p.strategy,'version',p.version,'dataVersion',p.data_version,'stale',p.data_version<>v_team.data_version,'createdAt',p.created_at,'updatedAt',p.updated_at) order by p.updated_at desc,p.id),'[]'::jsonb)
  into v_plans from hyrox_private.plans p where p.team_id=p_team_id;
  return jsonb_build_object('userId',p_user_id,'team',jsonb_build_object(
    'id',v_team.id,'name',v_team.name,'format',v_team.format,'capacity',case when v_team.format='relay' then 4 else 2 end,
    'ownerId',v_team.owner_id,'dataVersion',v_team.data_version,'createdAt',v_team.created_at,'updatedAt',v_team.updated_at,'members',v_members,'plans',v_plans));
end;
$$;

create function hyrox_private.team_action(p_input jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_action text; v_fields text[]; v_team_id uuid;
  v_team hyrox_private.teams%rowtype; v_invite hyrox_private.invites%rowtype; v_plan hyrox_private.plans%rowtype;
  v_name text; v_display text; v_format text; v_code text; v_target uuid; v_plan_id uuid;
  v_members uuid[]; v_count integer; v_version integer; v_data_version integer;
  v_payload jsonb; v_strategy jsonb; v_result jsonb; v_expires timestamptz;
begin
  if v_uid is null or coalesce((auth.jwt()->>'is_anonymous')='true',false) then
    raise sqlstate 'PT401' using message = 'Use uma conta cadastrada para acessar as equipes.';
  end if;
  if not exists (select 1 from auth.users where id=v_uid and is_anonymous=false) then
    raise sqlstate 'PT401' using message = 'Sessão inválida. Entre novamente.';
  end if;
  if p_input is not null and octet_length(p_input::text) > 64000 then
    raise sqlstate 'PT413' using message = 'A solicitação excedeu o limite de tamanho.';
  end if;
  v_action := hyrox_private.clean_text(p_input->'action',20,'Ação',true);
  v_fields := case v_action
    when 'list' then array['action']
    when 'create' then array['action','name','format','displayName']
    when 'join' then array['action','code','displayName']
    when 'detail' then array['action','teamId']
    when 'invite' then array['action','teamId']
    when 'revokeInvites' then array['action','teamId']
    when 'leave' then array['action','teamId']
    when 'removeMember' then array['action','teamId','userId']
    when 'share' then array['action','teamId','consent','performance']
    when 'unshare' then array['action','teamId']
    when 'plan' then array['action','teamId','id','version','dataVersion','title','strategy']
    when 'deletePlan' then array['action','teamId','id','version']
    else null end;
  if v_fields is null then raise sqlstate 'PT400' using message = 'Ação desconhecida.'; end if;
  perform hyrox_private.check_object(p_input,v_fields,'Solicitação');

  if v_action='list' then
    select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'format',t.format,'capacity',case when t.format='relay' then 4 else 2 end,'ownerId',t.owner_id,'memberCount',(select count(*) from hyrox_private.members c where c.team_id=t.id),'dataVersion',t.data_version,'updatedAt',t.updated_at) order by t.updated_at desc,t.id),'[]'::jsonb)
    into v_result from hyrox_private.teams t join hyrox_private.members m on m.team_id=t.id and m.user_id=v_uid;
    return jsonb_build_object('userId',v_uid,'teams',v_result);
  end if;
  if v_action='detail' then
    return hyrox_private.team_document(hyrox_private.clean_uuid(p_input->'teamId'),v_uid);
  end if;

  -- User lock precedes the team lock for every mutation. It makes the per-user
  -- team cap atomic for concurrent create/join requests from multiple clients.
  perform pg_advisory_xact_lock(hashtextextended('hyrox-user:'||v_uid::text,0));
  if v_action='create' then
    v_name:=hyrox_private.clean_text(p_input->'name',80,'Nome da equipe',true);
    v_display:=hyrox_private.clean_text(p_input->'displayName',80,'Seu nome',true);
    v_format:=hyrox_private.clean_text(p_input->'format',10,'Formato',true);
    if v_format not in ('doubles','relay') then raise sqlstate 'PT400' using message = 'Escolha dupla ou quarteto.'; end if;
    if (select count(*) from hyrox_private.members where user_id=v_uid)>=12 then raise sqlstate 'PT429' using message = 'Você já participa de 12 equipes. Saia de uma antes de criar outra.'; end if;
    insert into hyrox_private.teams(owner_id,name,format) values(v_uid,v_name,v_format) returning id into v_team_id;
    insert into hyrox_private.members(team_id,user_id,display_name) values(v_team_id,v_uid,v_display);
    return hyrox_private.team_document(v_team_id,v_uid);
  end if;

  if v_action='join' then
    v_code:=lower(regexp_replace(hyrox_private.clean_text(p_input->'code',100,'Código do convite',true),'[[:space:]-]','','g'));
    v_display:=hyrox_private.clean_text(p_input->'displayName',80,'Seu nome',true);
    if v_code !~ '^[0-9a-f]{32}$' then raise sqlstate 'PT400' using message = 'Confira o código do convite.'; end if;
    select team_id into v_team_id from hyrox_private.invites where token_hash=extensions.digest(v_code,'sha256');
    if not found then raise sqlstate 'PT400' using message = 'Convite inválido, expirado ou já utilizado.'; end if;
    select * into v_team from hyrox_private.teams where id=v_team_id for update;
    if not found then raise sqlstate 'PT400' using message = 'Convite inválido, expirado ou já utilizado.'; end if;
    select * into v_invite from hyrox_private.invites where token_hash=extensions.digest(v_code,'sha256') and team_id=v_team_id for update;
    if not found then raise sqlstate 'PT400' using message = 'Convite inválido, expirado ou já utilizado.'; end if;
    if v_invite.consumed_by=v_uid and exists(select 1 from hyrox_private.members where team_id=v_team_id and user_id=v_uid) then
      return hyrox_private.team_document(v_team_id,v_uid);
    end if;
    if v_invite.consumed_at is not null or v_invite.revoked_at is not null or v_invite.expires_at<=now() then
      raise sqlstate 'PT400' using message = 'Convite inválido, expirado ou já utilizado.';
    end if;
    if exists(select 1 from hyrox_private.members where team_id=v_team_id and user_id=v_uid) then return hyrox_private.team_document(v_team_id,v_uid); end if;
    if (select count(*) from hyrox_private.members where user_id=v_uid)>=12 then raise sqlstate 'PT429' using message = 'Você já participa de 12 equipes. Saia de uma antes de entrar em outra.'; end if;
    if (select count(*) from hyrox_private.members where team_id=v_team_id)>=(case when v_team.format='relay' then 4 else 2 end) then
      raise sqlstate 'PT409' using message = 'A equipe já está completa.';
    end if;
    insert into hyrox_private.members(team_id,user_id,display_name) values(v_team_id,v_uid,v_display);
    update hyrox_private.invites set consumed_at=now(),consumed_by=v_uid where id=v_invite.id;
    return hyrox_private.team_document(v_team_id,v_uid);
  end if;

  v_team_id:=hyrox_private.clean_uuid(p_input->'teamId');
  select * into v_team from hyrox_private.teams where id=v_team_id for update;
  if not found or not exists(select 1 from hyrox_private.members where team_id=v_team_id and user_id=v_uid) then
    raise sqlstate 'PT403' using message = 'Você não participa desta equipe.';
  end if;
  if v_action in ('invite','revokeInvites','removeMember') and v_team.owner_id<>v_uid then
    raise sqlstate 'PT403' using message = 'Somente quem administra a equipe pode fazer esta alteração.';
  end if;

  if v_action='invite' then
    if (select count(*) from hyrox_private.members where team_id=v_team_id)>=(case when v_team.format='relay' then 4 else 2 end) then raise sqlstate 'PT409' using message = 'A equipe já está completa.'; end if;
    if (select count(*) from hyrox_private.invites where team_id=v_team_id and created_at>now()-interval '1 hour')>=10 then
      raise sqlstate 'PT429' using message = 'Aguarde antes de criar novos convites para esta equipe.';
    end if;
    if (select count(*) from hyrox_private.invites where team_id=v_team_id and consumed_at is null and revoked_at is null and expires_at>now())>=10 then
      raise sqlstate 'PT429' using message = 'Revogue os convites anteriores antes de criar outros.';
    end if;
    delete from hyrox_private.invites where team_id=v_team_id and expires_at<now()-interval '30 days';
    v_code:=encode(extensions.gen_random_bytes(16),'hex'); v_expires:=now()+interval '7 days';
    insert into hyrox_private.invites(team_id,created_by,token_hash,expires_at) values(v_team_id,v_uid,extensions.digest(v_code,'sha256'),v_expires);
    return jsonb_build_object('teamId',v_team_id,'code',v_code,'expiresAt',v_expires);
  elsif v_action='revokeInvites' then
    update hyrox_private.invites set revoked_at=now() where team_id=v_team_id and consumed_at is null and revoked_at is null;
    return jsonb_build_object('teamId',v_team_id,'revoked',true);
  elsif v_action='share' then
    if p_input->'consent' is distinct from 'true'::jsonb then raise sqlstate 'PT400' using message = 'Confirme quais dados deseja compartilhar com a equipe.'; end if;
    v_payload:=hyrox_private.clean_performance(p_input->'performance');
    update hyrox_private.members set performance=v_payload,shared_at=now() where team_id=v_team_id and user_id=v_uid;
  elsif v_action='unshare' then
    update hyrox_private.members set performance=null,shared_at=null where team_id=v_team_id and user_id=v_uid;
  elsif v_action in ('leave','removeMember') then
    v_target:=case when v_action='leave' then v_uid else hyrox_private.clean_uuid(p_input->'userId') end;
    if v_action='removeMember' and v_target=v_uid then raise sqlstate 'PT400' using message = 'Use Sair da equipe para remover sua participação.'; end if;
    if not exists(select 1 from hyrox_private.members where team_id=v_team_id and user_id=v_target) then raise sqlstate 'PT404' using message = 'Participante não encontrado nesta equipe.'; end if;
    if v_action='removeMember' then
      -- The removed person may know another outstanding code. Revoke all old
      -- invitations so removal cannot be undone with a previously copied code.
      update hyrox_private.invites set revoked_at=now() where team_id=v_team_id and consumed_at is null and revoked_at is null;
    end if;
    delete from hyrox_private.plans where team_id=v_team_id and author_id=v_target;
    delete from hyrox_private.members where team_id=v_team_id and user_id=v_target;
    if not exists(select 1 from hyrox_private.members where team_id=v_team_id) then
      delete from hyrox_private.teams where id=v_team_id;
    elsif v_target=v_team.owner_id then
      update hyrox_private.teams set owner_id=(select user_id from hyrox_private.members where team_id=v_team_id order by joined_at,user_id limit 1),updated_at=now() where id=v_team_id;
      update hyrox_private.invites set revoked_at=now() where team_id=v_team_id and consumed_at is null and revoked_at is null;
    end if;
    if v_action='leave' then return jsonb_build_object('teamId',v_team_id,'left',true); end if;
  elsif v_action='plan' then
    v_data_version:=hyrox_private.clean_version(p_input->'dataVersion');
    if v_data_version<>v_team.data_version then raise sqlstate 'PT409' using message = 'Os dados da equipe mudaram. Atualize e revise a estratégia antes de salvar.'; end if;
    v_name:=hyrox_private.clean_text(p_input->'title',80,'Título da estratégia',true);
    select array_agg(user_id order by user_id) into v_members from hyrox_private.members where team_id=v_team_id;
    v_strategy:=hyrox_private.clean_strategy(p_input->'strategy',v_team.format,v_members);
    if p_input->'id' is not null and p_input->'id'<>'null'::jsonb then
      v_plan_id:=hyrox_private.clean_uuid(p_input->'id'); v_version:=hyrox_private.clean_version(p_input->'version');
      select * into v_plan from hyrox_private.plans where id=v_plan_id and team_id=v_team_id for update;
      if not found then raise sqlstate 'PT404' using message = 'Estratégia não encontrada nesta equipe.'; end if;
      if v_plan.author_id<>v_uid then raise sqlstate 'PT403' using message = 'Você pode editar somente as estratégias que criou.'; end if;
      if v_plan.version<>v_version then raise sqlstate 'PT409' using message = 'A estratégia mudou em outro dispositivo. Atualize antes de salvar.'; end if;
      update hyrox_private.plans set title=v_name,strategy=v_strategy,version=version+1,data_version=v_data_version,updated_at=now() where id=v_plan_id;
    else
      if p_input->'version' is not null and p_input->'version'<>'null'::jsonb then raise sqlstate 'PT400' using message = 'Estratégia inválida.'; end if;
      if (select count(*) from hyrox_private.plans where team_id=v_team_id and author_id=v_uid)>=10 then raise sqlstate 'PT429' using message = 'Você já salvou dez estratégias nesta equipe. Remova uma antes de criar outra.'; end if;
      insert into hyrox_private.plans(team_id,author_id,title,strategy,data_version) values(v_team_id,v_uid,v_name,v_strategy,v_data_version);
    end if;
    update hyrox_private.teams set updated_at=now() where id=v_team_id;
  elsif v_action='deletePlan' then
    v_plan_id:=hyrox_private.clean_uuid(p_input->'id'); v_version:=hyrox_private.clean_version(p_input->'version');
    select * into v_plan from hyrox_private.plans where id=v_plan_id and team_id=v_team_id for update;
    if not found then raise sqlstate 'PT404' using message = 'Estratégia não encontrada nesta equipe.'; end if;
    if v_plan.author_id<>v_uid then raise sqlstate 'PT403' using message = 'Você pode remover somente as estratégias que criou.'; end if;
    if v_plan.version<>v_version then raise sqlstate 'PT409' using message = 'A estratégia mudou. Atualize antes de remover.'; end if;
    delete from hyrox_private.plans where id=v_plan_id;
    update hyrox_private.teams set updated_at=now() where id=v_team_id;
  end if;
  return hyrox_private.team_document(v_team_id,v_uid);
end;
$$;

-- Authenticated clients can only execute the dispatcher. Its private helpers
-- and tables are unavailable even if a client bypasses the Edge Function.
revoke all on all functions in schema hyrox_private from public, anon, authenticated;
grant execute on function hyrox_private.team_action(jsonb) to authenticated;

create function public.hyrox_team_action(p_input jsonb)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select hyrox_private.team_action(p_input);
$$;
revoke all on function public.hyrox_team_action(jsonb) from public, anon;
grant execute on function public.hyrox_team_action(jsonb) to authenticated;

comment on function public.hyrox_team_action(jsonb) is 'Authenticated HYROX team operations; identity is auth.uid(), explicit snapshots only.';
comment on table hyrox_private.members is 'Only performance snapshots explicitly shared by their authenticated owner; never an athlete_data payload.';
comment on column hyrox_private.invites.token_hash is 'SHA-256 of a random 128-bit single-use invite, valid for seven days. Plaintext is never persisted.';

-- BEGIN HYROX ROSTER V2 UPGRADE
-- Apply only this section to a project already at migration 20261204215910.
-- The complete file remains executable for an empty local test database.
-- Existing public tables and their policies are not altered.

alter table hyrox_private.members
  add column sync_mode text not null default 'pending' check (sync_mode in ('manual','self','coach','pending','off')),
  add column sync_status text not null default 'pending' check (sync_status in ('shared','pending','paused','unavailable')),
  add column sync_manager_id uuid references auth.users(id) on delete set null,
  add column sync_source_version integer,
  add column sync_source_kind text check (sync_source_kind in ('history','registered')),
  add column sync_record_id text;
create index hyrox_members_sync_manager on hyrox_private.members(sync_manager_id) where sync_manager_id is not null;

create table hyrox_private.profile_sync_preferences (
  team_id uuid not null references hyrox_private.teams(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  disabled boolean not null default false,
  primary key(team_id,user_id)
);
create index hyrox_profile_sync_user on hyrox_private.profile_sync_preferences(user_id);
alter table hyrox_private.profile_sync_preferences enable row level security;
revoke all on hyrox_private.profile_sync_preferences from public,anon,authenticated;

create or replace function hyrox_private.touch_member_team()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  -- Private-profile version changes are not changes to the shared sports data.
  if tg_op='UPDATE' then
    if new.team_id is not distinct from old.team_id and new.user_id is not distinct from old.user_id
       and new.display_name is not distinct from old.display_name and new.performance is not distinct from old.performance then return null; end if;
  end if;
  update hyrox_private.teams set data_version=data_version+1,updated_at=now() where id=coalesce(new.team_id,old.team_id);
  return null;
end;
$$;

-- Metadata backfill after installing the material-change trigger: existing
-- shared summaries and plan dataVersion values remain unchanged on upgrade.
update hyrox_private.members set sync_mode='manual',sync_status='shared' where performance is not null;

create function hyrox_private.profile_text(p_value jsonb,p_max integer)
returns text language sql immutable security invoker set search_path='' as $$
  select case when jsonb_typeof(p_value)='string' then left(btrim(regexp_replace(p_value#>>'{}','[[:cntrl:]]','','g')),p_max) else '' end;
$$;

create function hyrox_private.profile_number(p_value jsonb,p_min numeric,p_max numeric)
returns numeric language plpgsql immutable security invoker set search_path='' as $$
declare v numeric;
begin
  if jsonb_typeof(p_value) is distinct from 'number' then return null; end if;
  v:=(p_value#>>'{}')::numeric;
  if v<p_min or v>p_max then return null; end if;
  return round(v,3);
end;
$$;

create function hyrox_private.profile_total(p_value jsonb)
returns numeric language plpgsql immutable security invoker set search_path='' as $$
declare s text; parts text[]; v numeric;
begin
  if jsonb_typeof(p_value)='number' then return hyrox_private.profile_number(p_value,0.001,86400); end if;
  s:=hyrox_private.profile_text(p_value,20);
  if s !~ '^[0-9]{1,4}:[0-5][0-9](:[0-5][0-9])?$' then return null; end if;
  parts:=string_to_array(s,':');
  v:=case when cardinality(parts)=3 then parts[1]::numeric*3600+parts[2]::numeric*60+parts[3]::numeric else parts[1]::numeric*60+parts[2]::numeric end;
  if v<=0 or v>86400 then return null; end if;
  return v;
end;
$$;

create function hyrox_private.profile_snapshot(p_payload jsonb)
returns jsonb language plpgsql immutable security invoker set search_path='' as $$
declare
  keys constant text[]:=array['ski','sled_push','sled_pull','burpee','row','farmers','lunge','wallball'];
  history jsonb; item jsonb; splits jsonb; stations jsonb; key text; value numeric; runs numeric; pace numeric;
  filled integer; complete_runs boolean; official numeric; penalty numeric; day text; result jsonb; registered boolean;
begin
  history:=case when jsonb_typeof(p_payload#>'{hyrox,_history}')='array' then p_payload#>'{hyrox,_history}' else '[]'::jsonb end;
  -- Only explicit individual results that were not excluded from estimates.
  -- Names, contact information, notes, recovery and health are never projected.
  for item,registered in
    select candidate,is_registered from (
      select candidate,false as is_registered,0 as priority from (
        select entry.value as candidate from jsonb_array_elements(history) entry
        where jsonb_typeof(entry.value)='object' and entry.value->>'category' in ('Individual Open','Individual Pro')
          and entry.value->'excludeFromEstimate' is distinct from 'true'::jsonb
        order by entry.value->>'date' desc nulls last,entry.value->>'id' desc nulls last limit 500
      ) recent
      union all select coalesce(p_payload->'hyrox','{}'::jsonb),true,1
    ) sources order by priority,candidate->>'date' desc nulls last,candidate->>'id' desc nulls last
  loop
    splits:=case when registered then item else item->'splits' end;
    if jsonb_typeof(splits) is distinct from 'object' then continue; end if;
    day:=case when registered then '' else hyrox_private.profile_text(item->'date',10) end;
    if not registered then
      if day !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then continue; end if;
      begin
        if to_char(day::date,'YYYY-MM-DD')<>day then continue; end if;
      exception when invalid_datetime_format or datetime_field_overflow then continue; end;
    end if;
    stations:='{}'::jsonb; filled:=0; runs:=0; complete_runs:=true;
    foreach key in array keys loop
      value:=hyrox_private.profile_number(splits#>array[key,'tempo'],0.001,21600);
      if value is not null then filled:=filled+1; end if;
      stations:=stations||jsonb_build_object(key,value);
    end loop;
    for i in 1..8 loop
      value:=hyrox_private.profile_number(splits#>array['run_'||i::text,'tempo'],60,1800);
      if value is null then complete_runs:=false; else runs:=runs+value;filled:=filled+1; end if;
    end loop;
    if filled=0 then continue; end if;
    pace:=case when complete_runs then round(runs/8,3) else null end;
    official:=case when registered then null else coalesce(hyrox_private.profile_total(item->'officialTotalSeconds'),hyrox_private.profile_total(item->'total')) end;
    penalty:=case when registered then null else hyrox_private.profile_number(item->'penaltySeconds',0,86400) end;
    if official is null or penalty>=official then penalty:=null; end if;
    result:=hyrox_private.clean_performance(jsonb_build_object(
      'schema',1,'basis',case when registered then 'manual' else 'individual' end,'runPaceSec',pace,'stationSeconds',stations,
      'source',jsonb_build_object('kind',case when registered then 'manual' else 'race' end,
        'event',case when registered then 'Tempos registrados no perfil' else hyrox_private.profile_text(item->'name',120) end,
        'date',day,'category',case when registered then '' else item->>'category' end,
        'sourceId',case when registered then 'profile:registered' else coalesce(nullif(hyrox_private.profile_text(item->'sourceId',200),''),hyrox_private.profile_text(item->'id',200)) end),
      'officialTotalSec',official,'penaltySec',penalty,'context',''));
    return jsonb_build_object('performance',result,'sourceKind',case when registered then 'registered' else 'history' end,
      'recordId',case when registered then null else nullif(hyrox_private.profile_text(item->'id',200),'') end);
  end loop;
  return null;
end;
$$;

create function hyrox_private.roster_candidates(p_actor uuid)
returns table(user_id uuid,display_name text,can_sync_profile boolean)
language plpgsql stable security invoker set search_path='' as $$
declare actor_role text;
begin
  select role into actor_role from public.profiles where id=p_actor;
  if actor_role='coach' then
    return query select a.id,left(coalesce(nullif(btrim(a.name),''),p.name),80),true
      from public.athlete_data a join public.profiles p on p.id=a.id join auth.users u on u.id=a.id and not u.is_anonymous
      where a.coach_id=p_actor and a.id<>p_actor;
  elsif actor_role='aluno' then
    return query select a.id,left(coalesce(nullif(btrim(a.name),''),p.name),80),false
      from public.athlete_data own_data
      join public.profiles coach on coach.id=own_data.coach_id and coach.role='coach'
      join public.athlete_data a on a.coach_id=own_data.coach_id and a.id<>p_actor
      join public.profiles p on p.id=a.id join auth.users u on u.id=a.id and not u.is_anonymous
      where own_data.id=p_actor and exists(
        select 1 from public.coach_groups g where g.coach_id=own_data.coach_id and p_actor=any(g.members) and a.id=any(g.members)
      );
  end if;
end;
$$;

create function hyrox_private.refresh_profiles(p_team_id uuid)
returns void language plpgsql volatile security invoker set search_path='' as $$
declare m hyrox_private.members%rowtype; source_payload jsonb; source_version integer; snapshot jsonb; perf jsonb; next_status text;
begin
  -- Caller already holds the team row lock. Only previously authorized sync
  -- modes can read a profile; a peer's mere membership grants no such access.
  for m in select * from hyrox_private.members where team_id=p_team_id and sync_mode in ('self','coach') order by user_id loop
    if exists(select 1 from hyrox_private.profile_sync_preferences where team_id=p_team_id and user_id=m.user_id and disabled) then
      update hyrox_private.members set performance=null,shared_at=null,sync_mode='off',sync_status='paused',sync_manager_id=null,sync_source_version=null,sync_source_kind=null,sync_record_id=null where team_id=p_team_id and user_id=m.user_id;
      continue;
    end if;
    select jsonb_build_object('hyrox',a.payload->'hyrox'),a.version into source_payload,source_version
      from public.athlete_data a where a.id=m.user_id and (m.sync_mode='self' or exists(
        select 1 from public.profiles p join hyrox_private.teams t on t.id=p_team_id and t.owner_id=p.id
        join hyrox_private.members manager on manager.team_id=t.id and manager.user_id=p.id
        where p.id=m.sync_manager_id and p.role='coach' and a.coach_id=p.id
      ));
    if not found then
      update hyrox_private.members set performance=null,shared_at=null,sync_status='unavailable',sync_source_version=null,sync_source_kind=null,sync_record_id=null where team_id=p_team_id and user_id=m.user_id;
      continue;
    end if;
    snapshot:=hyrox_private.profile_snapshot(source_payload);
    perf:=snapshot->'performance'; next_status:=case when perf is null then 'pending' else 'shared' end;
    update hyrox_private.members set performance=perf,
      shared_at=case when perf is null then null when performance is distinct from perf or shared_at is null then now() else shared_at end,
      sync_status=next_status,sync_source_version=source_version,sync_source_kind=snapshot->>'sourceKind',sync_record_id=snapshot->>'recordId'
      where team_id=p_team_id and user_id=m.user_id and (
        performance is distinct from perf or sync_status is distinct from next_status or sync_source_version is distinct from source_version
        or sync_source_kind is distinct from snapshot->>'sourceKind' or sync_record_id is distinct from snapshot->>'recordId'
      );
  end loop;
end;
$$;

create or replace function hyrox_private.team_document(p_team_id uuid,p_user_id uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare v_team hyrox_private.teams%rowtype; v_members jsonb; v_plans jsonb;
begin
  if auth.uid() is null or p_user_id is distinct from auth.uid() or not exists(select 1 from hyrox_private.members where team_id=p_team_id and user_id=p_user_id) then
    raise sqlstate 'PT403' using message='Você não participa desta equipe.';
  end if;
  select * into v_team from hyrox_private.teams where id=p_team_id;
  if not found then raise sqlstate 'PT403' using message='Você não participa desta equipe.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name,'performance',m.performance,'sharedAt',m.shared_at,'joinedAt',m.joined_at,
    'sync',jsonb_build_object('mode',m.sync_mode,'status',m.sync_status,'managedBy',m.sync_manager_id,'managedByName',p.name,'sourceVersion',m.sync_source_version,'sourceKind',m.sync_source_kind,'recordId',m.sync_record_id)) order by m.joined_at,m.user_id),'[]'::jsonb)
    into v_members from hyrox_private.members m left join public.profiles p on p.id=m.sync_manager_id where m.team_id=p_team_id;
  select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'authorId',p.author_id,'title',p.title,'strategy',p.strategy,'version',p.version,'dataVersion',p.data_version,'stale',p.data_version<>v_team.data_version,'createdAt',p.created_at,'updatedAt',p.updated_at) order by p.updated_at desc,p.id),'[]'::jsonb)
    into v_plans from hyrox_private.plans p where p.team_id=p_team_id;
  return jsonb_build_object('userId',p_user_id,'team',jsonb_build_object('id',v_team.id,'name',v_team.name,'format',v_team.format,'capacity',case when v_team.format='relay' then 4 else 2 end,'ownerId',v_team.owner_id,'dataVersion',v_team.data_version,'createdAt',v_team.created_at,'updatedAt',v_team.updated_at,'members',v_members,'plans',v_plans));
end;
$$;

-- Keep the reviewed v1 rules as an uncallable implementation detail. The new
-- dispatcher wraps legacy operations so opt-out cannot be bypassed through v1.
alter function hyrox_private.team_action(jsonb) rename to team_action_v1;
revoke all on function hyrox_private.team_action_v1(jsonb) from public,anon,authenticated;

create function hyrox_private.team_action(p_input jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); action text; v_team_id uuid; target uuid; locked_user uuid; selected record;
  team hyrox_private.teams%rowtype; result jsonb; candidates jsonb; scope text; disabled boolean; enabled boolean;
begin
  if actor is null or coalesce((auth.jwt()->>'is_anonymous')='true',false) or not exists(select 1 from auth.users where id=actor and not is_anonymous) then
    raise sqlstate 'PT401' using message='Use uma conta cadastrada para acessar as equipes.';
  end if;
  if p_input is not null and octet_length(p_input::text)>64000 then raise sqlstate 'PT413' using message='A solicitação excedeu o limite de tamanho.'; end if;
  action:=hyrox_private.clean_text(p_input->'action',20,'Ação',true);
  if action in ('roster','addMember','syncProfile','detail') then
    perform hyrox_private.check_object(p_input,case action when 'addMember' then array['action','teamId','userId'] when 'syncProfile' then array['action','teamId','enabled','consent'] else array['action','teamId'] end,'Solicitação');
    v_team_id:=hyrox_private.clean_uuid(p_input->'teamId');
    if action='addMember' then
      target:=hyrox_private.clean_uuid(p_input->'userId');
      -- All user locks precede the team lock, in UUID order. This also protects
      -- the target's 12-team cap when multiple coaches add the same athlete.
      for locked_user in select distinct x from unnest(array[actor,target]) x order by x loop
        perform pg_advisory_xact_lock(hashtextextended('hyrox-user:'||locked_user::text,0));
      end loop;
    elsif action<>'roster' then perform pg_advisory_xact_lock(hashtextextended('hyrox-user:'||actor::text,0)); end if;
    if action='roster' then select * into team from hyrox_private.teams t where t.id=v_team_id;
    else select * into team from hyrox_private.teams t where t.id=v_team_id for update; end if;
    if not found or not exists(select 1 from hyrox_private.members m where m.team_id=v_team_id and m.user_id=actor) then raise sqlstate 'PT403' using message='Você não participa desta equipe.'; end if;
    if action in ('roster','addMember') and team.owner_id<>actor then raise sqlstate 'PT403' using message='Somente quem administra a equipe pode adicionar participantes do app.'; end if;
    if action='roster' then
      scope:=case when exists(select 1 from public.profiles where id=actor and role='coach') then 'coach_roster'
        when exists(select 1 from public.athlete_data a join public.profiles p on p.id=a.coach_id and p.role='coach' join public.coach_groups g on g.coach_id=a.coach_id and actor=any(g.members) where a.id=actor) then 'coach_group' else 'none' end;
      select coalesce(jsonb_agg(jsonb_build_object('userId',r.user_id,'displayName',r.display_name,
        'alreadyMember',exists(select 1 from hyrox_private.members m where m.team_id=v_team_id and m.user_id=r.user_id),
        'canSyncProfile',r.can_sync_profile and not exists(select 1 from hyrox_private.profile_sync_preferences pref where pref.team_id=v_team_id and pref.user_id=r.user_id and pref.disabled)) order by r.display_name,r.user_id),'[]'::jsonb)
        into candidates from hyrox_private.roster_candidates(actor) r;
      return jsonb_build_object('userId',actor,'teamId',v_team_id,'scope',scope,'candidates',candidates);
    elsif action='addMember' then
      select * into selected from hyrox_private.roster_candidates(actor) where user_id=target;
      if not found then raise sqlstate 'PT403' using message='Este atleta não pertence a um vínculo atual que permita adicioná-lo. Use convite para participantes externos.'; end if;
      if not exists(select 1 from hyrox_private.members m where m.team_id=v_team_id and m.user_id=target) then
        if (select count(*) from hyrox_private.members m where m.team_id=v_team_id)>=(case when team.format='relay' then 4 else 2 end) then raise sqlstate 'PT409' using message='A equipe já está completa.'; end if;
        if (select count(*) from hyrox_private.members m where m.user_id=target)>=12 then raise sqlstate 'PT429' using message='Este atleta já participa do limite de equipes.'; end if;
        disabled:=exists(select 1 from hyrox_private.profile_sync_preferences pref where pref.team_id=v_team_id and pref.user_id=target and pref.disabled);
        insert into hyrox_private.members(team_id,user_id,display_name,sync_mode,sync_status,sync_manager_id)
          values(v_team_id,target,selected.display_name,case when disabled then 'off' when selected.can_sync_profile then 'coach' else 'pending' end,
            case when disabled then 'paused' else 'pending' end,case when not disabled and selected.can_sync_profile then actor else null end);
      end if;
    elsif action='syncProfile' then
      if jsonb_typeof(p_input->'enabled') is distinct from 'boolean' then raise sqlstate 'PT400' using message='Informe se deseja sincronizar seu resumo.'; end if;
      enabled:=(p_input->>'enabled')::boolean;
      if enabled and p_input->'consent' is distinct from 'true'::jsonb then raise sqlstate 'PT400' using message='Confirme a sincronização dos seus tempos esportivos com a equipe.'; end if;
      if not enabled and p_input?'consent' and jsonb_typeof(p_input->'consent') not in ('boolean','null') then raise sqlstate 'PT400' using message='Consentimento inválido.'; end if;
      insert into hyrox_private.profile_sync_preferences(team_id,user_id,disabled) values(v_team_id,actor,not enabled)
        on conflict on constraint profile_sync_preferences_pkey do update set disabled=excluded.disabled;
      update hyrox_private.members m set sync_mode=case when enabled then 'self' else 'off' end,sync_status=case when enabled then 'pending' else 'paused' end,
        sync_manager_id=null,sync_source_version=null,sync_source_kind=null,sync_record_id=null,
        performance=case when enabled then performance else null end,shared_at=case when enabled then shared_at else null end
        where m.team_id=v_team_id and m.user_id=actor;
    end if;
    perform hyrox_private.refresh_profiles(v_team_id);
    return hyrox_private.team_document(v_team_id,actor);
  end if;

  -- Other actions retain the v1 authorization, slots, locks, invite revocation,
  -- plan ownership and CAS checks. Membership is rechecked by v1 first.
  if action='plan' then
    -- Bring authorized sports snapshots current before v1 checks dataVersion.
    -- A stale save is rejected; refresh and review are still required by the UI.
    v_team_id:=hyrox_private.clean_uuid(p_input->'teamId');
    perform pg_advisory_xact_lock(hashtextextended('hyrox-user:'||actor::text,0));
    select * into team from hyrox_private.teams t where t.id=v_team_id for update;
    if not found or not exists(select 1 from hyrox_private.members m where m.team_id=v_team_id and m.user_id=actor) then
      raise sqlstate 'PT403' using message='Você não participa desta equipe.';
    end if;
    perform hyrox_private.refresh_profiles(v_team_id);
  end if;
  result:=hyrox_private.team_action_v1(p_input);
  if action in ('share','unshare') then
    v_team_id:=hyrox_private.clean_uuid(p_input->'teamId');
    insert into hyrox_private.profile_sync_preferences(team_id,user_id,disabled) values(v_team_id,actor,true)
      on conflict on constraint profile_sync_preferences_pkey do update set disabled=true;
    update hyrox_private.members m set sync_mode=case when action='share' then 'manual' else 'off' end,
      sync_status=case when action='share' then 'shared' else 'paused' end,sync_manager_id=null,sync_source_version=null,sync_source_kind=null,sync_record_id=null
      where m.team_id=v_team_id and m.user_id=actor;
  elsif action='leave' then
    v_team_id:=hyrox_private.clean_uuid(p_input->'teamId');
    if exists(select 1 from hyrox_private.teams t where t.id=v_team_id) then
      insert into hyrox_private.profile_sync_preferences(team_id,user_id,disabled) values(v_team_id,actor,true)
        on conflict on constraint profile_sync_preferences_pkey do update set disabled=true;
    end if;
  elsif action='join' and result?'team' then
    v_team_id:=(result#>>'{team,id}')::uuid;
    update hyrox_private.members m set sync_mode='off',sync_status='paused' where m.team_id=v_team_id and m.user_id=actor and m.sync_mode='pending'
      and exists(select 1 from hyrox_private.profile_sync_preferences pref where pref.team_id=v_team_id and pref.user_id=actor and pref.disabled);
  end if;
  if result?'team' then
    v_team_id:=(result#>>'{team,id}')::uuid;
    perform hyrox_private.refresh_profiles(v_team_id);
    return hyrox_private.team_document(v_team_id,actor);
  end if;
  return result;
end;
$$;

revoke all on all functions in schema hyrox_private from public,anon,authenticated;
grant execute on function hyrox_private.team_action(jsonb) to authenticated;
create or replace function public.hyrox_team_action(p_input jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$ select hyrox_private.team_action(p_input); $$;
revoke all on function public.hyrox_team_action(jsonb) from public,anon;
grant execute on function public.hyrox_team_action(jsonb) to authenticated;
comment on table hyrox_private.profile_sync_preferences is 'Per-team member-controlled opt-out; persists when a member leaves and is re-added. Never grants access to full profiles.';
-- END HYROX ROSTER V2 UPGRADE


-- BEGIN HYROX ROSTER V3 UPGRADE
-- Apply this complete section as one migration on an existing v2 project.
-- The current coach assignment, rather than optional training groups, defines
-- the peer roster. Protect that assignment before expanding any read scope.
-- No existing policy, table grant, or protect_training trigger is replaced.

create function hyrox_private.guard_coach_assignment()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if new.coach_id is distinct from old.coach_id
    and not exists(
      select 1 from pg_catalog.pg_roles r where r.rolname=current_user and (r.rolsuper or r.rolbypassrls)
    )
    and not exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='coach') then
    raise sqlstate '42501' using message='Somente o treinador pode alterar seu vínculo no app.';
  end if;
  return new;
end;
$$;
revoke all on function hyrox_private.guard_coach_assignment() from public,anon,authenticated;
create trigger hyrox_protect_coach_assignment before update of coach_id on public.athlete_data
  for each row execute function hyrox_private.guard_coach_assignment();
comment on function hyrox_private.guard_coach_assignment() is 'Protects the current coach relationship from student self-assignment. Invoker rights; existing training-save validation remains unchanged. Administrative BYPASSRLS/superuser writers and authorized coaches retain their existing access.';

create or replace function hyrox_private.roster_candidates(p_actor uuid)
returns table(user_id uuid,display_name text,can_sync_profile boolean)
language plpgsql stable security invoker set search_path='' as $$
declare actor_role text;
begin
  select role into actor_role from public.profiles where id=p_actor;
  if actor_role='coach' then
    return query select a.id,left(coalesce(nullif(btrim(a.name),''),p.name),80),true
      from public.athlete_data a join public.profiles p on p.id=a.id join auth.users u on u.id=a.id and not u.is_anonymous
      where a.coach_id=p_actor and a.id<>p_actor;
  elsif actor_role='aluno' then
    return query select a.id,left(coalesce(nullif(btrim(a.name),''),p.name),80),false
      from public.athlete_data own_data
      join public.profiles coach on coach.id=own_data.coach_id and coach.role='coach'
      join public.athlete_data a on a.coach_id=own_data.coach_id and a.id<>p_actor
      join public.profiles p on p.id=a.id join auth.users u on u.id=a.id and not u.is_anonymous
      where own_data.id=p_actor;
  end if;
end;
$$;
comment on function hyrox_private.roster_candidates(uuid) is 'Names and account IDs only within the current protected coach relationship. Peers never gain automatic access to performance summaries or complete athlete profiles.';

-- Only the roster scope label changes in the dispatcher. All addMember
-- authorization, membership revalidation, locks, limits, opt-out and CAS
-- behavior remain the reviewed v2 implementation.
create or replace function hyrox_private.team_action(p_input jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); action text; v_team_id uuid; target uuid; locked_user uuid; selected record;
  team hyrox_private.teams%rowtype; result jsonb; candidates jsonb; scope text; disabled boolean; enabled boolean;
begin
  if actor is null or coalesce((auth.jwt()->>'is_anonymous')='true',false) or not exists(select 1 from auth.users where id=actor and not is_anonymous) then
    raise sqlstate 'PT401' using message='Use uma conta cadastrada para acessar as equipes.';
  end if;
  if p_input is not null and octet_length(p_input::text)>64000 then raise sqlstate 'PT413' using message='A solicitação excedeu o limite de tamanho.'; end if;
  action:=hyrox_private.clean_text(p_input->'action',20,'Ação',true);
  if action in ('roster','addMember','syncProfile','detail') then
    perform hyrox_private.check_object(p_input,case action when 'addMember' then array['action','teamId','userId'] when 'syncProfile' then array['action','teamId','enabled','consent'] else array['action','teamId'] end,'Solicitação');
    v_team_id:=hyrox_private.clean_uuid(p_input->'teamId');
    if action='addMember' then
      target:=hyrox_private.clean_uuid(p_input->'userId');
      -- All user locks precede the team lock, in UUID order. This also protects
      -- the target's 12-team cap when multiple coaches add the same athlete.
      for locked_user in select distinct x from unnest(array[actor,target]) x order by x loop
        perform pg_advisory_xact_lock(hashtextextended('hyrox-user:'||locked_user::text,0));
      end loop;
    elsif action<>'roster' then perform pg_advisory_xact_lock(hashtextextended('hyrox-user:'||actor::text,0)); end if;
    if action='roster' then select * into team from hyrox_private.teams t where t.id=v_team_id;
    else select * into team from hyrox_private.teams t where t.id=v_team_id for update; end if;
    if not found or not exists(select 1 from hyrox_private.members m where m.team_id=v_team_id and m.user_id=actor) then raise sqlstate 'PT403' using message='Você não participa desta equipe.'; end if;
    if action in ('roster','addMember') and team.owner_id<>actor then raise sqlstate 'PT403' using message='Somente quem administra a equipe pode adicionar participantes do app.'; end if;
    if action='roster' then
      scope:=case when exists(select 1 from public.profiles where id=actor and role='coach') then 'coach_roster'
        when exists(select 1 from public.athlete_data a join public.profiles p on p.id=a.coach_id and p.role='coach' where a.id=actor) then 'coach_roster_peers' else 'none' end;
      select coalesce(jsonb_agg(jsonb_build_object('userId',r.user_id,'displayName',r.display_name,
        'alreadyMember',exists(select 1 from hyrox_private.members m where m.team_id=v_team_id and m.user_id=r.user_id),
        'canSyncProfile',r.can_sync_profile and not exists(select 1 from hyrox_private.profile_sync_preferences pref where pref.team_id=v_team_id and pref.user_id=r.user_id and pref.disabled)) order by r.display_name,r.user_id),'[]'::jsonb)
        into candidates from hyrox_private.roster_candidates(actor) r;
      return jsonb_build_object('userId',actor,'teamId',v_team_id,'scope',scope,'candidates',candidates);
    elsif action='addMember' then
      select * into selected from hyrox_private.roster_candidates(actor) where user_id=target;
      if not found then raise sqlstate 'PT403' using message='Este atleta não pertence a um vínculo atual que permita adicioná-lo. Use convite para participantes externos.'; end if;
      if not exists(select 1 from hyrox_private.members m where m.team_id=v_team_id and m.user_id=target) then
        if (select count(*) from hyrox_private.members m where m.team_id=v_team_id)>=(case when team.format='relay' then 4 else 2 end) then raise sqlstate 'PT409' using message='A equipe já está completa.'; end if;
        if (select count(*) from hyrox_private.members m where m.user_id=target)>=12 then raise sqlstate 'PT429' using message='Este atleta já participa do limite de equipes.'; end if;
        disabled:=exists(select 1 from hyrox_private.profile_sync_preferences pref where pref.team_id=v_team_id and pref.user_id=target and pref.disabled);
        insert into hyrox_private.members(team_id,user_id,display_name,sync_mode,sync_status,sync_manager_id)
          values(v_team_id,target,selected.display_name,case when disabled then 'off' when selected.can_sync_profile then 'coach' else 'pending' end,
            case when disabled then 'paused' else 'pending' end,case when not disabled and selected.can_sync_profile then actor else null end);
      end if;
    elsif action='syncProfile' then
      if jsonb_typeof(p_input->'enabled') is distinct from 'boolean' then raise sqlstate 'PT400' using message='Informe se deseja sincronizar seu resumo.'; end if;
      enabled:=(p_input->>'enabled')::boolean;
      if enabled and p_input->'consent' is distinct from 'true'::jsonb then raise sqlstate 'PT400' using message='Confirme a sincronização dos seus tempos esportivos com a equipe.'; end if;
      if not enabled and p_input?'consent' and jsonb_typeof(p_input->'consent') not in ('boolean','null') then raise sqlstate 'PT400' using message='Consentimento inválido.'; end if;
      insert into hyrox_private.profile_sync_preferences(team_id,user_id,disabled) values(v_team_id,actor,not enabled)
        on conflict on constraint profile_sync_preferences_pkey do update set disabled=excluded.disabled;
      update hyrox_private.members m set sync_mode=case when enabled then 'self' else 'off' end,sync_status=case when enabled then 'pending' else 'paused' end,
        sync_manager_id=null,sync_source_version=null,sync_source_kind=null,sync_record_id=null,
        performance=case when enabled then performance else null end,shared_at=case when enabled then shared_at else null end
        where m.team_id=v_team_id and m.user_id=actor;
    end if;
    perform hyrox_private.refresh_profiles(v_team_id);
    return hyrox_private.team_document(v_team_id,actor);
  end if;

  -- Other actions retain the v1 authorization, slots, locks, invite revocation,
  -- plan ownership and CAS checks. Membership is rechecked by v1 first.
  if action='plan' then
    -- Bring authorized sports snapshots current before v1 checks dataVersion.
    -- A stale save is rejected; refresh and review are still required by the UI.
    v_team_id:=hyrox_private.clean_uuid(p_input->'teamId');
    perform pg_advisory_xact_lock(hashtextextended('hyrox-user:'||actor::text,0));
    select * into team from hyrox_private.teams t where t.id=v_team_id for update;
    if not found or not exists(select 1 from hyrox_private.members m where m.team_id=v_team_id and m.user_id=actor) then
      raise sqlstate 'PT403' using message='Você não participa desta equipe.';
    end if;
    perform hyrox_private.refresh_profiles(v_team_id);
  end if;
  result:=hyrox_private.team_action_v1(p_input);
  if action in ('share','unshare') then
    v_team_id:=hyrox_private.clean_uuid(p_input->'teamId');
    insert into hyrox_private.profile_sync_preferences(team_id,user_id,disabled) values(v_team_id,actor,true)
      on conflict on constraint profile_sync_preferences_pkey do update set disabled=true;
    update hyrox_private.members m set sync_mode=case when action='share' then 'manual' else 'off' end,
      sync_status=case when action='share' then 'shared' else 'paused' end,sync_manager_id=null,sync_source_version=null,sync_source_kind=null,sync_record_id=null
      where m.team_id=v_team_id and m.user_id=actor;
  elsif action='leave' then
    v_team_id:=hyrox_private.clean_uuid(p_input->'teamId');
    if exists(select 1 from hyrox_private.teams t where t.id=v_team_id) then
      insert into hyrox_private.profile_sync_preferences(team_id,user_id,disabled) values(v_team_id,actor,true)
        on conflict on constraint profile_sync_preferences_pkey do update set disabled=true;
    end if;
  elsif action='join' and result?'team' then
    v_team_id:=(result#>>'{team,id}')::uuid;
    update hyrox_private.members m set sync_mode='off',sync_status='paused' where m.team_id=v_team_id and m.user_id=actor and m.sync_mode='pending'
      and exists(select 1 from hyrox_private.profile_sync_preferences pref where pref.team_id=v_team_id and pref.user_id=actor and pref.disabled);
  end if;
  if result?'team' then
    v_team_id:=(result#>>'{team,id}')::uuid;
    perform hyrox_private.refresh_profiles(v_team_id);
    return hyrox_private.team_document(v_team_id,actor);
  end if;
  return result;
end;
$$;

revoke all on all functions in schema hyrox_private from public,anon,authenticated;
grant execute on function hyrox_private.team_action(jsonb) to authenticated;
-- The public invoker wrapper and its authenticated-only EXECUTE grant are
-- unchanged; CREATE OR REPLACE above keeps its existing dependency intact.
-- END HYROX ROSTER V3 UPGRADE
