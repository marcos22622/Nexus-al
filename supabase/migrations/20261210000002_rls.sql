-- Row Level Security: cada usuario ve SOLO sus datos. Todo lo que mueve dinero virtual
-- (posiciones, trades, cash) lo escribe únicamente el servidor (service_role) desde las Edge Functions.

alter table public.profiles enable row level security;
alter table public.settings enable row level security;
alter table public.portfolios enable row level security;
alter table public.positions enable row level security;
alter table public.trades enable row level security;
alter table public.agent_events enable row level security;
alter table public.equity_snapshots enable row level security;
alter table public.daily_reports enable row level security;
alter table public.chat_messages enable row level security;
alter table public.rule_proposals enable row level security;
alter table public.integration_status enable row level security;
alter table public.engine_runs enable row level security;
alter table public.token_security_cache enable row level security; -- sin políticas: solo service_role
alter table public.ai_usage enable row level security;             -- sin políticas: solo service_role

-- Perfiles
drop policy if exists "perfil propio lectura" on public.profiles;
create policy "perfil propio lectura" on public.profiles for select to authenticated using (id = auth.uid());
drop policy if exists "perfil propio edición" on public.profiles;
create policy "perfil propio edición" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Settings: lectura y edición propias (las CHECK de la tabla limitan los valores)
drop policy if exists "settings propias lectura" on public.settings;
create policy "settings propias lectura" on public.settings for select to authenticated using (user_id = auth.uid());
drop policy if exists "settings propias edición" on public.settings;
create policy "settings propias edición" on public.settings for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Solo lectura propia
do $$
declare t text;
begin
  foreach t in array array['portfolios','positions','trades','agent_events','equity_snapshots','daily_reports','chat_messages','rule_proposals'] loop
    execute format('drop policy if exists "lectura propia" on public.%I', t);
    execute format('create policy "lectura propia" on public.%I for select to authenticated using (user_id = auth.uid())', t);
  end loop;
end $$;

-- Globales de solo lectura para usuarios logueados (no contienen datos personales)
drop policy if exists "lectura autenticados" on public.integration_status;
create policy "lectura autenticados" on public.integration_status for select to authenticated using (true);
drop policy if exists "lectura autenticados" on public.engine_runs;
create policy "lectura autenticados" on public.engine_runs for select to authenticated using (true);

-- Defensa extra: el rol anon no toca nada
revoke all on all tables in schema public from anon;
-- authenticated: solo SELECT en general + UPDATE en settings/profiles (RLS filtra filas)
revoke insert, update, delete on all tables in schema public from authenticated;
grant select on all tables in schema public to authenticated;
grant update on public.settings, public.profiles to authenticated;
revoke select on public.token_security_cache, public.ai_usage from authenticated;

-- Realtime para el dashboard (log de decisiones y posiciones en vivo)
do $$
begin
  begin alter publication supabase_realtime add table public.agent_events; exception when others then null; end;
  begin alter publication supabase_realtime add table public.positions; exception when others then null; end;
  begin alter publication supabase_realtime add table public.trades; exception when others then null; end;
  begin alter publication supabase_realtime add table public.portfolios; exception when others then null; end;
  begin alter publication supabase_realtime add table public.settings; exception when others then null; end;
end $$;
