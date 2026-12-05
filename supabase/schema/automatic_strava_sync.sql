-- Automatic transport for the owner's temporary Strava view.
-- No table in this migration feeds athlete_data, HYROX, coaching or AI.
begin;

create table if not exists public.integration_sync_config (
  id integer primary key check (id = 1),
  enabled boolean not null default false,
  callback_secret text not null,
  verify_token text not null,
  worker_secret text not null,
  endpoint text,
  subscription_id bigint,
  registration_state text not null default 'pending',
  next_registration_at timestamptz,
  next_activity_at timestamptz,
  last_tick_at timestamptz,
  last_tick_summary jsonb
);
insert into public.integration_sync_config(id,callback_secret,verify_token,worker_secret)
values (1,
  replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-',''),
  replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-',''),
  replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-',''))
on conflict (id) do nothing;

create table if not exists public.integration_sync_connections (
  user_id uuid primary key references public.integration_strava_tokens(user_id) on delete cascade,
  athlete_id text not null unique check (athlete_id ~ '^[0-9]{1,20}$'),
  generation uuid not null default gen_random_uuid(),
  connected boolean not null default true,
  authorized_at timestamptz not null default now(),
  last_success_at timestamptz,
  last_error text,
  bootstrap_done boolean not null default false
);

create table if not exists public.integration_sync_token_locks (
  user_id uuid primary key references public.integration_strava_tokens(user_id) on delete cascade,
  lease_token uuid not null,
  lease_until timestamptz not null
);

create table if not exists public.integration_sync_jobs (
  id bigint generated always as identity primary key,
  event_key text not null unique check (length(event_key) between 16 and 128),
  user_id uuid not null references public.integration_sync_connections(user_id) on delete cascade,
  generation uuid not null,
  object_id text not null check (object_id ~ '^[0-9]{1,20}$'),
  object_type text not null check (object_type in ('activity','athlete')),
  aspect_type text not null check (aspect_type in ('create','update','delete')),
  event_time bigint not null,
  state text not null default 'queued' check (state in ('queued','leased','done','cancelled','failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  lease_token uuid,
  error_code text,
  received_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days')
);
create index if not exists integration_sync_jobs_due_idx
  on public.integration_sync_jobs (next_attempt_at,id) where state in ('queued','leased');
create index if not exists integration_sync_jobs_user_idx on public.integration_sync_jobs(user_id);

create table if not exists public.integration_strava_cache (
  user_id uuid not null references public.integration_sync_connections(user_id) on delete cascade,
  activity_id text not null check (activity_id ~ '^[0-9]{1,20}$'),
  activity jsonb,
  fetched_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  hidden boolean not null default false,
  last_event_time bigint not null,
  primary key (user_id, activity_id),
  check (expires_at <= fetched_at + interval '7 days'),
  check (activity is null or
    ((activity->>'source' = 'strava_api' and activity->>'displayOnly' = 'true') is true))
);
create index if not exists integration_strava_cache_expiry_idx on public.integration_strava_cache(expires_at);

alter table public.integration_sync_config enable row level security;
alter table public.integration_sync_connections enable row level security;
alter table public.integration_sync_token_locks enable row level security;
alter table public.integration_sync_jobs enable row level security;
alter table public.integration_strava_cache enable row level security;
revoke all on public.integration_sync_config,public.integration_sync_connections,
  public.integration_sync_token_locks,public.integration_sync_jobs,public.integration_strava_cache
  from public,anon,authenticated;
grant all on public.integration_sync_config,public.integration_sync_connections,
  public.integration_sync_token_locks,public.integration_sync_jobs,public.integration_strava_cache to service_role;
grant usage,select on sequence public.integration_sync_jobs_id_seq to service_role;
grant select on public.integration_strava_cache to authenticated;
drop policy if exists integration_strava_cache_owner on public.integration_strava_cache;
create policy integration_strava_cache_owner on public.integration_strava_cache
  for select to authenticated using (
    (select auth.uid()) = user_id and not hidden and expires_at > now()
  );

create or replace function public.integration_sync_connect(
  p_user_id uuid,p_athlete_id text,p_authorized_at timestamptz,p_reconnect boolean default false
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare c public.integration_sync_connections;
begin
  if p_athlete_id !~ '^[0-9]{1,20}$' then raise exception 'Invalid athlete identifier'; end if;
  select * into c from public.integration_sync_connections where user_id=p_user_id for update;
  if found and not p_reconnect then return jsonb_build_object('connected',c.connected); end if;
  if found then
    delete from public.integration_sync_jobs where user_id=p_user_id;
    delete from public.integration_strava_cache where user_id=p_user_id;
  end if;
  insert into public.integration_sync_connections(user_id,athlete_id,authorized_at)
    values(p_user_id,p_athlete_id,coalesce(p_authorized_at,now()))
  on conflict(user_id) do update set athlete_id=excluded.athlete_id,generation=gen_random_uuid(),
    connected=true,authorized_at=excluded.authorized_at,last_error=null,bootstrap_done=false;
  return jsonb_build_object('connected',true);
end $$;

create or replace function public.integration_sync_lock_token(p_user_id uuid)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare result uuid;
begin
  insert into public.integration_sync_token_locks(user_id,lease_token,lease_until)
    values(p_user_id,gen_random_uuid(),now()+interval '120 seconds')
  on conflict(user_id) do update set lease_token=excluded.lease_token,lease_until=excluded.lease_until
    where public.integration_sync_token_locks.lease_until < now()
  returning lease_token into result;
  return result;
end $$;

create or replace function public.integration_sync_unlock_token(p_user_id uuid,p_lease_token uuid)
returns void language sql security invoker set search_path = '' as $$
  delete from public.integration_sync_token_locks where user_id=p_user_id and lease_token=p_lease_token;
$$;

create or replace function public.integration_sync_enqueue(
  p_event_key text,p_owner_id text,p_subscription_id bigint,p_object_id text,
  p_object_type text,p_aspect_type text,p_event_time bigint,p_revoked boolean default false
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare c public.integration_sync_connections; created_id bigint;
begin
  if p_subscription_id is null or
     (select subscription_id from public.integration_sync_config where id=1) is null or
     p_subscription_id is distinct from (select subscription_id from public.integration_sync_config where id=1)
    then return jsonb_build_object('ignored',true); end if;
  if p_event_time < extract(epoch from now()-interval '7 days') or
     p_event_time > extract(epoch from now()+interval '5 minutes') then return jsonb_build_object('ignored',true); end if;
  select * into c from public.integration_sync_connections
    where athlete_id=p_owner_id and connected for update;
  if not found then return jsonb_build_object('ignored',true); end if;
  if p_event_time < floor(extract(epoch from c.authorized_at)) then return jsonb_build_object('ignored',true); end if;
  if p_revoked and p_object_type='athlete' and p_object_id=p_owner_id then
    delete from public.integration_strava_tokens where user_id=c.user_id;
    return jsonb_build_object('revoked',true);
  end if;
  if p_object_type<>'activity' then return jsonb_build_object('ignored',true); end if;
  if p_aspect_type='delete' then
    insert into public.integration_strava_cache(user_id,activity_id,activity,hidden,last_event_time)
      values(c.user_id,p_object_id,null,true,p_event_time)
    on conflict(user_id,activity_id) do update set activity=null,hidden=true,last_event_time=excluded.last_event_time,
      fetched_at=now(),expires_at=now()+interval '7 days'
      where excluded.last_event_time>=public.integration_strava_cache.last_event_time;
  end if;
  insert into public.integration_sync_jobs(event_key,user_id,generation,object_id,object_type,aspect_type,event_time)
    values(p_event_key,c.user_id,c.generation,p_object_id,p_object_type,p_aspect_type,p_event_time)
    on conflict(event_key) do nothing returning id into created_id;
  return jsonb_build_object('queued',created_id is not null,'duplicate',created_id is null);
end $$;

create or replace function public.integration_sync_claim(p_batch_size integer default 5)
returns setof public.integration_sync_jobs language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.integration_sync_jobs where expires_at<=now();
  return query
  with due as (
    select j.id from public.integration_sync_jobs j
      join public.integration_sync_connections c on c.user_id=j.user_id and c.generation=j.generation and c.connected
    where j.expires_at>now() and j.next_attempt_at<=now()
      and (j.state='queued' or (j.state='leased' and j.lease_until<now()))
    order by j.next_attempt_at,j.id for update of j skip locked limit least(10,greatest(1,p_batch_size))
  ) update public.integration_sync_jobs j set state='leased',attempts=j.attempts+1,
      lease_until=now()+interval '120 seconds',lease_token=gen_random_uuid()
    from due where j.id=due.id returning j.*;
end $$;

create or replace function public.integration_sync_finish(
  p_job_id bigint,p_generation uuid,p_lease_token uuid,p_activity jsonb,p_removed boolean default false
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare j public.integration_sync_jobs; c public.integration_sync_connections; target_user uuid;
begin
  select user_id into target_user from public.integration_sync_jobs where id=p_job_id;
  if target_user is null then return false; end if;
  select * into c from public.integration_sync_connections
    where user_id=target_user and generation=p_generation and connected for update;
  if not found then return false; end if;
  select * into j from public.integration_sync_jobs where id=p_job_id and generation=p_generation
    and user_id=target_user and lease_token=p_lease_token and state='leased'
    and expires_at>now() and lease_until>now() for update;
  if not found then return false; end if;
  if not p_removed and (p_activity is null or p_activity->>'id' is distinct from j.object_id
      or p_activity->>'source' is distinct from 'strava_api' or p_activity->>'displayOnly' is distinct from 'true')
    then raise exception 'Invalid activity projection'; end if;
  insert into public.integration_strava_cache(user_id,activity_id,activity,hidden,last_event_time)
    values(j.user_id,j.object_id,case when p_removed then null else p_activity end,p_removed,j.event_time)
  on conflict(user_id,activity_id) do update set activity=excluded.activity,hidden=excluded.hidden,
    last_event_time=excluded.last_event_time,fetched_at=now(),expires_at=now()+interval '7 days'
    where excluded.last_event_time>public.integration_strava_cache.last_event_time or
      (excluded.last_event_time=public.integration_strava_cache.last_event_time and
       (not public.integration_strava_cache.hidden or excluded.hidden));
  update public.integration_sync_jobs set state='done',lease_until=null,lease_token=null,error_code=null where id=j.id;
  update public.integration_sync_connections set last_success_at=now(),last_error=null where user_id=j.user_id;
  return true;
end $$;

create or replace function public.integration_sync_retry(
  p_job_id bigint,p_generation uuid,p_lease_token uuid,p_retry_at timestamptz,p_error_code text
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare changed_user uuid; target_user uuid;
begin
  select user_id into target_user from public.integration_sync_jobs where id=p_job_id;
  if target_user is null then return false; end if;
  perform 1 from public.integration_sync_connections
    where user_id=target_user and generation=p_generation and connected for update;
  if not found then return false; end if;
  update public.integration_sync_jobs set state=case when expires_at<=now() then 'failed' else 'queued' end,
    next_attempt_at=greatest(now()+interval '15 seconds',least(p_retry_at,now()+interval '1 day')),
    error_code=left(p_error_code,60),lease_until=null,lease_token=null
    where id=p_job_id and generation=p_generation and user_id=target_user
      and lease_token=p_lease_token and state='leased' and lease_until>now()
    returning user_id into changed_user;
  if changed_user is null then return false; end if;
  update public.integration_sync_connections set last_error=left(p_error_code,60) where user_id=changed_user;
  return true;
end $$;

revoke all on function public.integration_sync_connect(uuid,text,timestamptz,boolean),
  public.integration_sync_lock_token(uuid),public.integration_sync_unlock_token(uuid,uuid),
  public.integration_sync_enqueue(text,text,bigint,text,text,text,bigint,boolean),
  public.integration_sync_claim(integer),public.integration_sync_finish(bigint,uuid,uuid,jsonb,boolean),
  public.integration_sync_retry(bigint,uuid,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.integration_sync_connect(uuid,text,timestamptz,boolean),
  public.integration_sync_lock_token(uuid),public.integration_sync_unlock_token(uuid,uuid),
  public.integration_sync_enqueue(text,text,bigint,text,text,text,bigint,boolean),
  public.integration_sync_claim(integer),public.integration_sync_finish(bigint,uuid,uuid,jsonb,boolean),
  public.integration_sync_retry(bigint,uuid,uuid,timestamptz,text) to service_role;

commit;
