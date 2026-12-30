-- LarpLess social schema: profiles, friendships, posts, reactions and comments.
-- Paste into the Supabase SQL editor and run. Safe to re-run.
-- Also turn off Authentication > Sign In / Providers > Email > "Confirm email":
-- accounts use <username>@larpless.local addresses that can't receive mail.

-- Helpers the policies and read functions below share. The API only exposes the public schema, so nobody
-- can call these directly; signed-in users need USAGE because policies run as the caller.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- Profiles -------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create index if not exists profiles_created_at_idx on public.profiles (created_at);

-- Who can read a profile is set after the friendships table (see "profiles visible to you and your
-- connections"): yourself, friends and people with a pending request. Nobody can list everyone (#6).
drop policy if exists "profiles readable by signed-in users" on public.profiles;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- No CAPTCHA yet (#14): Supabase limits sign-ups per IP (Authentication > Rate Limits), and this
  -- caps new accounts across the whole project, so a bot spread over many IPs can't flood it. The cap
  -- is a backstop, set high enough that one script can't use it up and lock real people out for long.
  -- The lock makes concurrent sign-ups take turns, so they can't all count the same total.
  perform pg_advisory_xact_lock(hashtextextended('larpless:signup', 0));
  if (select count(*) from public.profiles p where p.created_at > now() - interval '1 hour') >= 500 then
    raise exception 'signup_limit' using errcode = 'P0001';
  end if;
  insert into public.profiles (id, username)
  values (new.id, lower(new.raw_user_meta_data ->> 'username'));
  return new;
end;
$$;

-- Trigger functions run as triggers without an EXECUTE check; nobody needs to call them directly.
revoke execute on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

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

-- Settings > Delete account. Removes the caller's auth user; the profile, friendships and posts
-- cascade from it. Security definer because the API roles can't touch auth.users.
create or replace function public.delete_account()
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  delete from auth.users where id = auth.uid();
$$;

revoke execute on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;

-- Rate limits (#7) -----------------------------------------------------------
-- What each account may create through the API, counted in a private log that a delete doesn't undo,
-- so cancelling and resending a request still counts. Rows older than a day are removed as you go,
-- and all of an account's rows go with it. The dashboard and the service role (no JWT) aren't limited.

create table if not exists public.rate_events (
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  at timestamptz not null default now()
);

-- What a lookup was for (a SHA-256 of the username), so find_profile() can tell that it was counted.
alter table public.rate_events add column if not exists detail bytea;

create index if not exists rate_events_user_kind_at_idx on public.rate_events (user_id, kind, at);

-- RLS with no policies: the API roles can't read or write the log; only check_rate() below can.
alter table public.rate_events enable row level security;
revoke all on public.rate_events from anon, authenticated;

-- The version before p_detail; left in place it would make three-argument calls ambiguous.
drop function if exists public.check_rate(text, integer, integer);

create or replace function public.check_rate(p_kind text, p_per_hour integer, p_per_day integer, p_detail bytea default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
  last_hour integer;
  last_day integer;
begin
  if me is null then
    return;
  end if;
  -- One request per user and kind at a time: without it, parallel requests each count only the
  -- events already committed and all get through.
  perform pg_advisory_xact_lock(hashtextextended(me::text || ':' || p_kind, 0));
  delete from public.rate_events e where e.user_id = me and e.at < now() - interval '1 day';
  select count(*) filter (where e.at > now() - interval '1 hour'), count(*)
    into last_hour, last_day
    from public.rate_events e
    where e.user_id = me and e.kind = p_kind;
  if last_hour >= p_per_hour or last_day >= p_per_day then
    raise exception 'rate_limit:%', p_kind using errcode = 'P0001';
  end if;
  insert into public.rate_events (user_id, kind, detail) values (me, p_kind, p_detail);
end;
$$;

revoke execute on function public.check_rate(text, integer, integer, bytea) from public, anon, authenticated;

-- Account recovery -----------------------------------------------------------
-- Accounts have no real email, so a forgotten password is reset with a recovery code instead. The app
-- shows each code once; the table keeps only its SHA-256. A code is 20 random base-32 characters
-- (100 bits), far beyond guessing, so a fast hash is enough.
--
-- The new password never reaches this schema, so it meets exactly the rules sign-up and Change password
-- meet (the project's Auth policy): redeem_recovery_code() checks the code, signs every device out and
-- gives the app a one-time random password; the app signs in with it, sets the new password through
-- Supabase Auth (auth.updateUser) and then makes the next code with create_recovery_code(), so each code
-- works once. Until then the old code keeps working, so a reset cut short (Auth refuses the password,
-- the app quits) can simply be tried again.
--
-- For someone who has no code (accounts made before codes existed), the administrator can make one
-- in the SQL editor and pass it on privately:
--   select public.admin_issue_recovery_code('their_username');

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.recovery_codes (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  code_hash bytea not null,
  created_at timestamptz not null default now()
);

-- SHA-256 of the user id and the code's first group (5 characters, 25 bits): the cheap first check that
-- decides which limit a reset attempt counts against (redeem_recovery_code). Null for a code made
-- before this column existed, which then always counts against the owner's limit.
alter table public.recovery_codes add column if not exists prefix_hash bytea;

-- RLS with no policies: nobody reads the hashes through the API, only the functions below.
alter table public.recovery_codes enable row level security;
revoke all on public.recovery_codes from anon, authenticated;

-- Reset attempts, keyed by a SHA-256 of the username tried rather than by account, so a username with no
-- account behind it counts exactly like one that has one. Kept a day.
create table if not exists public.recovery_attempts (
  name_hash bytea not null,
  kind text not null,
  at timestamptz not null default now()
);

create index if not exists recovery_attempts_name_kind_at_idx on public.recovery_attempts (name_hash, kind, at);
create index if not exists recovery_attempts_at_idx on public.recovery_attempts (at);

alter table public.recovery_attempts enable row level security;
revoke all on public.recovery_attempts from anon, authenticated;

-- Earlier drafts of this schema: the reset that took the new password itself (and so held it to a copy
-- of the Auth rules), and the per-account limit it used.
drop function if exists public.reset_password_with_code(text, text, text);
drop function if exists public.password_acceptable(text);
drop function if exists public.check_rate_for(uuid, text, integer, integer);

-- Upper case, without spaces or dashes, with the letters people confuse with digits read as those digits
-- (codes use Crockford's base 32, which has no I, L, O or U).
create or replace function public.normalize_recovery_code(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(translate(upper(coalesce(p_code, '')), 'OIL', '011'), '[^0-9A-Z]', '', 'g');
$$;

revoke execute on function public.normalize_recovery_code(text) from public, anon, authenticated;

-- The first check of a normalized code: its first group, tied to the account.
create or replace function public.recovery_code_prefix_hash(p_user uuid, p_code text)
returns bytea
language sql
immutable
set search_path = ''
as $$
  select sha256(convert_to(p_user::text || ':' || substr(p_code, 1, 5), 'UTF8'));
$$;

revoke execute on function public.recovery_code_prefix_hash(uuid, text) from public, anon, authenticated;

-- Replaces p_user's code with a new one and returns it, formatted XXXXX-XXXXX-XXXXX-XXXXX.
-- Never callable through the API: it takes any user id.
create or replace function public.new_recovery_code(p_user uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  bytes bytea := extensions.gen_random_bytes(20);
  code text := '';
begin
  -- 256 is a multiple of 32, so each byte picks a character without bias.
  for i in 0..19 loop
    code := code || substr(alphabet, get_byte(bytes, i) % 32 + 1, 1);
  end loop;
  insert into public.recovery_codes (user_id, code_hash, prefix_hash)
    values (p_user, sha256(convert_to(code, 'UTF8')), public.recovery_code_prefix_hash(p_user, code))
    on conflict (user_id) do update
      set code_hash = excluded.code_hash, prefix_hash = excluded.prefix_hash, created_at = now();
  return substr(code, 1, 5) || '-' || substr(code, 6, 5) || '-' || substr(code, 11, 5) || '-' || substr(code, 16, 5);
end;
$$;

revoke execute on function public.new_recovery_code(uuid) from public, anon, authenticated;

-- Settings > Account > Recovery code, the code shown after sign-up, and the last step of a reset: makes the
-- caller a new code.
create or replace function public.create_recovery_code()
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  perform public.check_rate('recovery_code', 10, 20);
  return public.new_recovery_code(auth.uid());
end;
$$;

revoke execute on function public.create_recovery_code() from public, anon;
grant execute on function public.create_recovery_code() to authenticated;

-- When the caller's current code was made, or null if they have none (the app then offers to make one).
create or replace function public.recovery_code_created_at()
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select r.created_at from public.recovery_codes r where r.user_id = auth.uid();
$$;

revoke execute on function public.recovery_code_created_at() from public, anon;
grant execute on function public.recovery_code_created_at() to authenticated;

-- Counts one reset attempt against a username (hashed) and raises rate_limit:recovery past the caps.
create or replace function public.check_recovery_rate(p_name_hash bytea, p_kind text, p_per_hour integer, p_per_day integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  last_hour integer;
  last_day integer;
begin
  -- As check_rate: one request per username and kind at a time, so parallel ones can't share a count.
  perform pg_advisory_xact_lock(hashtextextended(encode(p_name_hash, 'hex') || ':' || p_kind, 0));
  -- Rows aren't tied to an account, so old ones are dropped here rather than with the account.
  delete from public.recovery_attempts a where a.at < now() - interval '1 day';
  select count(*) filter (where a.at > now() - interval '1 hour'), count(*)
    into last_hour, last_day
    from public.recovery_attempts a
    where a.name_hash = p_name_hash and a.kind = p_kind;
  if last_hour >= p_per_hour or last_day >= p_per_day then
    raise exception 'rate_limit:recovery' using errcode = 'P0001';
  end if;
  insert into public.recovery_attempts (name_hash, kind) values (p_name_hash, p_kind);
end;
$$;

revoke execute on function public.check_recovery_rate(bytea, text, integer, integer) from public, anon, authenticated;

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

-- Administrator only (SQL editor): a code for someone who lost their password and never made one.
-- Make sure the request really comes from the account's owner before passing the code on.
create or replace function public.admin_issue_recovery_code(p_username text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  target uuid;
begin
  select p.id into target from public.profiles p where p.username = lower(ltrim(trim(p_username), '@'));
  if target is null then
    raise exception 'no account with the username %', p_username;
  end if;
  return public.new_recovery_code(target);
end;
$$;

revoke execute on function public.admin_issue_recovery_code(text) from public, anon, authenticated;

-- Friendships ----------------------------------------------------------------

create table if not exists public.friendships (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles (id) on delete cascade,
  addressee_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  check (requester_id <> addressee_id)
);

create unique index if not exists friendships_pair_key on public.friendships (
  least(requester_id, addressee_id),
  greatest(requester_id, addressee_id)
);

alter table public.friendships enable row level security;

-- Every policy below looks friendships up by one side; without these each check reads the whole table.
create index if not exists friendships_requester_idx on public.friendships (requester_id, status);
create index if not exists friendships_addressee_idx on public.friendships (addressee_id, status);

-- Policies call auth.uid() as `(select auth.uid())` so Postgres evaluates it once per query, not per row.
drop policy if exists "profiles visible to you and your connections" on public.profiles;
create policy "profiles visible to you and your connections" on public.profiles
  for select to authenticated
  using (
    id = (select auth.uid())
    or exists (
      select 1 from public.friendships f
      where (f.requester_id = (select auth.uid()) and f.addressee_id = profiles.id)
         or (f.addressee_id = (select auth.uid()) and f.requester_id = profiles.id)
    )
  );

-- Add friend takes two requests: start_lookup() counts the lookup, then find_profile() answers it. In one
-- request the count could be undone: a caller can make the API fail after the function has run (by casting
-- the username to a number, say), which rolls the count back while the error still shows the answer.
-- Usernames can't be guessed in bulk because find_profile() only answers a lookup already on record.
create or replace function private.lookup_hash(p_username text)
returns bytea
language sql
immutable
set search_path = ''
as $$
  select sha256(convert_to('lookup:' || lower(trim(left(coalesce(p_username, ''), 64))), 'UTF8'));
$$;

revoke execute on function private.lookup_hash(text) from public;

create or replace function public.start_lookup(p_username text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  perform public.check_rate('lookup', 30, 100, private.lookup_hash(p_username));
end;
$$;

revoke execute on function public.start_lookup(text) from public, anon;
grant execute on function public.start_lookup(text) to authenticated;

-- Finds one profile by its exact username, so nobody can list the others.
create or replace function public.find_profile(p_username text)
returns table (id uuid, username text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.rate_events e
    where e.user_id = auth.uid() and e.kind = 'lookup'
      and e.detail = private.lookup_hash(p_username) and e.at > now() - interval '10 minutes'
  ) then
    -- App versions from before start_lookup() show this text as it is.
    raise exception 'Update LarpLess to add friends.' using errcode = 'P0001';
  end if;
  return query
    select p.id, p.username from public.profiles p where p.username = lower(trim(left(p_username, 64))) limit 1;
end;
$$;

revoke execute on function public.find_profile(text) from public, anon;
grant execute on function public.find_profile(text) to authenticated;

create or replace function public.limit_friend_requests()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.check_rate('friend_request', 20, 50);
  new.created_at := now();
  return new;
end;
$$;

revoke execute on function public.limit_friend_requests() from public, anon, authenticated;

drop trigger if exists friendships_rate_limit on public.friendships;
create trigger friendships_rate_limit
  before insert on public.friendships
  for each row execute function public.limit_friend_requests();

drop policy if exists "friendships visible to both sides" on public.friendships;
create policy "friendships visible to both sides" on public.friendships
  for select to authenticated
  using ((select auth.uid()) in (requester_id, addressee_id));

drop policy if exists "send requests as yourself" on public.friendships;
create policy "send requests as yourself" on public.friendships
  for insert to authenticated
  with check (requester_id = (select auth.uid()) and status = 'pending');

drop policy if exists "addressee accepts" on public.friendships;
create policy "addressee accepts" on public.friendships
  for update to authenticated
  using (addressee_id = (select auth.uid()) and status = 'pending')
  with check (addressee_id = (select auth.uid()) and status = 'accepted');

drop policy if exists "either side removes" on public.friendships;
create policy "either side removes" on public.friendships
  for delete to authenticated
  using ((select auth.uid()) in (requester_id, addressee_id));

-- Security invoker, so the friendships policy above applies: the RPC can only
-- answer for pairs that include the caller, not reveal other users' friends.
create or replace function public.are_friends(a uuid, b uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and ((f.requester_id = a and f.addressee_id = b) or (f.requester_id = b and f.addressee_id = a))
  );
$$;

revoke execute on function public.are_friends(uuid, uuid) from public, anon;
grant execute on function public.are_friends(uuid, uuid) to authenticated;

-- Posts ----------------------------------------------------------------------
-- Stats only: no photos, chunks, app names or window titles.

create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  local_session_id text not null,
  total_s integer not null check (total_s >= 0),
  focus_pct integer not null check (focus_pct between 0 and 100),
  pomodoros integer not null default 0 check (pomodoros >= 0),
  streak integer not null default 0 check (streak >= 0),
  breakdown jsonb not null default '[]'::jsonb check (jsonb_typeof(breakdown) = 'array'),
  caption text check (char_length(caption) <= 280),
  started_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (user_id, local_session_id)
);

create index if not exists posts_created_at_idx on public.posts (created_at desc);
create index if not exists posts_user_created_idx on public.posts (user_id, created_at desc);

-- Friends' clients render the breakdown, so only well-formed entries in the tag palette get in
-- (src/social/api.ts MAX_BREAKDOWN, MAX_LABEL). The size caps keep one account from filling the
-- database (the Free plan turns read-only at 500 MB): a request body of several MB reaches Postgres.
-- The CASEs guard the casts, since SQL doesn't promise to short-circuit OR.
-- Not valid: rows already stored aren't re-checked.
create or replace function public.valid_breakdown(b jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(b) <> 'array' then false
    when jsonb_array_length(b) > 20 then false
    when octet_length(b::text) > 16384 then false
    else not exists (
      select 1 from jsonb_array_elements(b) e
      where jsonb_typeof(e) is distinct from 'object'
        or jsonb_typeof(e -> 'label') is distinct from 'string'
        or coalesce(e ->> 'color', '') not in ('gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red')
        or jsonb_typeof(e -> 'seconds') is distinct from 'number'
        or jsonb_typeof(e -> 'pct') is distinct from 'number'
        or case when jsonb_typeof(e -> 'label') = 'string' then char_length(e ->> 'label') > 100 else false end
        or case when jsonb_typeof(e -> 'seconds') = 'number' then (e -> 'seconds')::numeric not between 0 and 604800 else false end
        or case when jsonb_typeof(e -> 'pct') = 'number' then (e -> 'pct')::numeric not between 0 and 100 else false end
    )
  end
$$;

-- Checks the breakdown as a table constraint, which runs as the caller: signed-in users need it.
revoke execute on function public.valid_breakdown(jsonb) from public, anon;
grant execute on function public.valid_breakdown(jsonb) to authenticated;

alter table public.posts drop constraint if exists posts_breakdown_valid;
alter table public.posts add constraint posts_breakdown_valid check (public.valid_breakdown(breakdown)) not valid;

-- Session ids are ~16 characters; a week is longer than any session.
alter table public.posts drop constraint if exists posts_bounds;
alter table public.posts add constraint posts_bounds check (
  char_length(local_session_id) <= 64
  and total_s <= 604800
  and pomodoros <= 1000
  and streak <= 100000
) not valid;

alter table public.posts enable row level security;

create or replace function public.limit_posts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.check_rate('post', 10, 30);
  -- The feed is ordered by created_at, so a client-chosen date could pin a post to the top.
  new.created_at := now();
  return new;
end;
$$;

revoke execute on function public.limit_posts() from public, anon, authenticated;

drop trigger if exists posts_rate_limit on public.posts;
create trigger posts_rate_limit
  before insert on public.posts
  for each row execute function public.limit_posts();

-- The friend list is an uncorrelated subquery, worked out once per query (calling are_friends() per
-- post made the feed read all of friendships for every post).
drop policy if exists "posts visible to author and friends" on public.posts;
create policy "posts visible to author and friends" on public.posts
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or user_id in (
      select f.addressee_id from public.friendships f where f.requester_id = (select auth.uid()) and f.status = 'accepted'
      union all
      select f.requester_id from public.friendships f where f.addressee_id = (select auth.uid()) and f.status = 'accepted'
    )
  );

drop policy if exists "post as yourself" on public.posts;
create policy "post as yourself" on public.posts
  for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "delete your own posts" on public.posts;
create policy "delete your own posts" on public.posts
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- Who can see what, for the policies and read functions below. Signed-in users can't read posts or
-- profiles directly (see "Reading through functions"), so these look with the owner's rights. Each one
-- answers only for the caller.
create or replace function private.friend_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select f.addressee_id from public.friendships f where f.requester_id = auth.uid() and f.status = 'accepted'
  union all
  select f.requester_id from public.friendships f where f.addressee_id = auth.uid() and f.status = 'accepted';
$$;

-- Yourself, a friend, or someone with a request between you: the people whose username you can see.
create or replace function private.knows(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user = auth.uid() or exists (
    select 1 from public.friendships f
    where (f.requester_id = auth.uid() and f.addressee_id = p_user)
       or (f.addressee_id = auth.uid() and f.requester_id = p_user)
  );
$$;

create or replace function private.can_see_post(p_post uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.posts p
    where p.id = p_post and (p.user_id = auth.uid() or p.user_id in (select private.friend_ids()))
  );
$$;

create or replace function private.my_post_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id from public.posts p where p.user_id = auth.uid();
$$;

revoke execute on function private.friend_ids(), private.knows(uuid), private.can_see_post(uuid), private.my_post_ids() from public;
grant execute on function private.can_see_post(uuid), private.my_post_ids() to authenticated;

-- Reactions and comments (#108) ----------------------------------------------
-- Visible to the same people who can see the post, through post_reactions_for() and recent_post_comments().
-- The select policies here cover only the rows you may change: an update or delete has to find its row.

-- user_id references auth.users, not profiles (the ids and the cascade are the same): with both foreign
-- keys in the primary key, PostgREST would read this table as a many-to-many between posts and profiles,
-- and the feed's posts?select=*,profiles(username) would fail as ambiguous (300, PGRST201) in every app.
create table if not exists public.post_reactions (
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  emoji text not null check (emoji in ('👍', '🔥', '🎉', '❤️', '👏')),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

alter table public.post_reactions enable row level security;

create index if not exists post_reactions_post_idx on public.post_reactions (post_id);

drop policy if exists "reactions visible with the post" on public.post_reactions;
drop policy if exists "find your own reaction" on public.post_reactions;
create policy "find your own reaction" on public.post_reactions
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "react as yourself" on public.post_reactions;
create policy "react as yourself" on public.post_reactions
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and private.can_see_post(post_id)
  );

drop policy if exists "change your own reaction" on public.post_reactions;
create policy "change your own reaction" on public.post_reactions
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and private.can_see_post(post_id)
  );

drop policy if exists "remove your own reaction" on public.post_reactions;
create policy "remove your own reaction" on public.post_reactions
  for delete to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.stamp_reaction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.created_at := now();
  return new;
end;
$$;

revoke execute on function public.stamp_reaction() from public, anon, authenticated;

drop trigger if exists post_reactions_stamp on public.post_reactions;
create trigger post_reactions_stamp
  before insert or update on public.post_reactions
  for each row execute function public.stamp_reaction();

-- Comment text: length, no links, and a short harassment list. Reports cover the rest.
-- Keep in sync with src/social/moderation.ts commentProblem().
create or replace function public.valid_comment(body text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select body is not null
    and body = trim(body)
    and char_length(body) between 1 and 280
    and body !~* 'https?://|www\.'
    and body !~* '\mkill yourself\M'
    and body !~* '\mkys\M'
    and body !~* '\mgo die\M'
$$;

revoke execute on function public.valid_comment(text) from public, anon;
grant execute on function public.valid_comment(text) to authenticated;

create table if not exists public.post_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  body text not null,
  hidden boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.post_comments drop constraint if exists post_comments_valid;
alter table public.post_comments add constraint post_comments_valid check (public.valid_comment(body));

alter table public.post_comments enable row level security;

create index if not exists post_comments_post_created_idx on public.post_comments (post_id, created_at);

create or replace function public.limit_comments()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.check_rate('comment', 30, 80);
  -- One insert per post at a time, so two comments cannot both pass a count of 19.
  perform pg_advisory_xact_lock(hashtextextended(new.post_id::text, 1));
  if (select count(*) from public.post_comments c where c.post_id = new.post_id) >= 20 then
    raise exception 'comment_limit' using errcode = 'P0001';
  end if;
  new.body := trim(new.body);
  new.hidden := false;
  new.created_at := now();
  return new;
end;
$$;

revoke execute on function public.limit_comments() from public, anon, authenticated;

drop trigger if exists post_comments_rate_limit on public.post_comments;
create trigger post_comments_rate_limit
  before insert on public.post_comments
  for each row execute function public.limit_comments();

drop policy if exists "comments visible with the post" on public.post_comments;
drop policy if exists "find comments you can delete" on public.post_comments;
create policy "find comments you can delete" on public.post_comments
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or (hidden = false and post_id in (select private.my_post_ids()))
  );

drop policy if exists "comment as yourself" on public.post_comments;
create policy "comment as yourself" on public.post_comments
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and private.can_see_post(post_id)
  );

drop policy if exists "delete your comment or one on your post" on public.post_comments;
create policy "delete your comment or one on your post" on public.post_comments
  for delete to authenticated
  using (
    user_id = (select auth.uid())
    or post_id in (select private.my_post_ids())
  );

create or replace function private.can_see_comment(p_comment uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.post_comments c
    where c.id = p_comment and (c.hidden = false or c.user_id = auth.uid()) and private.can_see_post(c.post_id)
  );
$$;

revoke execute on function private.can_see_comment(uuid) from public;
grant execute on function private.can_see_comment(uuid) to authenticated;

create table if not exists public.comment_reports (
  comment_id uuid not null references public.post_comments (id) on delete cascade,
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (comment_id, reporter_id)
);

alter table public.comment_reports enable row level security;

create or replace function public.limit_comment_reports()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  author uuid;
begin
  perform public.check_rate('report', 10, 20);
  select c.user_id into author from public.post_comments c where c.id = new.comment_id;
  if author is null then
    raise exception 'no such comment' using errcode = 'P0001';
  end if;
  if author = new.reporter_id then
    raise exception 'cannot report your own comment' using errcode = 'P0001';
  end if;
  new.created_at := now();
  return new;
end;
$$;

revoke execute on function public.limit_comment_reports() from public, anon, authenticated;

drop trigger if exists comment_reports_rate_limit on public.comment_reports;
create trigger comment_reports_rate_limit
  before insert on public.comment_reports
  for each row execute function public.limit_comment_reports();

-- After enough distinct reports, hide the comment. The reporter list stays private.
create or replace function public.hide_reported_comment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.comment_reports r where r.comment_id = new.comment_id) >= 3 then
    update public.post_comments set hidden = true where id = new.comment_id;
  end if;
  return new;
end;
$$;

revoke execute on function public.hide_reported_comment() from public, anon, authenticated;

drop trigger if exists comment_reports_hide on public.comment_reports;
create trigger comment_reports_hide
  after insert on public.comment_reports
  for each row execute function public.hide_reported_comment();

drop policy if exists "see your own reports" on public.comment_reports;
create policy "see your own reports" on public.comment_reports
  for select to authenticated
  using (reporter_id = (select auth.uid()));

drop policy if exists "report a comment you can see" on public.comment_reports;
create policy "report a comment you can see" on public.comment_reports
  for insert to authenticated
  with check (
    reporter_id = (select auth.uid())
    and private.can_see_comment(comment_id)
  );

-- Reading through functions ---------------------------------------------------
-- The API (PostgREST) lets a caller join any two tables they can read that a foreign key connects, in
-- both directions and as deep as they like: posts inside their author inside those posts, and so on. 30
-- posts nested three deep came to 95 MB from one request, so a single account could use up the project's
-- monthly traffic or memory in minutes. So signed-in users can't read posts or profiles as tables at all
-- (the grants are under Hardening); they read them here. These return plain rows, which can't be joined to
-- anything, and never more than 50 posts. They run with the owner's rights, past row-level security, so
-- each one filters for the caller itself.

-- The feed (you and your friends), or one person's posts with p_user; newest first.
create or replace function public.feed_posts(p_user uuid default null, p_limit integer default 50)
returns table (
  id uuid,
  user_id uuid,
  local_session_id text,
  total_s integer,
  focus_pct integer,
  pomodoros integer,
  streak integer,
  breakdown jsonb,
  caption text,
  started_at timestamptz,
  created_at timestamptz,
  username text
)
language sql
stable
security definer
set search_path = ''
as $$
  -- Each author's newest posts come off posts_user_created_idx, so strangers' posts are never read.
  select p.id, p.user_id, p.local_session_id, p.total_s, p.focus_pct, p.pomodoros, p.streak, p.breakdown,
    p.caption, p.started_at, p.created_at, pr.username
  from (select auth.uid() as id union select private.friend_ids()) a
  join public.profiles pr on pr.id = a.id
  cross join lateral (
    select * from public.posts x where x.user_id = a.id
    order by x.created_at desc limit least(greatest(coalesce(p_limit, 50), 1), 50)
  ) p
  where p_user is null or a.id = p_user
  order by p.created_at desc, p.id
  limit least(greatest(coalesce(p_limit, 50), 1), 50);
$$;

create or replace function public.get_post(p_post uuid)
returns table (
  id uuid,
  user_id uuid,
  local_session_id text,
  total_s integer,
  focus_pct integer,
  pomodoros integer,
  streak integer,
  breakdown jsonb,
  caption text,
  started_at timestamptz,
  created_at timestamptz,
  username text
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.user_id, p.local_session_id, p.total_s, p.focus_pct, p.pomodoros, p.streak, p.breakdown,
    p.caption, p.started_at, p.created_at, pr.username
  from public.posts p
  join public.profiles pr on pr.id = p.user_id
  where p.id = p_post and private.can_see_post(p_post);
$$;

create or replace function public.get_profile(p_user uuid)
returns table (id uuid, username text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.username from public.profiles p where p.id = p_user and private.knows(p_user);
$$;

create or replace function public.list_friendships()
returns table (
  id uuid,
  status text,
  requester_id uuid,
  addressee_id uuid,
  requester_username text,
  addressee_username text
)
language sql
stable
security definer
set search_path = ''
as $$
  select f.id, f.status, f.requester_id, f.addressee_id, r.username, a.username
  from public.friendships f
  join public.profiles r on r.id = f.requester_id
  join public.profiles a on a.id = f.addressee_id
  where f.requester_id = auth.uid() or f.addressee_id = auth.uid();
$$;

-- Reactions on up to 50 posts; ids past that, or of posts you can't see, are left out.
create or replace function public.post_reactions_for(p_post_ids uuid[])
returns table (post_id uuid, user_id uuid, emoji text)
language sql
stable
security definer
set search_path = ''
as $$
  select r.post_id, r.user_id, r.emoji
  from public.post_reactions r
  where r.post_id in (select i.id from unnest(p_post_ids[1:50]) i (id) where private.can_see_post(i.id));
$$;

-- The newest 10 comments per post, plus the post's total, for up to 50 posts. A hidden comment shows only
-- to its author, who can still delete it. A commenter you have no connection to has no username here.
create or replace function public.recent_post_comments(p_post_ids uuid[])
returns table (
  id uuid,
  post_id uuid,
  user_id uuid,
  body text,
  hidden boolean,
  created_at timestamptz,
  username text,
  comment_count integer
)
language sql
stable
security definer
set search_path = ''
as $$
  with visible as (
    select
      c.id,
      c.post_id,
      c.user_id,
      c.body,
      c.hidden,
      c.created_at,
      count(*) over (partition by c.post_id)::integer as comment_count,
      row_number() over (partition by c.post_id order by c.created_at desc, c.id) as rn
    from public.post_comments c
    where c.post_id in (select i.id from unnest(p_post_ids[1:50]) i (id) where private.can_see_post(i.id))
      and (c.hidden = false or c.user_id = auth.uid())
  )
  select v.id, v.post_id, v.user_id, v.body, v.hidden, v.created_at, pr.username, v.comment_count
  from visible v
  left join public.profiles pr on pr.id = v.user_id and private.knows(v.user_id)
  where v.rn <= 10
  order by v.post_id, v.created_at, v.id;
$$;

revoke execute on function public.feed_posts(uuid, integer), public.get_post(uuid), public.get_profile(uuid),
  public.list_friendships(), public.post_reactions_for(uuid[]), public.recent_post_comments(uuid[]) from public, anon;
grant execute on function public.feed_posts(uuid, integer), public.get_post(uuid), public.get_profile(uuid),
  public.list_friendships(), public.post_reactions_for(uuid[]), public.recent_post_comments(uuid[]) to authenticated;

-- Hardening ------------------------------------------------------------------
-- Supabase grants every table to anon too. Signed-out callers never need these, so take the grants
-- away and RLS isn't the only wall if a policy is ever loosened by mistake.
revoke all on public.profiles, public.friendships, public.posts, public.recovery_codes,
  public.post_reactions, public.post_comments, public.comment_reports from anon;

-- Signed-in users get only what the app does directly, which leaves no foreign key between two tables with
-- both ends readable, so the API has nothing to nest (schema.test.ts checks every foreign key). Before
-- granting select on another column here, read "Reading through functions".
revoke all on public.profiles, public.friendships, public.posts, public.post_reactions,
  public.post_comments, public.comment_reports from authenticated;
-- Only the status can change on update; the two ids are fixed once sent.
grant select, insert, delete, update (status) on public.friendships to authenticated;
-- The selectable columns are the ones a delete or update names its row by.
grant insert, delete, select (user_id, local_session_id) on public.posts to authenticated;
grant insert, delete, select (post_id, user_id), update (emoji) on public.post_reactions to authenticated;
grant insert, delete, select (id) on public.post_comments to authenticated;
grant insert on public.comment_reports to authenticated;
