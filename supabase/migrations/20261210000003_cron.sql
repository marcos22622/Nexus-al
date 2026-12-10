-- Cron 24/7 (pg_cron + pg_net): el motor corre aunque la app esté cerrada.
-- ANTES de correr este archivo, guardá 2 secretos en Supabase Vault (SQL Editor), reemplazando los valores:
--
--   select vault.create_secret('https://TU-PROYECTO.supabase.co', 'nexus_project_url');
--   select vault.create_secret('UN-SECRETO-LARGO-ALEATORIO', 'nexus_cron_secret');   -- el mismo valor que CRON_SECRET de las functions
--
-- No se guarda la service role key en la base: las funciones validan el header x-cron-secret.

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.nexus_call_function(fn text, body jsonb default '{}'::jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare url text; secret text; req bigint;
begin
  select decrypted_secret into url from vault.decrypted_secrets where name = 'nexus_project_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'nexus_cron_secret';
  if url is null or secret is null then
    raise warning 'NEXUS: faltan secretos nexus_project_url / nexus_cron_secret en Vault';
    return null;
  end if;
  select net.http_post(
    url := rtrim(url, '/') || '/functions/v1/' || fn,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', secret),
    body := body,
    timeout_milliseconds := 120000
  ) into req;
  return req;
end $$;
revoke all on function public.nexus_call_function(text, jsonb) from public, anon, authenticated;

-- Re-crear jobs de forma idempotente
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('nexus-engine-tick','nexus-daily-report','nexus-prune');
end $$;

-- Motor cada 2 minutos (≈21.600 invocaciones/mes, dentro de las 500.000 del plan gratis)
select cron.schedule('nexus-engine-tick', '*/2 * * * *', $$ select public.nexus_call_function('engine-tick'); $$);
-- Informe diario 03:10 UTC = 00:10 en Argentina (resume el día anterior en la zona de cada usuario)
select cron.schedule('nexus-daily-report', '10 3 * * *', $$ select public.nexus_call_function('daily-report', '{"mode":"cron"}'::jsonb); $$);
-- Limpieza diaria (agent_events > 7 días, etc.)
select cron.schedule('nexus-prune', '30 4 * * *', $$ select public.prune_old_data(); delete from cron.job_run_details where end_time < now() - interval '3 days'; $$);
