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
