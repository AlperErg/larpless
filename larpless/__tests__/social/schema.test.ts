/**
 * @jest-environment node
 */
/// <reference types="node" />
/**
 * Row-level security in supabase/schema.sql, run in real Postgres (PGlite, see test/pglite.ts).
 * test/fakeSupabase.ts can't enforce any of this, so these are the only checks that friends-only
 * posts, one-way friend requests and the stats-only post table actually hold in the database.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { postPayload } from '../../src/social/api';
import { fixtureSummary } from '../../src/fixtures/data';
import { startTestPostgres } from '../../test/pglite';
import type { TestPostgres } from '../../test/pglite';

const SCHEMA = readFileSync(join(__dirname, '../../supabase/schema.sql'), 'utf8');

// The parts of a Supabase project that schema.sql relies on: the two API roles, auth.users and the
// session tables a password reset clears, the extensions schema (pgcrypto), auth.uid() (reads the
// JWT subject the API sets per request) and the default table grants (Supabase grants everything
// to anon/authenticated and leaves the filtering to RLS).
const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create schema auth;
  grant usage on schema auth to anon, authenticated;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    raw_user_meta_data jsonb not null default '{}'::jsonb,
    encrypted_password text,
    updated_at timestamptz
  );
  create table auth.sessions (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade
  );
  create table auth.refresh_tokens (
    id bigserial primary key,
    user_id varchar(255),
    session_id uuid references auth.sessions (id) on delete cascade
  );
  create schema extensions;
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema public to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
`;

type User = 'alice' | 'bob' | 'carol';
type Who = User | 'anon';

let db: TestPostgres;
const ids = {} as Record<User, string>;

/** Runs one statement the way the Supabase API would for this caller (role + JWT subject), in its own transaction. */
function as<T = Record<string, unknown>>(who: Who, sql: string, params: unknown[] = []) {
  return who === 'anon' ? db.as<T>('anon', null, sql, params) : db.as<T>('authenticated', ids[who], sql, params);
}

function insertAs(who: Who, table: string, row: Record<string, unknown>) {
  const cols = Object.keys(row);
  const sql = `insert into public.${table} (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`;
  return as(who, sql, cols.map((c) => row[c]));
}

const changed = async (p: Promise<{ affectedRows: number }>) => (await p).affectedRows;

async function signUp(username: string): Promise<string> {
  const res = await db.query<{ id: string }>('insert into auth.users (raw_user_meta_data) values ($1) returning id', [{ username }]);
  return res.rows[0].id;
}

/** Seeded as the service role (bypasses RLS), so each test starts from a known state. */
async function seedFriendship(a: User, b: User, status: 'pending' | 'accepted'): Promise<string> {
  const res = await db.query<{ id: string }>(
    'insert into public.friendships (requester_id, addressee_id, status) values ($1, $2, $3) returning id',
    [ids[a], ids[b], status],
  );
  return res.rows[0].id;
}

function postRow(user: User, sessionId = 'sess_1') {
  return {
    user_id: ids[user],
    local_session_id: sessionId,
    total_s: 3000,
    focus_pct: 80,
    started_at: '2026-10-01T09:00:00Z',
  };
}

async function seedPost(user: User, sessionId = 'sess_1') {
  const row = postRow(user, sessionId);
  await db.query(
    'insert into public.posts (user_id, local_session_id, total_s, focus_pct, started_at) values ($1, $2, $3, $4, $5)',
    Object.values(row),
  );
}

const visiblePostAuthors = async (who: Who) =>
  (await as<{ user_id: string }>(who, 'select user_id from public.feed_posts()')).rows.map((r) => r.user_id);

interface CommentRow {
  id: string;
  body: string;
  hidden: boolean;
  username: string | null;
  comment_count: number;
}

const commentsFor = async (who: Who, ...postIds: string[]) =>
  (await as<CommentRow>(who, 'select * from public.recent_post_comments($1::uuid[])', [postIds])).rows;

const reactionsFor = async (who: Who, ...postIds: string[]) =>
  (await as<{ emoji: string }>(who, 'select emoji from public.post_reactions_for($1::uuid[])', [postIds])).rows.map((r) => r.emoji);

beforeAll(async () => {
  db = await startTestPostgres();
  await db.exec(SUPABASE_STUB);
  await db.exec(SCHEMA);
  await db.exec(SCHEMA); // the header promises it's safe to re-run
  ids.alice = await signUp('Alice');
  ids.bob = await signUp('bob');
  ids.carol = await signUp('carol');
}, 60_000);

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec(
    'delete from public.comment_reports; delete from public.post_comments; delete from public.post_reactions; delete from public.posts; delete from public.friendships; delete from public.rate_events; delete from public.recovery_codes; delete from public.recovery_attempts;',
  );
});

const usernamesVisibleTo = async (who: Who) =>
  (
    await as<{ username: string }>(
      who,
      'select p.username from unnest($1::uuid[]) i (id) cross join lateral public.get_profile(i.id) p order by p.username',
      [Object.values(ids)],
    )
  ).rows.map((r) => r.username);

/** The add-friend lookup as the app does it: count it, then find_profile() by exact username. */
const findProfile = async (who: Who, username: string) => {
  await as(who, 'select public.start_lookup($1)', [username]);
  return (await as<{ username: string }>(who, 'select username from public.find_profile($1)', [username])).rows.map((r) => r.username);
};

describe('profiles', () => {
  it('sign-up creates a profile with the lowercased username', async () => {
    const res = await db.query<{ username: string }>('select username from public.profiles where id = $1', [ids.alice]);
    expect(res.rows).toEqual([{ username: 'alice' }]);
  });

  it('sign-up fails outright for a username the app would never send', async () => {
    await expect(signUp('no spaces!')).rejects.toMatchObject({ code: '23514' });
  });

  it('nobody can list every username (#6): you see yourself and people you have a request or friendship with', async () => {
    expect(await usernamesVisibleTo('carol')).toEqual(['carol']);
    await seedFriendship('alice', 'carol', 'pending');
    expect(await usernamesVisibleTo('carol')).toEqual(['alice', 'carol']);
    expect(await usernamesVisibleTo('alice')).toEqual(['alice', 'carol']);
    expect(await usernamesVisibleTo('bob')).toEqual(['bob']);
    await expect(usernamesVisibleTo('anon')).rejects.toMatchObject({ code: '42501' });
    for (const who of ['anon', 'carol'] as const) {
      await expect(as(who, 'select username from public.profiles')).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('find_profile() finds one person by their exact username, case and spaces aside, and nothing else', async () => {
    expect(await findProfile('carol', 'bob')).toEqual(['bob']);
    expect(await findProfile('carol', '  BOB ')).toEqual(['bob']);
    expect(await findProfile('carol', 'bo')).toEqual([]);
    expect(await findProfile('carol', '%')).toEqual([]);
    await expect(as('anon', "select * from public.find_profile('bob')")).rejects.toMatchObject({ code: '42501' });
    await expect(as('anon', "select public.start_lookup('bob')")).rejects.toMatchObject({ code: '42501' });
  });

  it('nobody can create or edit profiles through the API', async () => {
    await expect(insertAs('alice', 'profiles', { id: ids.alice, username: 'alice2' })).rejects.toMatchObject({ code: '42501' });
    await expect(as('alice', "update public.profiles set username = 'alice2'")).rejects.toMatchObject({ code: '42501' });
    await expect(as('alice', 'delete from public.profiles')).rejects.toMatchObject({ code: '42501' });
  });
});

describe('delete_account()', () => {
  it('deletes only the caller, with their profile, friendships and posts', async () => {
    const dave = await signUp('dave');
    await db.query('insert into public.friendships (requester_id, addressee_id, status) values ($1, $2, $3)', [dave, ids.alice, 'accepted']);
    await db.query('insert into public.friendships (requester_id, addressee_id, status) values ($1, $2, $3)', [ids.bob, ids.alice, 'accepted']);
    await db.query(
      'insert into public.posts (user_id, local_session_id, total_s, focus_pct, started_at) values ($1, $2, $3, $4, $5)',
      Object.values({ ...postRow('alice'), user_id: dave }),
    );
    await seedPost('alice');

    await db.as('authenticated', dave, 'select public.delete_account()');

    const left = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows.length;
    expect(await left('select 1 from auth.users where id = $1', [dave])).toBe(0);
    expect(await left('select 1 from public.profiles where id = $1', [dave])).toBe(0);
    expect(await left('select 1 from public.friendships where $1 in (requester_id, addressee_id)', [dave])).toBe(0);
    expect(await left('select 1 from public.posts where user_id = $1', [dave])).toBe(0);
    // Everyone else is untouched.
    expect(await left('select 1 from public.profiles where id in ($1, $2, $3)', [ids.alice, ids.bob, ids.carol])).toBe(3);
    expect(await left('select 1 from public.friendships')).toBe(1);
    expect(await left('select 1 from public.posts where user_id = $1', [ids.alice])).toBe(1);
  });

  it('anonymous callers cannot run it', async () => {
    await expect(as('anon', 'select public.delete_account()')).rejects.toMatchObject({ code: '42501' });
    expect((await db.query('select 1 from public.profiles')).rows.length).toBe(3);
  });
});

describe('friendships', () => {
  it('you can send a pending request as yourself', async () => {
    await insertAs('alice', 'friendships', { requester_id: ids.alice, addressee_id: ids.bob });
    const rows = (await db.query<{ status: string }>('select status from public.friendships')).rows;
    expect(rows).toEqual([{ status: 'pending' }]);
  });

  it('you cannot send a request on someone else’s behalf or skip straight to accepted', async () => {
    await expect(insertAs('alice', 'friendships', { requester_id: ids.bob, addressee_id: ids.carol })).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      insertAs('alice', 'friendships', { requester_id: ids.alice, addressee_id: ids.bob, status: 'accepted' }),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(insertAs('anon', 'friendships', { requester_id: ids.alice, addressee_id: ids.bob })).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('you cannot befriend yourself', async () => {
    await expect(insertAs('alice', 'friendships', { requester_id: ids.alice, addressee_id: ids.alice })).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('one row per pair: a request back the other way is a unique violation (the app reports "already pending")', async () => {
    await seedFriendship('alice', 'bob', 'pending');
    await expect(insertAs('bob', 'friendships', { requester_id: ids.bob, addressee_id: ids.alice })).rejects.toMatchObject({
      code: '23505',
    });
  });

  it('only the two people involved can see a friendship', async () => {
    await seedFriendship('alice', 'bob', 'pending');
    for (const from of ['public.friendships', 'public.list_friendships()']) {
      const count = async (who: Who) => (await as(who, `select id from ${from}`)).rows.length;
      expect(await count('alice')).toBe(1);
      expect(await count('bob')).toBe(1);
      expect(await count('carol')).toBe(0);
      await expect(count('anon')).rejects.toMatchObject({ code: '42501' });
    }
    expect((await as('bob', 'select * from public.list_friendships()')).rows).toEqual([
      expect.objectContaining({
        status: 'pending',
        requester_id: ids.alice,
        addressee_id: ids.bob,
        requester_username: 'alice',
        addressee_username: 'bob',
      }),
    ]);
  });

  it('only the addressee can accept, and only while it is pending', async () => {
    const id = await seedFriendship('alice', 'bob', 'pending');
    const accept = (who: Who) => changed(as(who, "update public.friendships set status = 'accepted' where id = $1", [id]));
    expect(await accept('alice')).toBe(0); // the requester can't accept their own request
    expect(await accept('carol')).toBe(0);
    expect(await accept('bob')).toBe(1);
    expect(await changed(as('bob', "update public.friendships set status = 'pending' where id = $1", [id]))).toBe(0);
    const rows = (await db.query<{ status: string }>('select status from public.friendships')).rows;
    expect(rows).toEqual([{ status: 'accepted' }]);
  });

  it('the server sets created_at, whatever the request says', async () => {
    await insertAs('alice', 'friendships', { requester_id: ids.alice, addressee_id: ids.bob, created_at: '2099-01-01T00:00:00Z' });
    const rows = (await db.query<{ recent: boolean }>("select created_at > now() - interval '1 minute' and created_at <= now() as recent from public.friendships")).rows;
    expect(rows).toEqual([{ recent: true }]);
  });

  it('the two ids are fixed once sent', async () => {
    const id = await seedFriendship('alice', 'bob', 'pending');
    await expect(as('bob', 'update public.friendships set requester_id = $1 where id = $2', [ids.carol, id])).rejects.toMatchObject({
      code: '42501',
    });
    await expect(as('alice', 'update public.friendships set addressee_id = $1 where id = $2', [ids.carol, id])).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('either side can remove it (decline, cancel, unfriend); nobody else can', async () => {
    const pending = await seedFriendship('alice', 'bob', 'pending');
    const accepted = await seedFriendship('carol', 'alice', 'accepted');
    const remove = (who: Who, id: string) => changed(as(who, 'delete from public.friendships where id = $1', [id]));
    expect(await remove('carol', pending)).toBe(0);
    expect(await remove('bob', pending)).toBe(1); // decline
    expect(await remove('bob', accepted)).toBe(0);
    expect(await remove('alice', accepted)).toBe(1); // unfriend
    expect((await db.query('select id from public.friendships')).rows).toEqual([]);
  });
});

describe('are_friends()', () => {
  const areFriends = async (who: Who, a: User, b: User) =>
    (await as<{ ok: boolean }>(who, 'select public.are_friends($1, $2) as ok', [ids[a], ids[b]])).rows[0].ok;

  it('is true for an accepted pair, from either side, and false while pending', async () => {
    await seedFriendship('alice', 'bob', 'accepted');
    await seedFriendship('alice', 'carol', 'pending');
    expect(await areFriends('alice', 'alice', 'bob')).toBe(true);
    expect(await areFriends('bob', 'bob', 'alice')).toBe(true);
    expect(await areFriends('alice', 'alice', 'carol')).toBe(false);
  });

  it('does not reveal other people’s friendships (security invoker)', async () => {
    await seedFriendship('alice', 'bob', 'accepted');
    expect(await areFriends('carol', 'alice', 'bob')).toBe(false);
    await expect(areFriends('anon', 'alice', 'bob')).rejects.toMatchObject({ code: '42501' });
  });
});

describe('posts', () => {
  it('you see your own posts and your accepted friends’ posts, nobody else’s', async () => {
    await seedFriendship('alice', 'bob', 'accepted');
    await seedPost('alice');
    expect(await visiblePostAuthors('alice')).toEqual([ids.alice]);
    expect(await visiblePostAuthors('bob')).toEqual([ids.alice]);
    expect(await visiblePostAuthors('carol')).toEqual([]);
    await expect(visiblePostAuthors('anon')).rejects.toMatchObject({ code: '42501' });
  });

  it('a pending request does not unlock posts in either direction', async () => {
    await seedFriendship('alice', 'bob', 'pending');
    await seedPost('alice');
    await seedPost('bob');
    expect(await visiblePostAuthors('alice')).toEqual([ids.alice]);
    expect(await visiblePostAuthors('bob')).toEqual([ids.bob]);
  });

  it('unfriending hides their posts again', async () => {
    const id = await seedFriendship('alice', 'bob', 'accepted');
    await seedPost('alice');
    expect(await visiblePostAuthors('bob')).toEqual([ids.alice]);
    await as('bob', 'delete from public.friendships where id = $1', [id]);
    expect(await visiblePostAuthors('bob')).toEqual([]);
  });

  it('the feed query gets the author’s username for a friend’s post', async () => {
    await seedFriendship('alice', 'bob', 'accepted');
    await seedPost('alice');
    const res = await as<{ username: string }>('bob', 'select username from public.feed_posts()');
    expect(res.rows).toEqual([{ username: 'alice' }]);
  });

  it('accepts the exact payload the app publishes', async () => {
    const payload = postPayload(ids.alice, {
      summary: fixtureSummary,
      focusPct: fixtureSummary.focusPct,
      streak: 5,
      breakdown: [{ key: 'm', label: 'Maths', color: 'blue', seconds: 1200.4, pct: 60 }],
      caption: '  deep work  ',
    });
    await insertAs('alice', 'posts', payload);
    const row = (await db.query<Record<string, unknown>>('select * from public.posts')).rows[0];
    expect(row).toMatchObject({ user_id: ids.alice, local_session_id: fixtureSummary.id, caption: 'deep work', streak: 5 });
    expect(row.breakdown).toEqual([{ label: 'Maths', color: 'blue', seconds: 1200, pct: 60 }]);
  });

  it('posting the same session twice is a unique violation (the app treats it as already posted)', async () => {
    await insertAs('alice', 'posts', postRow('alice'));
    await expect(insertAs('alice', 'posts', postRow('alice'))).rejects.toMatchObject({ code: '23505' });
  });

  it('you can only post as yourself and only delete your own posts; nobody can edit one', async () => {
    await expect(insertAs('alice', 'posts', postRow('bob'))).rejects.toMatchObject({ code: '42501' });
    await expect(insertAs('anon', 'posts', postRow('alice'))).rejects.toMatchObject({ code: '42501' });

    await seedFriendship('alice', 'bob', 'accepted');
    await seedPost('alice');
    expect(await changed(as('bob', 'delete from public.posts where user_id = $1', [ids.alice]))).toBe(0);
    await expect(as('alice', 'update public.posts set focus_pct = 100 where user_id = $1', [ids.alice])).rejects.toMatchObject({ code: '42501' });
    // As the app deletes one: by author and local session id.
    expect(await changed(as('alice', "delete from public.posts where user_id = $1 and local_session_id = 'sess_1'", [ids.alice]))).toBe(1);
  });

  it('feed_posts() is newest first, for one person or everyone, and get_post() reads one', async () => {
    await seedFriendship('alice', 'bob', 'accepted');
    await seedPost('alice', 'old');
    await seedPost('bob', 'mid');
    await seedPost('alice', 'new');
    await seedPost('carol', 'hers');
    await db.exec(`
      update public.posts set created_at = now() - interval '3 hours' where local_session_id = 'old';
      update public.posts set created_at = now() - interval '2 hours' where local_session_id = 'mid';
      update public.posts set created_at = now() - interval '1 hour' where local_session_id = 'new';`);
    const sessions = async (who: Who, sql: string, params: unknown[] = []) =>
      (await as<{ s: string }>(who, `select local_session_id as s from ${sql}`, params)).rows.map((r) => r.s);
    expect(await sessions('bob', 'public.feed_posts()')).toEqual(['new', 'mid', 'old']);
    expect(await sessions('bob', 'public.feed_posts(p_limit => 2)')).toEqual(['new', 'mid']);
    expect(await sessions('bob', 'public.feed_posts($1)', [ids.alice])).toEqual(['new', 'old']);
    expect(await sessions('bob', 'public.feed_posts($1)', [ids.carol])).toEqual([]);
    const post = (await db.query<{ id: string }>("select id from public.posts where local_session_id = 'new'")).rows[0].id;
    expect(await sessions('bob', 'public.get_post($1)', [post])).toEqual(['new']);
    expect(await sessions('carol', 'public.get_post($1)', [post])).toEqual([]);
  });

  it('never sends more than 50 posts, whatever limit is asked for', async () => {
    await db.query(
      "insert into public.posts (user_id, local_session_id, total_s, focus_pct, started_at) select $1, 's' || g, 1, 1, now() from generate_series(1, 60) g",
      [ids.alice],
    );
    for (const [limit, rows] of [[1_000_000, 50], [null, 50], [-5, 1]] as const) {
      expect((await as('alice', 'select id from public.feed_posts(null, $1)', [limit])).rows).toHaveLength(rows);
    }
  });

  it('rejects out-of-range stats, long captions and a malformed breakdown', async () => {
    const bad: Record<string, unknown>[] = [
      { focus_pct: 101 },
      { focus_pct: -1 },
      { total_s: -5 },
      { pomodoros: -1 },
      { streak: -1 },
      { caption: 'x'.repeat(281) },
      { breakdown: { label: 'Maths' } },
      { breakdown: [{ label: 'Maths', color: 'nope', seconds: 30, pct: 50 }] },
      { breakdown: [{ label: { x: 1 }, color: 'blue', seconds: 30, pct: 50 }] },
      { breakdown: [{ label: 'Maths', color: 'blue', seconds: '30', pct: 50 }] },
      { breakdown: [{ label: 'Maths', color: 'blue', seconds: 30 }] },
      { breakdown: ['Maths'] },
      { breakdown: Array.from({ length: 21 }, (_, i) => ({ label: `S${i}`, color: 'blue', seconds: 1, pct: 1 })) },
    ];
    for (const patch of bad) {
      await expect(insertAs('alice', 'posts', { ...postRow('alice'), ...patch })).rejects.toMatchObject({ code: '23514' });
    }
  });

  it('caps every field a client can make large, so one account cannot fill the database', async () => {
    const entry = { label: 'Maths', color: 'blue', seconds: 30, pct: 50 };
    const bad: Record<string, unknown>[] = [
      { local_session_id: 's'.repeat(65) },
      { total_s: 604801 },
      { pomodoros: 1001 },
      { streak: 100001 },
      { breakdown: [{ ...entry, label: 'x'.repeat(101) }] },
      { breakdown: [{ ...entry, junk: 'y'.repeat(20_000) }] }, // extra keys count towards the size cap
      { breakdown: [{ ...entry, seconds: -1 }] },
      { breakdown: [{ ...entry, seconds: 604801 }] },
      { breakdown: [{ ...entry, seconds: 1e300 }] },
      { breakdown: [{ ...entry, pct: 100.5 }] },
      { breakdown: [{ ...entry, pct: -1 }] },
    ];
    for (const patch of bad) {
      await expect(insertAs('alice', 'posts', { ...postRow('alice'), ...patch })).rejects.toMatchObject({ code: '23514' });
    }
    // The limits themselves are fine; labels count characters, not bytes.
    await insertAs('alice', 'posts', {
      ...postRow('alice'),
      local_session_id: 's'.repeat(64),
      total_s: 604800,
      pomodoros: 1000,
      streak: 100000,
      breakdown: Array.from({ length: 20 }, () => ({ ...entry, label: '📐'.repeat(100), seconds: 604800, pct: 100 })),
    });
  });

  it('accepts the app’s payload for a subject name longer than the server allows', async () => {
    const payload = postPayload(ids.alice, {
      summary: fixtureSummary,
      focusPct: 50,
      streak: 1,
      breakdown: [{ key: 'm', label: '📐'.repeat(150), color: 'blue', seconds: 60, pct: 100.0000001 }],
      caption: '',
    });
    await insertAs('alice', 'posts', payload);
  });

  it('the server sets created_at, so nobody can pin a post to the top of the feed', async () => {
    await insertAs('alice', 'posts', { ...postRow('alice'), created_at: '2099-01-01T00:00:00Z' });
    const rows = (await db.query<{ recent: boolean }>("select created_at > now() - interval '1 minute' and created_at <= now() as recent from public.posts")).rows;
    expect(rows).toEqual([{ recent: true }]);
  });

  it('privacy: the table holds stats only (adding a column here should be a deliberate decision)', async () => {
    const res = await db.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'posts' order by column_name",
    );
    expect(res.rows.map((r) => r.column_name)).toEqual([
      'breakdown',
      'caption',
      'created_at',
      'focus_pct',
      'id',
      'local_session_id',
      'pomodoros',
      'started_at',
      'streak',
      'total_s',
      'user_id',
    ]);
  });
});

describe('reactions and comments (#108)', () => {
  async function postId(user: User, sessionId = 'sess_1') {
    const res = await db.query<{ id: string }>('select id from public.posts where user_id = $1 and local_session_id = $2', [ids[user], sessionId]);
    return res.rows[0].id;
  }

  it('friends can react and comment; strangers cannot see or write either', async () => {
    await seedFriendship('alice', 'bob', 'accepted');
    await seedPost('alice');
    const id = await postId('alice');
    await insertAs('bob', 'post_reactions', { post_id: id, user_id: ids.bob, emoji: '🔥' });
    await insertAs('bob', 'post_comments', { post_id: id, user_id: ids.bob, body: 'Nice work' });
    expect(await reactionsFor('alice', id)).toEqual(['🔥']);
    expect(await commentsFor('alice', id)).toEqual([expect.objectContaining({ body: 'Nice work', username: 'bob', comment_count: 1 })]);
    expect(await reactionsFor('carol', id)).toEqual([]);
    expect(await commentsFor('carol', id)).toEqual([]);
    await expect(reactionsFor('anon', id)).rejects.toMatchObject({ code: '42501' });
    await expect(commentsFor('anon', id)).rejects.toMatchObject({ code: '42501' });
    await expect(insertAs('carol', 'post_reactions', { post_id: id, user_id: ids.carol, emoji: '👍' })).rejects.toMatchObject({ code: '42501' });
    await expect(insertAs('carol', 'post_comments', { post_id: id, user_id: ids.carol, body: 'Hi' })).rejects.toMatchObject({ code: '42501' });
  });

  it('lets you change only the emoji of your reaction', async () => {
    await seedPost('alice');
    const id = await postId('alice');
    await insertAs('alice', 'post_reactions', { post_id: id, user_id: ids.alice, emoji: '🔥' });
    await as('alice', "update public.post_reactions set emoji = '👍' where post_id = $1 and user_id = $2", [id, ids.alice]);
    expect(await reactionsFor('alice', id)).toEqual(['👍']);
    await expect(as('alice', 'update public.post_reactions set user_id = user_id')).rejects.toMatchObject({ code: '42501' });
    expect(await changed(as('alice', 'delete from public.post_reactions where post_id = $1 and user_id = $2', [id, ids.alice]))).toBe(1);
  });

  it('you cannot change or remove someone else’s reaction, even on your own post', async () => {
    await seedFriendship('alice', 'bob', 'accepted');
    await seedPost('alice');
    const id = await postId('alice');
    await insertAs('bob', 'post_reactions', { post_id: id, user_id: ids.bob, emoji: '🔥' });
    expect(await changed(as('alice', "update public.post_reactions set emoji = '👍' where post_id = $1", [id]))).toBe(0);
    expect(await changed(as('alice', 'delete from public.post_reactions where post_id = $1', [id]))).toBe(0);
  });

  it('a comment can be deleted by its author or the post’s owner, nobody else', async () => {
    await seedFriendship('alice', 'bob', 'accepted');
    await seedFriendship('alice', 'carol', 'accepted');
    await seedPost('alice');
    const pid = await postId('alice');
    const add = async (body: string) => {
      await insertAs('bob', 'post_comments', { post_id: pid, user_id: ids.bob, body });
      return (await db.query<{ id: string }>('select id from public.post_comments where body = $1', [body])).rows[0].id;
    };
    const remove = (who: Who, id: string) => changed(as(who, 'delete from public.post_comments where id = $1', [id]));
    const first = await add('First');
    const second = await add('Second');
    expect(await remove('carol', first)).toBe(0); // can see it, but it isn't theirs
    expect(await remove('bob', first)).toBe(1);
    expect(await remove('alice', second)).toBe(1);
  });

  it('shows no username for a commenter you have no connection to', async () => {
    await seedFriendship('alice', 'bob', 'accepted');
    await seedFriendship('alice', 'carol', 'accepted');
    await seedPost('alice');
    const pid = await postId('alice');
    await insertAs('bob', 'post_comments', { post_id: pid, user_id: ids.bob, body: 'Hi' });
    expect((await commentsFor('alice', pid))[0].username).toBe('bob');
    expect((await commentsFor('carol', pid))[0]).toMatchObject({ body: 'Hi', username: null });
  });

  it('reads at most 50 posts’ reactions and comments per request', async () => {
    await seedPost('alice');
    const pid = await postId('alice');
    await insertAs('alice', 'post_reactions', { post_id: pid, user_id: ids.alice, emoji: '🔥' });
    await insertAs('alice', 'post_comments', { post_id: pid, user_id: ids.alice, body: 'Hi' });
    const filler = Array<string>(50).fill('00000000-0000-0000-0000-000000000000');
    expect(await reactionsFor('alice', ...filler.slice(1), pid)).toHaveLength(1);
    expect(await reactionsFor('alice', ...filler, pid)).toEqual([]);
    expect(await commentsFor('alice', ...filler.slice(1), pid)).toHaveLength(1);
    expect(await commentsFor('alice', ...filler, pid)).toEqual([]);
  });

  it('refuses a blocked comment, a link, and reacting as someone else', async () => {
    await seedPost('alice');
    const id = await postId('alice');
    await expect(insertAs('alice', 'post_comments', { post_id: id, user_id: ids.alice, body: 'see https://spam.test' })).rejects.toMatchObject({
      code: '23514',
    });
    await expect(insertAs('alice', 'post_comments', { post_id: id, user_id: ids.alice, body: 'please kys' })).rejects.toMatchObject({ code: '23514' });
    await expect(insertAs('alice', 'post_reactions', { post_id: id, user_id: ids.bob, emoji: '👍' })).rejects.toMatchObject({ code: '42501' });
  });

  it('hides a comment after three reports, and keeps the reports private', async () => {
    await seedFriendship('alice', 'bob', 'accepted');
    await seedFriendship('alice', 'carol', 'accepted');
    await seedPost('alice');
    const pid = await postId('alice');
    await insertAs('alice', 'post_comments', { post_id: pid, user_id: ids.alice, body: 'Hello friends' });
    const cid = (await db.query<{ id: string }>('select id from public.post_comments')).rows[0].id;
    await expect(insertAs('alice', 'comment_reports', { comment_id: cid, reporter_id: ids.alice })).rejects.toMatchObject({
      message: expect.stringContaining('cannot report your own comment'),
    });
    await insertAs('bob', 'comment_reports', { comment_id: cid, reporter_id: ids.bob });
    await insertAs('carol', 'comment_reports', { comment_id: cid, reporter_id: ids.carol });
    expect((await commentsFor('bob', pid)).map((c) => c.body)).toEqual(['Hello friends']);
    // A third reporter: bob already reported, so seed a third friend.
    const dave = await signUp('dave_r');
    await db.query('insert into public.friendships (requester_id, addressee_id, status) values ($1, $2, $3)', [ids.alice, dave, 'accepted']);
    await db.as('authenticated', dave, 'insert into public.comment_reports (comment_id, reporter_id) values ($1, $2)', [cid, dave]);
    expect(await commentsFor('bob', pid)).toEqual([]);
    expect(await commentsFor('alice', pid)).toEqual([expect.objectContaining({ hidden: true })]);
    await expect(as('bob', 'select * from public.comment_reports')).rejects.toMatchObject({ code: '42501' });
    await db.query('delete from auth.users where id = $1', [dave]);
  });

  it('returns only the 10 newest comments, and refuses a 21st', async () => {
    await seedFriendship('alice', 'bob', 'accepted');
    await seedPost('alice');
    const pid = await postId('alice');
    for (let i = 1; i <= 20; i++) {
      await insertAs('alice', 'post_comments', { post_id: pid, user_id: ids.alice, body: `Comment ${i}` });
    }
    await expect(insertAs('bob', 'post_comments', { post_id: pid, user_id: ids.bob, body: 'One too many' })).rejects.toMatchObject({
      message: expect.stringContaining('comment_limit'),
    });
    // Comments made within one tick of the test database's clock would tie, so space them out.
    await db.exec("update public.post_comments set created_at = now() - interval '1 hour' + make_interval(mins => substr(body, 9)::int)");
    const recent = await commentsFor('bob', pid);
    expect(recent.map((r) => r.body)).toEqual(Array.from({ length: 10 }, (_, i) => `Comment ${i + 11}`));
    expect(recent.every((r) => r.comment_count === 20)).toBe(true);
    expect(await commentsFor('carol', pid)).toEqual([]);
  });
});

describe('rate limits (#7)', () => {
  const rateError = (kind: string) => expect.objectContaining({ message: expect.stringContaining(`rate_limit:${kind}`) });

  async function logEvents(who: User, kind: string, count: number, minutesAgo = 0) {
    await db.query(
      `insert into public.rate_events (user_id, kind, at) select $1, $2, now() - make_interval(mins => $3) from generate_series(1, $4)`,
      [ids[who], kind, minutesAgo, count],
    );
  }

  it('allows 20 friend requests an hour, and counts a cancelled request', async () => {
    await logEvents('alice', 'friend_request', 18);
    await insertAs('alice', 'friendships', { requester_id: ids.alice, addressee_id: ids.bob });
    await as('alice', 'delete from public.friendships where requester_id = $1', [ids.alice]);
    await insertAs('alice', 'friendships', { requester_id: ids.alice, addressee_id: ids.bob });
    await as('alice', 'delete from public.friendships where requester_id = $1', [ids.alice]);
    await expect(insertAs('alice', 'friendships', { requester_id: ids.alice, addressee_id: ids.bob })).rejects.toEqual(rateError('friend_request'));
    // Only alice is limited.
    await insertAs('bob', 'friendships', { requester_id: ids.bob, addressee_id: ids.carol });
  });

  it('allows 50 friend requests a day', async () => {
    await logEvents('alice', 'friend_request', 50, 120);
    await expect(insertAs('alice', 'friendships', { requester_id: ids.alice, addressee_id: ids.bob })).rejects.toEqual(rateError('friend_request'));
  });

  it('forgets events older than a day', async () => {
    await logEvents('alice', 'friend_request', 50, 25 * 60);
    await insertAs('alice', 'friendships', { requester_id: ids.alice, addressee_id: ids.bob });
    const left = await db.query<{ n: number }>('select count(*)::int as n from public.rate_events where user_id = $1', [ids.alice]);
    expect(left.rows).toEqual([{ n: 1 }]);
  });

  it('allows 10 posts an hour and 30 a day', async () => {
    await logEvents('alice', 'post', 9);
    await insertAs('alice', 'posts', postRow('alice', 'sess_a'));
    await expect(insertAs('alice', 'posts', postRow('alice', 'sess_b'))).rejects.toEqual(rateError('post'));
    await logEvents('bob', 'post', 30, 120);
    await expect(insertAs('bob', 'posts', postRow('bob', 'sess_c'))).rejects.toEqual(rateError('post'));
  });

  it('a rejected post does not count (the event rolls back with it)', async () => {
    await insertAs('alice', 'posts', postRow('alice', 'sess_dup'));
    await expect(insertAs('alice', 'posts', postRow('alice', 'sess_dup'))).rejects.toMatchObject({ code: '23505' });
    const n = await db.query<{ n: number }>("select count(*)::int as n from public.rate_events where kind = 'post'");
    expect(n.rows).toEqual([{ n: 1 }]);
  });

  it('allows 30 username lookups an hour, so usernames cannot be guessed in bulk', async () => {
    await logEvents('carol', 'lookup', 29);
    expect(await findProfile('carol', 'bob')).toEqual(['bob']);
    await expect(findProfile('carol', 'alice')).rejects.toEqual(rateError('lookup'));
  });

  it('answers a lookup only once it is on record, so a request made to fail cannot hide it', async () => {
    const find = (sql: string, name = 'bob') => as('carol', sql, [name]);
    // The attack: PostgREST lets a caller cast a column, so the error names the user and the count rolls back.
    const cast = 'select id, cast(username as integer) from public.find_profile($1)';
    await expect(find(cast)).rejects.toMatchObject({ message: 'Update LarpLess to add friends.' });
    // Counted first, the same trick works once per counted lookup and no more.
    await find('select public.start_lookup($1)');
    await expect(find(cast)).rejects.toMatchObject({ message: expect.stringContaining('"bob"') });
    const counted = await db.query<{ n: number }>("select count(*)::int as n from public.rate_events where kind = 'lookup'");
    expect(counted.rows).toEqual([{ n: 1 }]);
    // A record covers one username, one person and ten minutes, and doesn't say who was looked up.
    await expect(find('select * from public.find_profile($1)', 'alice')).rejects.toMatchObject({ code: 'P0001' });
    await expect(as('alice', "select * from public.find_profile('bob')")).rejects.toMatchObject({ code: 'P0001' });
    const kept = await db.query<{ d: string }>("select encode(detail, 'escape') as d from public.rate_events");
    expect(kept.rows[0].d).not.toContain('bob');
    await db.query("update public.rate_events set at = now() - interval '11 minutes'");
    await expect(find('select * from public.find_profile($1)')).rejects.toMatchObject({ code: 'P0001' });
  });

  it('the log is private, and the dashboard or service role is never limited', async () => {
    await logEvents('alice', 'friend_request', 50);
    expect((await as('alice', 'select * from public.rate_events').catch((e: { code: string }) => e.code))).toBe('42501');
    await expect(insertAs('alice', 'rate_events', { user_id: ids.alice, kind: 'post' })).rejects.toMatchObject({ code: '42501' });
    await expect(as('alice', 'select public.check_rate($1, 1, 1)', ['post'])).rejects.toMatchObject({ code: '42501' });
    await seedFriendship('alice', 'bob', 'pending');
  });
});

describe('account recovery', () => {
  const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/;
  const WRONG = 'AAAAA-AAAAA-AAAAA-AAAAA';

  const createCode = async (who: User) => (await as<{ code: string }>(who, 'select public.create_recovery_code() as code')).rows[0].code;

  /** Step one of a reset: the one-time password, or null. */
  const redeem = async (who: Who, username: string, code: string) =>
    (await as<{ pw: string | null }>(who, 'select public.redeem_recovery_code($1, $2) as pw', [username, code])).rows[0].pw;

  /** The same code with its last character changed: right first group, wrong code. */
  const tail = (code: string) => code.slice(0, -1) + (code.endsWith('0') ? '1' : '0');

  const passwordIs = async (user: User, password: string) =>
    (
      await db.query<{ ok: boolean }>(
        'select coalesce(encrypted_password = extensions.crypt($2, encrypted_password), false) as ok from auth.users where id = $1',
        [ids[user], password],
      )
    ).rows[0].ok;

  beforeEach(async () => {
    await db.query('update auth.users set encrypted_password = null');
  });

  it('makes a code for the caller, shows it once and stores only its hashes', async () => {
    const code = await createCode('alice');
    expect(code).toMatch(CODE_RE);
    const stored = await db.query<{ user_id: string; hash: string; prefix: string }>(
      "select user_id, encode(code_hash, 'hex') as hash, encode(prefix_hash, 'hex') as prefix from public.recovery_codes",
    );
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0].user_id).toBe(ids.alice);
    expect(stored.rows[0].hash).not.toContain(code.replace(/-/g, ''));
    expect(stored.rows[0].prefix).toMatch(/^[0-9a-f]{64}$/);
    const made = await as<{ at: string | null }>('alice', 'select public.recovery_code_created_at() as at');
    expect(made.rows[0].at).not.toBeNull();
    const none = await as<{ at: string | null }>('bob', 'select public.recovery_code_created_at() as at');
    expect(none.rows[0].at).toBeNull();
  });

  it('a new code replaces the old one', async () => {
    const first = await createCode('alice');
    const second = await createCode('alice');
    expect(second).not.toBe(first);
    expect(await redeem('anon', 'alice', first)).toBeNull();
    expect(await redeem('anon', 'alice', second)).toEqual(expect.any(String));
  });

  it('signed out, the code signs every device out and sets a one-time password; the new one is left to Auth', async () => {
    const code = await createCode('alice');
    await db.query("update auth.users set encrypted_password = extensions.crypt('Old-password1', extensions.gen_salt('bf', 4)) where id = $1", [ids.alice]);
    for (const user of ['alice', 'bob'] as const) {
      const s = await db.query<{ id: string }>('insert into auth.sessions (user_id) values ($1) returning id', [ids[user]]);
      await db.query('insert into auth.refresh_tokens (user_id, session_id) values ($1, $2), ($1, null)', [ids[user], s.rows[0].id]);
    }

    const oneTime = await redeem('anon', 'alice', code);

    expect(oneTime).toMatch(/^[A-Za-z0-9+/]{40}$/);
    expect(await passwordIs('alice', oneTime!)).toBe(true);
    expect(await passwordIs('alice', 'Old-password1')).toBe(false);
    const hash = await db.query<{ h: string }>('select encrypted_password as h from auth.users where id = $1', [ids.alice]);
    expect(hash.rows[0].h).toMatch(/^\$2a\$10\$/); // bcrypt, as Supabase Auth checks it
    const left = await db.query<{ user_id: string }>(
      'select user_id::text from auth.sessions union all select user_id from auth.refresh_tokens order by 1',
    );
    expect(left.rows.map((r) => r.user_id)).toEqual([ids.bob, ids.bob, ids.bob]); // bob keeps their session and both tokens
    // The code keeps working until the app, signed in, makes the next one.
    const again = await redeem('anon', 'alice', code);
    expect(again).not.toBe(oneTime);
    const next = await createCode('alice');
    expect(await redeem('anon', 'alice', code)).toBeNull();
    expect(await redeem('anon', 'alice', next)).toEqual(expect.any(String));
  });

  it('no longer takes a password itself, so the rules stay with Supabase Auth', async () => {
    const fns = await db.query<{ name: string }>(
      "select proname as name from pg_proc where pronamespace = 'public'::regnamespace and proname in ('reset_password_with_code', 'password_acceptable', 'check_rate_for')",
    );
    expect(fns.rows).toEqual([]);
  });

  it('reads the code and username the way people type them', async () => {
    const code = await createCode('alice');
    const typed = ` ${code.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o').replace(/1/g, 'l')} `;
    expect(await redeem('anon', ' @Alice ', typed)).toEqual(expect.any(String));
  });

  it('a wrong code, a wrong username or no code at all gets the same null, and nothing changes', async () => {
    const code = await createCode('alice');
    expect(await redeem('anon', 'alice', WRONG)).toBeNull();
    expect(await redeem('anon', 'alice', tail(code))).toBeNull();
    expect(await redeem('anon', 'alice', code.slice(0, -1))).toBeNull();
    expect(await redeem('anon', 'bob', code)).toBeNull(); // bob has no code
    expect(await redeem('anon', 'nobody_here', code)).toBeNull();
    expect(await redeem('anon', 'not a username!', code)).toBeNull();
    expect(await redeem('anon', 'alice', '')).toBeNull();
    const pw = await db.query<{ n: number }>('select count(*)::int as n from auth.users where encrypted_password is not null');
    expect(pw.rows[0].n).toBe(0);
  });

  it("strangers' wrong guesses can't use up the owner's tries", async () => {
    const code = await createCode('alice');
    for (let i = 0; i < 20; i++) expect(await redeem('anon', 'alice', WRONG)).toBeNull();
    // Misses have their own limit…
    await expect(redeem('anon', 'alice', WRONG)).rejects.toMatchObject({ message: expect.stringContaining('rate_limit:recovery') });
    // …which the owner, whose first group matches, never meets.
    expect(await redeem('anon', 'alice', code)).toEqual(expect.any(String));
  });

  it('allows the owner 10 tries an hour once the first group matches, wrong ones included', async () => {
    const code = await createCode('alice');
    for (let i = 0; i < 10; i++) expect(await redeem('anon', 'alice', tail(code))).toBeNull();
    await expect(redeem('anon', 'alice', code)).rejects.toMatchObject({ message: expect.stringContaining('rate_limit:recovery') });
    // Only alice's username is limited.
    expect(await redeem('anon', 'bob', WRONG)).toBeNull();
  });

  it('caps wrong codes over all usernames, so made-up ones cannot fill the database; owners still get in', async () => {
    const code = await createCode('alice');
    await db.query("insert into public.recovery_attempts (name_hash, kind) select sha256(g::text::bytea), 'miss' from generate_series(1, 999) g");
    expect(await redeem('anon', 'made_up_1', WRONG)).toBeNull();
    for (const name of ['made_up_2', 'bob']) {
      await expect(redeem('anon', name, WRONG)).rejects.toMatchObject({ message: 'rate_limit:recovery_all' });
    }
    const n = await db.query<{ n: number }>('select count(*)::int as n from public.recovery_attempts');
    expect(n.rows).toEqual([{ n: 1000 }]);
    expect(await redeem('anon', 'alice', code)).toEqual(expect.any(String));
    await db.query("update public.recovery_attempts set at = now() - interval '61 minutes'");
    expect(await redeem('anon', 'made_up_3', WRONG)).toBeNull();
  });

  it('turns away oversized input before working on it or storing anything', async () => {
    const code = await createCode('alice');
    expect(await redeem('anon', 'alice', code + ' '.repeat(200))).toBeNull(); // right code, so only the size refuses it
    expect(await redeem('anon', 'alice' + ' '.repeat(200), code)).toBeNull();
    expect(await redeem('anon', 'alice', 'a-'.repeat(500_000))).toBeNull();
    expect((await db.query('select 1 from public.recovery_attempts')).rows).toEqual([]);
  });

  it("answers the same for a username with no account, so resets don't show which ones exist", async () => {
    await createCode('alice');
    const answers = async (username: string) => {
      const out: string[] = [];
      for (let i = 0; i < 22; i++) {
        out.push(await redeem('anon', username, WRONG).then(String, (e: Error) => e.message));
      }
      return out;
    };
    const real = await answers('alice');
    expect(real.slice(0, 20)).toEqual(Array(20).fill('null'));
    expect(real.slice(20)).toEqual(['rate_limit:recovery', 'rate_limit:recovery']);
    expect(await answers('nobody_here')).toEqual(real);
    // Attempts are kept by username hash, never by account or as typed.
    const kept = await db.query<{ hash: string }>("select distinct encode(name_hash, 'hex') as hash from public.recovery_attempts");
    expect(kept.rows).toHaveLength(2);
    expect(kept.rows.map((r) => r.hash).join()).not.toMatch(/alice|nobody/);
  });

  it('a code made before the first-group check existed still works, under the strict limit', async () => {
    const code = await createCode('alice');
    await db.query('update public.recovery_codes set prefix_hash = null');
    for (let i = 0; i < 10; i++) expect(await redeem('anon', 'alice', WRONG)).toBeNull();
    await expect(redeem('anon', 'alice', code)).rejects.toMatchObject({ message: expect.stringContaining('rate_limit:recovery') });
    await db.query('delete from public.recovery_attempts');
    expect(await redeem('anon', 'alice', code)).toEqual(expect.any(String));
  });

  it('nobody can make a code for someone else through the API, or make one while signed out', async () => {
    await expect(as('anon', 'select public.create_recovery_code()')).rejects.toMatchObject({ code: '42501' });
    await expect(as('anon', 'select public.recovery_code_created_at()')).rejects.toMatchObject({ code: '42501' });
    for (const who of ['anon', 'carol'] as const) {
      await expect(as(who, 'select public.new_recovery_code($1)', [ids.alice])).rejects.toMatchObject({ code: '42501' });
      await expect(as(who, 'select public.admin_issue_recovery_code($1)', ['alice'])).rejects.toMatchObject({ code: '42501' });
      await expect(as(who, 'select * from public.recovery_codes')).rejects.toMatchObject({ code: '42501' });
      await expect(as(who, 'select * from public.recovery_attempts')).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('the administrator can issue a code in the SQL editor for someone who never made one', async () => {
    const code = (await db.query<{ code: string }>('select public.admin_issue_recovery_code($1) as code', ['@Bob'])).rows[0].code;
    expect(code).toMatch(CODE_RE);
    const oneTime = await redeem('anon', 'bob', code);
    expect(await passwordIs('bob', oneTime!)).toBe(true);
    await expect(db.query('select public.admin_issue_recovery_code($1)', ['nobody_here'])).rejects.toMatchObject({
      message: expect.stringContaining('no account with the username nobody_here'),
    });
  });

  it('making codes counts towards a limit too', async () => {
    await db.query("insert into public.rate_events (user_id, kind) select $1, 'recovery_code' from generate_series(1, 10)", [ids.carol]);
    await expect(createCode('carol')).rejects.toMatchObject({ message: expect.stringContaining('rate_limit:recovery_code') });
  });
});

describe('sign-up data', () => {
  const junk = 'x'.repeat(3000);

  it('refuses an account carrying more than the username and Auth’s own fields', async () => {
    await expect(
      db.query('insert into auth.users (raw_user_meta_data) values ($1)', [{ username: 'hoarder', junk }]),
    ).rejects.toMatchObject({ message: 'metadata_limit' });
    expect((await db.query("select 1 from public.profiles where username = 'hoarder'")).rows).toEqual([]);
    // What Supabase Auth really stores for one of our accounts.
    const res = await db.query<{ id: string }>('insert into auth.users (raw_user_meta_data) values ($1) returning id', [
      { sub: ids.alice, email: 'a_twenty_char_name_x@larpless.local', username: 'a_twenty_char_name_x', email_verified: true, phone_verified: false },
    ]);
    await db.query('delete from auth.users where id = $1', [res.rows[0].id]);
  });

  it('refuses growing it later, and never blocks a password change', async () => {
    const grow = 'update auth.users set raw_user_meta_data = raw_user_meta_data || jsonb_build_object($2::text, $3::text) where id = $1';
    await expect(db.query(grow, [ids.bob, 'junk', junk])).rejects.toMatchObject({ message: 'metadata_limit' });
    // An account that was over the cap before it existed.
    await db.exec('alter table auth.users disable trigger on_auth_user_metadata');
    await db.query(grow, [ids.bob, 'junk', junk]);
    await db.exec('alter table auth.users enable trigger on_auth_user_metadata');
    await db.query("update auth.users set encrypted_password = 'x', raw_user_meta_data = raw_user_meta_data where id = $1", [ids.bob]);
    await db.query("update auth.users set encrypted_password = null, raw_user_meta_data = raw_user_meta_data - 'junk' where id = $1", [ids.bob]);
  });
});

describe('sign-up cap (#14, until there is a CAPTCHA)', () => {
  it('refuses new accounts once 500 were created in the last hour', async () => {
    const recent = await db.query<{ n: number }>("select count(*)::int as n from public.profiles where created_at > now() - interval '1 hour'");
    const fill = 500 - recent.rows[0].n;
    await db.query(
      "insert into auth.users (raw_user_meta_data) select jsonb_build_object('username', 'bulk_' || g) from generate_series(1, $1) g",
      [fill],
    );
    try {
      await expect(signUp('one_too_many')).rejects.toMatchObject({ message: expect.stringContaining('signup_limit') });
      // An hour later the window has moved on.
      await db.query("update public.profiles set created_at = now() - interval '2 hours' where starts_with(username, 'bulk_')");
      const id = await signUp('next_hour');
      await db.query('delete from auth.users where id = $1', [id]);
    } finally {
      await db.query("delete from auth.users where starts_with(raw_user_meta_data ->> 'username', 'bulk_')");
    }
  });
});

// Catches the mistakes the Supabase Security Advisor lints for, so a new table or function can't
// quietly ship open: Supabase grants every new table and function in `public` to anon/authenticated.
describe('hardening', () => {
  /** Tables, views and functions in `public` created by schema.sql (not by an extension). */
  const OWN = `not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')`;

  it('every table in public has row-level security on', async () => {
    const res = await db.query<{ name: string; rls: boolean }>(
      `select c.relname as name, c.relrowsecurity as rls from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and ${OWN}
       order by 1`,
    );
    expect(res.rows.length).toBeGreaterThan(0);
    expect(res.rows.filter((r) => !r.rls).map((r) => r.name)).toEqual([]);
  });

  it('every view in public is security_invoker, so it cannot read past RLS', async () => {
    const res = await db.query<{ name: string }>(
      `select c.relname as name from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('v', 'm') and ${OWN}
         and not coalesce('security_invoker=true' = any (c.reloptions), false)`,
    );
    expect(res.rows).toEqual([]);
  });

  it('every function in public pins search_path', async () => {
    const res = await db.query<{ name: string }>(
      `select c.proname as name from pg_proc c
       where c.pronamespace = 'public'::regnamespace and ${OWN}
         and not exists (select 1 from unnest(c.proconfig) s where s like 'search_path=%')
       order by 1`,
    );
    expect(res.rows).toEqual([]);
  });

  it('only the intended security definer functions can be called through the API', async () => {
    const callable = async (role: string) =>
      (
        await db.query<{ name: string }>(
          `select c.proname as name from pg_proc c
           where c.pronamespace = 'public'::regnamespace and c.prosecdef and ${OWN}
             and has_function_privilege($1, c.oid, 'execute')
           order by 1`,
          [role],
        )
      ).rows.map((r) => r.name);
    expect(await callable('anon')).toEqual(['redeem_recovery_code']);
    expect(await callable('authenticated')).toEqual([
      'create_recovery_code',
      'delete_account',
      'feed_posts',
      'find_profile',
      'get_post',
      'get_profile',
      'list_friendships',
      'post_reactions_for',
      'recent_post_comments',
      'recovery_code_created_at',
      'redeem_recovery_code',
      'start_lookup',
    ]);
  });

  it('no two tables can be joined through the API, so a request cannot nest posts in profiles in posts', async () => {
    // PostgREST joins tables along foreign keys, both ways and to any depth, when the caller may select
    // the columns at both ends. One such pair is enough to turn 30 posts into a response of many MB.
    const res = await db.query<{ fk: string; joinable: boolean }>(
      `select c.conrelid::regclass || ' -> ' || c.confrelid::regclass as fk,
         (select bool_and(has_column_privilege('authenticated', c.conrelid, k, 'select')) from unnest(c.conkey) k)
         and (select bool_and(has_column_privilege('authenticated', c.confrelid, k, 'select')) from unnest(c.confkey) k) as joinable
       from pg_constraint c join pg_class r on r.oid = c.conrelid join pg_class f on f.oid = c.confrelid
       where c.contype = 'f' and r.relnamespace = 'public'::regnamespace and f.relnamespace = 'public'::regnamespace`,
    );
    expect(res.rows.length).toBeGreaterThan(5);
    expect(res.rows.filter((r) => r.joinable).map((r) => r.fk)).toEqual([]);
    await expect(
      as('alice', 'select 1 from public.posts p join public.profiles pr on pr.id = p.user_id join public.posts q on q.user_id = pr.id'),
    ).rejects.toMatchObject({ code: '42501' });
    // The other way in: a function that takes or returns a table's row type becomes a join of its own.
    const rows = await db.query<{ name: string }>(
      `select p.proname as name from pg_proc p join pg_type t on t.oid = p.prorettype or t.oid = any (p.proargtypes::oid[])
       where p.pronamespace = 'public'::regnamespace and t.typtype = 'c' and has_function_privilege('authenticated', p.oid, 'execute')`,
    );
    expect(rows.rows).toEqual([]);
  });

  it('the shared helpers are outside the API, pin search_path and are closed to signed-out callers', async () => {
    const res = await db.query<{ name: string; pinned: boolean; anon: boolean }>(
      `select p.proname as name, exists (select 1 from unnest(p.proconfig) s where s like 'search_path=%') as pinned,
         has_function_privilege('anon', p.oid, 'execute') as anon
       from pg_proc p where p.pronamespace = 'private'::regnamespace`,
    );
    expect(res.rows.length).toBeGreaterThan(0);
    expect(res.rows.filter((r) => !r.pinned || r.anon)).toEqual([]);
    const usage = await db.query<{ anon: boolean }>("select has_schema_privilege('anon', 'private', 'usage') as anon");
    expect(usage.rows).toEqual([{ anon: false }]);
  });

  it('signed-out callers have no privileges on any table, so RLS is not the only wall', async () => {
    const res = await db.query<{ name: string }>(
      `select c.relname as name from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm') and ${OWN}
         and has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger')
       order by 1`,
    );
    expect(res.rows).toEqual([]);
  });

  it('policies call auth.uid() once per query, not once per row (Supabase advisor 0003)', async () => {
    const res = await db.query<{ name: string; expr: string }>(
      `select tablename || ': ' || policyname as name, coalesce(qual, '') || ' ' || coalesce(with_check, '') as expr
       from pg_policies where schemaname = 'public'`,
    );
    expect(res.rows.length).toBeGreaterThan(0);
    const perRow = res.rows.filter((r) => r.expr.split('auth.uid()').length !== r.expr.split('SELECT auth.uid()').length);
    expect(perRow.map((r) => r.name)).toEqual([]);
  });
});
