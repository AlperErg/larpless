-- The three limits from schema.sql that no app version notices, for a project whose users are still on
-- LarpLess 0.3.0 or an early 0.4.0 build. Paste into the Supabase SQL editor and run. Safe to re-run.
--
--   1. Wrong recovery codes: 1,000 an hour over all usernames, so made-up ones can't fill the database.
--   2. Recovery input over 128 bytes is turned away before any work is done on it.
--   3. Sign-up data is capped at 2 KB per account.
--
-- It needs the schema as of 0.4.0's friend profiles, reactions and comments (#137), and is a copy of those
-- parts of schema.sql. It does not close nested feed requests or uncounted username lookups: run the whole
-- of schema.sql for those once everyone is on 0.4.0. Nothing here has to be undone first, and this file can
-- be deleted then.

begin;
-- Give up rather than hold up sign-ins if auth.users is busy; just run it again.
set local lock_timeout = '5s';

-- Sign-up and PUT /auth/v1/user store whatever JSON the caller sends as user metadata, up to about 1 MB
-- each, which would let a few hundred accounts fill the database. The app sends only the username, and
-- Auth adds its own few fields (under 200 bytes in all). An unchanged value is never re-checked, so an
-- account from before the cap can still change its password.
create or replace function public.limit_user_metadata()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.raw_user_meta_data is not distinct from old.raw_user_meta_data then
    return new;
  end if;
  if octet_length(new.raw_user_meta_data::text) > 2048 then
    raise exception 'metadata_limit' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke execute on function public.limit_user_metadata() from public, anon, authenticated;

drop trigger if exists on_auth_user_metadata on auth.users;
create trigger on_auth_user_metadata
  before insert or update of raw_user_meta_data on auth.users
  for each row execute function public.limit_user_metadata();

-- Misses across every username together. The limit per username says nothing about someone trying a new
-- made-up one each time, and each try is stored for a day, so without this a signed-out caller could fill
-- the database. Only misses count here: an owner whose code's first group matches never meets this limit.
-- Requests running at the same moment can overshoot it by a few, which doesn't matter for a storage cap.
create or replace function public.check_recovery_misses()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (
    select count(*) from public.recovery_attempts a
    where a.at > now() - interval '1 hour' and a.kind = 'miss'
  ) >= 1000 then
    raise exception 'rate_limit:recovery_all' using errcode = 'P0001';
  end if;
end;
$$;

revoke execute on function public.check_recovery_misses() from public, anon, authenticated;

-- Forgot password, step one: signed-out callers send the username and the code. Returns a one-time random
-- password to sign in with (the app then sets the real one through Auth), or null when the username or
-- code is wrong, the same answer for both.
--
-- Two limits per username, so a stranger can't use up the owner's tries and the answers don't show which
-- usernames exist: an attempt whose first group of five doesn't match (or whose username has no account
-- or no code) counts as a miss, 20 an hour and 100 a day; only one whose first group matches, which in
-- practice means the owner, counts against the strict limit of 10 an hour and 30 a day. Finding a first
-- group by trying them all would take centuries at 100 misses a day. Wrong codes return instead of
-- raising, so the attempt stays counted. Misses also share one limit over all usernames
-- (check_recovery_misses).
create or replace function public.redeem_recovery_code(p_username text, p_code text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  wanted text;
  name_hash bytea;
  code text;
  target uuid;
  stored public.recovery_codes%rowtype;
  one_time text;
begin
  -- Before any work on them: a request can carry megabytes, and this function needs no account.
  if octet_length(p_username) > 128 or octet_length(p_code) > 128 then
    return null;
  end if;
  wanted := lower(ltrim(trim(p_username), '@'));
  -- No account can have such a name, and everyone can tell, so there's nothing to count.
  if wanted is null or wanted !~ '^[a-z0-9_]{3,20}$' then
    return null;
  end if;
  name_hash := sha256(convert_to('recovery:' || wanted, 'UTF8'));
  code := public.normalize_recovery_code(p_code);
  select p.id into target from public.profiles p where p.username = wanted;
  if target is not null then
    select r.* into stored from public.recovery_codes r where r.user_id = target for update;
  end if;
  if stored.user_id is null
    or char_length(code) <> 20
    or (stored.prefix_hash is not null and stored.prefix_hash <> public.recovery_code_prefix_hash(target, code)) then
    perform public.check_recovery_misses();
    perform public.check_recovery_rate(name_hash, 'miss', 20, 100);
    return null;
  end if;
  perform public.check_recovery_rate(name_hash, 'attempt', 10, 30);
  if stored.code_hash <> sha256(convert_to(code, 'UTF8')) then
    return null;
  end if;
  -- 40 random characters. Supabase Auth stores bcrypt hashes in this column; cost 10 is what it uses itself.
  one_time := encode(extensions.gen_random_bytes(30), 'base64');
  update auth.users
    set encrypted_password = extensions.crypt(one_time, extensions.gen_salt('bf', 10)), updated_at = now()
    where id = target;
  -- Every device signs in again. (Access tokens already issued last until they expire, an hour at most.)
  delete from auth.refresh_tokens where user_id = target::text;
  delete from auth.sessions where user_id = target;
  return one_time;
end;
$$;

revoke execute on function public.redeem_recovery_code(text, text) from public;
grant execute on function public.redeem_recovery_code(text, text) to anon, authenticated;

commit;

-- Every column should say true.
select
  exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'on_auth_user_metadata' and tgenabled = 'O') as sign_up_data_capped,
  to_regprocedure('public.check_recovery_misses()') is not null
    and pg_get_functiondef('public.redeem_recovery_code(text, text)'::regprocedure) like '%check_recovery_misses%' as wrong_codes_capped,
  pg_get_functiondef('public.redeem_recovery_code(text, text)'::regprocedure) like '%octet_length(p_code) > 128%' as oversized_codes_refused,
  has_function_privilege('anon', 'public.redeem_recovery_code(text, text)', 'execute')
    and not has_function_privilege('anon', 'public.check_recovery_misses()', 'execute') as permissions_right;
