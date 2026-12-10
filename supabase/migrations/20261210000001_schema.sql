-- NEXUS AI — esquema principal (paper trading simulado). Correr en el SQL Editor de Supabase
-- o con `supabase db push`. Idempotente en lo posible.

-- gen_random_uuid() es nativo desde Postgres 13 (no requiere pgcrypto).

-- ───────────── Perfiles ─────────────
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now()
);

-- ───────────── Configuración / parámetros de riesgo ─────────────
create table if not exists public.settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  system_state text not null default 'stopped' check (system_state in ('running','paused','stopped')),
  timezone text not null default 'America/Argentina/Buenos_Aires',
  initial_capital numeric not null default 50 check (initial_capital between 10 and 100000),
  risk_per_trade_pct numeric not null default 1 check (risk_per_trade_pct between 0.1 and 5),
  max_daily_loss_pct numeric not null default 3 check (max_daily_loss_pct between 0.5 and 20),
  max_open_positions int not null default 3 check (max_open_positions between 1 and 10),
  reinvest_profits boolean not null default true,
  stop_loss_pct numeric not null default 8 check (stop_loss_pct between 1 and 50),
  take_profit_pct numeric not null default 20 check (take_profit_pct between 2 and 500),
  trailing_activation_pct numeric not null default 10 check (trailing_activation_pct between 1 and 500),
  trailing_stop_pct numeric not null default 6 check (trailing_stop_pct between 1 and 50),
  time_stop_minutes int not null default 240 check (time_stop_minutes between 10 and 10080),
  dex_fee_pct numeric not null default 0.25 check (dex_fee_pct between 0 and 5),
  network_fee_usd numeric not null default 0.02 check (network_fee_usd between 0 and 5),
  latency_slippage_pct numeric not null default 0.3 check (latency_slippage_pct between 0 and 10),
  max_price_impact_pct numeric not null default 1 check (max_price_impact_pct between 0.05 and 10),
  max_liquidity_share_pct numeric not null default 0.5 check (max_liquidity_share_pct between 0.01 and 10),
  min_liquidity_usd numeric not null default 20000 check (min_liquidity_usd >= 1000),
  min_volume_h1_usd numeric not null default 10000 check (min_volume_h1_usd >= 0),
  min_pair_age_minutes int not null default 15 check (min_pair_age_minutes >= 0),
  max_pair_age_hours int not null default 72 check (max_pair_age_hours between 1 and 8760),
  min_security_score int not null default 70 check (min_security_score between 0 and 100),
  approve_threshold int not null default 65 check (approve_threshold between 0 and 100),
  min_position_usd numeric not null default 1 check (min_position_usd >= 0.1),
  updated_at timestamptz not null default now()
);

-- ───────────── Portafolio virtual (1 por usuario) ─────────────
create table if not exists public.portfolios (
  user_id uuid primary key references auth.users(id) on delete cascade,
  cash_usd numeric not null check (cash_usd >= -0.000001), -- sin apalancamiento
  initial_capital numeric not null,
  realized_pnl numeric not null default 0,
  day_key date,
  day_start_equity numeric,
  halted_day_key date,
  epoch int not null default 1,
  reset_count int not null default 0,
  last_reset_at timestamptz,
  updated_at timestamptz not null default now()
);

-- ───────────── Posiciones abiertas ─────────────
create table if not exists public.positions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  epoch int not null default 1,
  token_address text not null,
  symbol text not null,
  name text,
  pair_address text not null,
  dex_id text,
  opened_at timestamptz not null default now(),
  entry_price numeric not null,
  effective_entry_price numeric not null,
  qty numeric not null,
  capital_used numeric not null,
  entry_fees_usd numeric not null default 0,
  entry_slippage_usd numeric not null default 0,
  entry_liquidity_usd numeric not null,
  stop_price numeric not null,
  take_profit_price numeric not null,
  highest_price numeric not null,
  last_price numeric,
  last_price_at timestamptz,
  last_liquidity_usd numeric,
  entry_reason text,
  agents jsonb not null default '{}'::jsonb
);
create index if not exists positions_user_idx on public.positions(user_id);

-- ───────────── Operaciones cerradas ─────────────
create table if not exists public.trades (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  epoch int not null default 1,
  position_id uuid,
  token_address text not null,
  symbol text not null,
  name text,
  pair_address text,
  opened_at timestamptz not null,
  closed_at timestamptz not null,
  capital_used numeric not null,
  entry_price numeric not null,
  exit_price numeric not null,
  effective_entry_price numeric,
  effective_exit_price numeric,
  qty numeric not null,
  proceeds_usd numeric not null,
  fees_usd numeric not null,
  slippage_usd numeric not null,
  pnl_usd numeric not null,
  pnl_pct numeric not null,
  entry_reason text,
  exit_reason text,
  agents jsonb not null default '{}'::jsonb,
  explanation text,
  ai_explained boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists trades_user_closed_idx on public.trades(user_id, closed_at desc);

-- ───────────── Log de decisiones de agentes ─────────────
create table if not exists public.agent_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  tick_id uuid,
  agent text not null check (agent in ('SCOUT','SECURITY','WHALE','SNIPER','EXIT','RISK','NEXUS')),
  token_address text,
  symbol text,
  score numeric,
  verdict text not null,
  explanation text not null,
  data jsonb,
  created_at timestamptz not null default now()
);
create index if not exists agent_events_user_created_idx on public.agent_events(user_id, created_at desc);

-- ───────────── Curva de equity ─────────────
create table if not exists public.equity_snapshots (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  epoch int not null default 1,
  ts timestamptz not null default now(),
  equity numeric not null,
  cash numeric not null,
  positions_value numeric not null
);
create index if not exists equity_user_ts_idx on public.equity_snapshots(user_id, ts desc);

-- ───────────── Informes diarios ─────────────
create table if not exists public.daily_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  report_date date not null,
  epoch int not null default 1,
  stats jsonb not null default '{}'::jsonb,
  summary text not null,
  ai_generated boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, report_date)
);

-- ───────────── Chat con NEXUS ─────────────
create table if not exists public.chat_messages (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  content text not null,
  ai_generated boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists chat_user_created_idx on public.chat_messages(user_id, created_at desc);

-- ───────────── Propuestas de cambios de reglas (requieren aprobación) ─────────────
create table if not exists public.rule_proposals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  param text not null,
  current_value text,
  proposed_value text not null,
  rationale text not null,
  source text not null default 'nexus',
  status text not null default 'pending' check (status in ('pending','approved','rejected','failed')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

-- ───────────── Estado de integraciones (global) ─────────────
create table if not exists public.integration_status (
  name text primary key,
  ok boolean not null default false,
  last_ok_at timestamptz,
  last_error text,
  last_checked_at timestamptz,
  latency_ms int,
  details jsonb
);

-- ───────────── Corridas del motor (global) ─────────────
create table if not exists public.engine_runs (
  id uuid primary key default gen_random_uuid(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  users_processed int,
  tokens_scanned int,
  opened int,
  closed int,
  error text
);
create index if not exists engine_runs_started_idx on public.engine_runs(started_at desc);

-- ───────────── Solo servidor ─────────────
create table if not exists public.token_security_cache (
  token_address text primary key,
  report jsonb not null,
  fetched_at timestamptz not null default now()
);
create table if not exists public.ai_usage (
  day date primary key,
  requests int not null default 0
);

-- ═════════════ Alta de usuario: perfil + settings + portafolio con US$50 ═════════════
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, display_name) values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email,'@',1)))
    on conflict do nothing;
  insert into public.settings(user_id) values (new.id) on conflict do nothing;
  insert into public.portfolios(user_id, cash_usd, initial_capital) values (new.id, 50, 50) on conflict do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists settings_touch on public.settings;
create trigger settings_touch before update on public.settings for each row execute function public.touch_updated_at();

-- ═════════════ RPCs del motor (solo service_role) ═════════════
create or replace function public.engine_open_position(p jsonb, cash_delta numeric) returns public.positions
language plpgsql security definer set search_path = public as $$
declare r public.positions;
begin
  update public.portfolios set cash_usd = cash_usd + cash_delta, updated_at = now() where user_id = (p->>'user_id')::uuid;
  insert into public.positions select * from jsonb_populate_record(null::public.positions, p || jsonb_build_object('id', gen_random_uuid())) returning * into r;
  return r;
end $$;

create or replace function public.engine_close_position(p_position_id uuid, t jsonb, cash_delta numeric) returns void
language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
  delete from public.positions where id = p_position_id returning user_id into v_user;
  if v_user is null then return; end if; -- ya cerrada por otra corrida
  insert into public.trades select * from jsonb_populate_record(null::public.trades, t || jsonb_build_object('id', gen_random_uuid(), 'created_at', now()));
  update public.portfolios set cash_usd = cash_usd + cash_delta, realized_pnl = realized_pnl + (t->>'pnl_usd')::numeric, updated_at = now()
    where user_id = v_user;
end $$;

create or replace function public.engine_snapshot(p_user uuid, p_epoch int, p_equity numeric, p_cash numeric, p_pv numeric, p_min_minutes int default 10)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.equity_snapshots where user_id = p_user and ts > now() - make_interval(mins => p_min_minutes)) then
    insert into public.equity_snapshots(user_id, epoch, equity, cash, positions_value) values (p_user, p_epoch, p_equity, p_cash, p_pv);
  end if;
end $$;

-- Evita corridas superpuestas del cron: devuelve id o null si hay otra corrida activa (<110 s).
create or replace function public.engine_begin_run() returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  perform pg_advisory_xact_lock(424242);
  if exists (select 1 from public.engine_runs where finished_at is null and started_at > now() - interval '110 seconds') then
    return null;
  end if;
  insert into public.engine_runs default values returning id into v;
  return v;
end $$;

create or replace function public.ai_budget_take(p_limit int default 800) returns boolean
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into public.ai_usage(day, requests) values (current_date, 1)
    on conflict (day) do update set requests = public.ai_usage.requests + 1 where public.ai_usage.requests < p_limit
    returning requests into n;
  return n is not null;
end $$;

-- Estado del cron (para la pantalla Integraciones, vía función integrations-status)
create or replace function public.get_cron_status() returns jsonb
language plpgsql security definer set search_path = public as $$
declare res jsonb;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    return jsonb_build_object('installed', false, 'jobs', '[]'::jsonb);
  end if;
  execute $q$
    select jsonb_build_object('installed', true, 'jobs', coalesce(jsonb_agg(jsonb_build_object(
      'jobname', j.jobname, 'schedule', j.schedule, 'active', j.active,
      'last_status', (select d.status from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1),
      'last_run', (select d.start_time from cron.job_run_details d where d.jobid = j.jobid order by d.start_time desc limit 1)
    )), '[]'::jsonb)) from cron.job j where j.jobname like 'nexus-%' $q$ into res;
  return res;
end $$;

-- Limpieza para mantenerse dentro del plan gratis (500 MB)
create or replace function public.prune_old_data() returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.agent_events where created_at < now() - interval '7 days';
  delete from public.equity_snapshots where ts < now() - interval '120 days';
  delete from public.engine_runs where started_at < now() - interval '3 days';
  delete from public.token_security_cache where fetched_at < now() - interval '1 day';
  delete from public.ai_usage where day < current_date - 30;
  delete from public.chat_messages where created_at < now() - interval '90 days';
  if exists (select 1 from pg_extension where extname = 'pg_net') then
    execute 'delete from net._http_response where created < now() - interval ''1 day''';
  end if;
end $$;

-- ═════════════ RPC para el usuario: aprobar/rechazar propuestas de reglas ═════════════
create or replace function public.decide_rule_proposal(p_id uuid, p_approve boolean) returns text
language plpgsql security definer set search_path = public as $$
declare pr public.rule_proposals;
  allowed text[] := array['risk_per_trade_pct','max_daily_loss_pct','max_open_positions','stop_loss_pct','take_profit_pct',
    'trailing_activation_pct','trailing_stop_pct','time_stop_minutes','max_price_impact_pct','max_liquidity_share_pct',
    'min_liquidity_usd','min_volume_h1_usd','min_pair_age_minutes','max_pair_age_hours','min_security_score','approve_threshold'];
begin
  select * into pr from public.rule_proposals where id = p_id and user_id = auth.uid() and status = 'pending';
  if not found then return 'no encontrada'; end if;
  if not p_approve then
    update public.rule_proposals set status = 'rejected', decided_at = now() where id = p_id;
    return 'rechazada';
  end if;
  if not (pr.param = any(allowed)) then
    update public.rule_proposals set status = 'failed', decided_at = now() where id = p_id;
    return 'parámetro no permitido';
  end if;
  begin
    execute format('update public.settings set %I = $1::numeric where user_id = $2', pr.param) using pr.proposed_value, auth.uid();
  exception when others then
    update public.rule_proposals set status = 'failed', decided_at = now() where id = p_id;
    return 'valor fuera de rango: ' || sqlerrm;
  end;
  update public.rule_proposals set status = 'approved', decided_at = now() where id = p_id;
  return 'aprobada';
end $$;

-- Permisos de RPCs
revoke all on function public.engine_open_position(jsonb, numeric) from public, anon, authenticated;
revoke all on function public.engine_close_position(uuid, jsonb, numeric) from public, anon, authenticated;
revoke all on function public.engine_snapshot(uuid, int, numeric, numeric, numeric, int) from public, anon, authenticated;
revoke all on function public.engine_begin_run() from public, anon, authenticated;
revoke all on function public.ai_budget_take(int) from public, anon, authenticated;
revoke all on function public.get_cron_status() from public, anon, authenticated;
revoke all on function public.prune_old_data() from public, anon, authenticated;
grant execute on function public.engine_open_position(jsonb, numeric), public.engine_close_position(uuid, jsonb, numeric),
  public.engine_snapshot(uuid, int, numeric, numeric, numeric, int), public.engine_begin_run(), public.ai_budget_take(int),
  public.get_cron_status(), public.prune_old_data() to service_role;
revoke all on function public.decide_rule_proposal(uuid, boolean) from public, anon;
grant execute on function public.decide_rule_proposal(uuid, boolean) to authenticated;
