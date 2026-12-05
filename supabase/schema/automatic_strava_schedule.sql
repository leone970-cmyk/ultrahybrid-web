-- A persistent minute-based worker; its key never appears in the cron command.
-- Keep integration_sync_config.enabled=false until the Edge Function is ready.
begin;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

create or replace function public.integration_sync_wake()
returns bigint language plpgsql security definer set search_path = '' as $$
declare settings public.integration_sync_config; request_id bigint;
begin
  -- Retention continues even while remote transport is paused or disabled.
  delete from public.integration_strava_cache where expires_at<=now();
  delete from public.integration_sync_jobs where expires_at<=now();
  select * into settings from public.integration_sync_config where id=1 and enabled;
  if not found then return null; end if;
  if settings.endpoint is null or
    settings.endpoint !~ '^https://[a-z0-9]+\.supabase\.co/functions/v1/athlete-integrations$'
    then raise exception 'Automatic sync endpoint is not configured'; end if;
  select net.http_post(
    url := settings.endpoint || '?sync_worker=1',
    headers := jsonb_build_object('Content-Type','application/json','x-sync-secret',settings.worker_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 90000
  ) into request_id;
  return request_id;
end $$;

revoke all on function public.integration_sync_wake() from public,anon,authenticated;
grant execute on function public.integration_sync_wake() to service_role;

select cron.schedule('ultrahybrid-strava-background','* * * * *',
  'select public.integration_sync_wake();');

commit;
