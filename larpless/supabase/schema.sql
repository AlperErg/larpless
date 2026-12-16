-- LarpLess social schema: profiles, friendships, posts.
-- Paste into the Supabase SQL editor and run. Safe to re-run.
-- Also turn off Authentication > Sign In / Providers > Email > "Confirm email":
-- accounts use <username>@larpless.local addresses that can't receive mail.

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

create index if not exists rate_events_user_kind_at_idx on public.rate_events (user_id, kind, at);

-- RLS with no policies: the API roles can't read or write the log; only check_rate() below can.
alter table public.rate_events enable row level security;
revoke all on public.rate_events from anon, authenticated;

-- Counts one event against p_user. Usually that's the caller (check_rate below); a password reset
-- counts against the account being reset, since the caller isn't signed in.
create or replace function public.check_rate_for(p_user uuid, p_kind text, p_per_hour integer, p_per_day integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  last_hour integer;
  last_day integer;
begin
  -- One request per user and kind at a time: without it, parallel requests each count only the
  -- events already committed and all get through.
  perform pg_advisory_xact_lock(hashtextextended(p_user::text || ':' || p_kind, 0));
  delete from public.rate_events e where e.user_id = p_user and e.at < now() - interval '1 day';
  select count(*) filter (where e.at > now() - interval '1 hour'), count(*)
    into last_hour, last_day
    from public.rate_events e
    where e.user_id = p_user and e.kind = p_kind;
  if last_hour >= p_per_hour or last_day >= p_per_day then
    raise exception 'rate_limit:%', p_kind using errcode = 'P0001';
  end if;
  insert into public.rate_events (user_id, kind) values (p_user, p_kind);
end;
$$;

revoke execute on function public.check_rate_for(uuid, text, integer, integer) from public, anon, authenticated;

create or replace function public.check_rate(p_kind text, p_per_hour integer, p_per_day integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    return;
  end if;
  perform public.check_rate_for(me, p_kind, p_per_hour, p_per_day);
end;
$$;

revoke execute on function public.check_rate(text, integer, integer) from public, anon, authenticated;

-- Account recovery -----------------------------------------------------------
-- Accounts have no real email, so a forgotten password is reset with a recovery code instead. The app
-- shows each code once; the table keeps only its SHA-256. A code is 20 random base-32 characters
-- (100 bits), far beyond guessing, so a fast hash is enough. Using a code sets the new password,
-- signs every device out and replaces the code, so each one works once.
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

-- RLS with no policies: nobody reads the hashes through the API, only the functions below.
alter table public.recovery_codes enable row level security;
revoke all on public.recovery_codes from anon, authenticated;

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
  insert into public.recovery_codes (user_id, code_hash)
    values (p_user, sha256(convert_to(code, 'UTF8')))
    on conflict (user_id) do update set code_hash = excluded.code_hash, created_at = now();
  return substr(code, 1, 5) || '-' || substr(code, 6, 5) || '-' || substr(code, 11, 5) || '-' || substr(code, 16, 5);
end;
$$;

revoke execute on function public.new_recovery_code(uuid) from public, anon, authenticated;

-- Settings > Account > Recovery code, and the code shown after sign-up: makes the caller a new code.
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

-- The app's password rule (src/social/api.ts passwordProblem, the hosted project's Auth policy). A reset
-- writes the hash itself, so Supabase's own check doesn't run. bcrypt reads at most 72 bytes.
create or replace function public.password_acceptable(p_password text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    char_length(p_password) >= 8
      and octet_length(p_password) <= 72
      and p_password ~ '[a-z]'
      and p_password ~ '[A-Z]'
      and p_password ~ '[0-9]'
      and p_password ~ '[!-/:-@[-`{-~]',
    false
  );
$$;

revoke execute on function public.password_acceptable(text) from public, anon, authenticated;

-- Forgot password: signed-out callers send the username, the code and a new password. Returns the
-- account's next code, or null when the username or code is wrong (the same answer for both). Wrong
-- codes return instead of raising, so the attempt stays counted: 10 an hour and 30 a day per account.
create or replace function public.reset_password_with_code(p_username text, p_code text, p_password text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  target uuid;
  stored bytea;
  code text := public.normalize_recovery_code(p_code);
begin
  if not public.password_acceptable(p_password) then
    raise exception 'weak_password' using errcode = 'P0001';
  end if;
  select p.id into target from public.profiles p where p.username = lower(ltrim(trim(p_username), '@'));
  if target is null then
    return null;
  end if;
  perform public.check_rate_for(target, 'recovery', 10, 30);
  select r.code_hash into stored from public.recovery_codes r where r.user_id = target for update;
  if stored is null or char_length(code) <> 20 or stored <> sha256(convert_to(code, 'UTF8')) then
    return null;
  end if;
  -- Supabase Auth stores bcrypt hashes in this column; cost 10 is what it uses itself.
  update auth.users
    set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf', 10)), updated_at = now()
    where id = target;
  -- Every device signs in again. (Access tokens already issued last until they expire, an hour at most.)
  delete from auth.refresh_tokens where user_id = target::text;
  delete from auth.sessions where user_id = target;
  return public.new_recovery_code(target);
end;
$$;

revoke execute on function public.reset_password_with_code(text, text, text) from public;
grant execute on function public.reset_password_with_code(text, text, text) to anon, authenticated;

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

-- Add friend: finds one profile by its exact username, so nobody can list the others. Lookups count
-- towards a limit, so usernames can't be guessed in bulk either.
create or replace function public.find_profile(p_username text)
returns table (id uuid, username text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.check_rate('lookup', 30, 100);
  return query
    select p.id, p.username from public.profiles p where p.username = lower(trim(p_username)) limit 1;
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

-- Only the status can change on update; the two ids are fixed once sent.
revoke update on public.friendships from anon, authenticated;
grant update (status) on public.friendships to authenticated;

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

-- Hardening ------------------------------------------------------------------
-- Supabase grants every table to anon too. Signed-out callers never need these, so take the grants
-- away and RLS isn't the only wall if a policy is ever loosened by mistake.
revoke all on public.profiles, public.friendships, public.posts, public.recovery_codes from anon;
