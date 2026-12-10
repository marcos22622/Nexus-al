-- Proyectos Supabase nuevos no otorgan privilegios por defecto a service_role sobre tablas creadas por SQL.
grant usage on schema public to service_role, authenticated;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
grant usage, select on all sequences in schema public to authenticated;
