-- =============================================================================
-- Service-role-only RPCs.
-- PostgREST only exposes the public schema, so the server reaches the private
-- secrets table and the rate limiter through these functions. EXECUTE is
-- granted to service_role only.
-- =============================================================================

create or replace function public.cp_put_secret(
  p_owner_type text, p_owner_id uuid, p_name text, p_ciphertext text, p_key_version integer default 1
) returns uuid
language plpgsql security definer set search_path = private, public, pg_temp as $$
declare v_id uuid;
begin
  insert into private.secrets (owner_type, owner_id, name, ciphertext, key_version)
  values (p_owner_type, p_owner_id, p_name, p_ciphertext, p_key_version)
  on conflict (owner_type, owner_id, name)
  do update set ciphertext = excluded.ciphertext, key_version = excluded.key_version, rotated_at = now()
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.cp_get_secret(p_id uuid) returns text
language sql stable security definer set search_path = private, public, pg_temp as $$
  select ciphertext from private.secrets where id = p_id
$$;

-- Fixed-window rate limiter shared by all app instances (serverless-safe).
create table private.rate_limits (
  key           text not null,
  window_start  timestamptz not null,
  hits          integer not null default 0,
  primary key (key, window_start)
);

create or replace function public.cp_rate_limit_hit(p_key text, p_window_seconds integer, p_max integer)
returns boolean
language plpgsql security definer set search_path = private, public, pg_temp as $$
declare
  v_window timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  v_hits integer;
begin
  insert into private.rate_limits as r (key, window_start, hits) values (p_key, v_window, 1)
  on conflict (key, window_start) do update set hits = r.hits + 1
  returning hits into v_hits;
  -- opportunistic cleanup of old windows
  if random() < 0.01 then
    delete from private.rate_limits where window_start < now() - interval '1 day';
  end if;
  return v_hits <= p_max;
end $$;

revoke execute on function public.cp_put_secret(text, uuid, text, text, integer) from public, anon, authenticated;
revoke execute on function public.cp_get_secret(uuid) from public, anon, authenticated;
revoke execute on function public.cp_rate_limit_hit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.cp_put_secret(text, uuid, text, text, integer) to service_role;
grant execute on function public.cp_get_secret(uuid) to service_role;
grant execute on function public.cp_rate_limit_hit(text, integer, integer) to service_role;
grant all on private.rate_limits to service_role;
