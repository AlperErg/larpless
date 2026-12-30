import type { SessionSummary } from '../../src/contracts/domain';
import * as api from '../../src/social/api';
import { fakeSupabase } from '../../test/fakeSupabase';

const ME = 'user-me';
const THEM = 'user-them';

const summary: SessionSummary = {
  id: 'sess_1',
  startedAt: Date.UTC(2026, 9, 9, 13, 0),
  endedAt: Date.UTC(2026, 9, 9, 14, 0),
  totalS: 3600.4,
  focusS: 2900,
  focusPct: 81,
  breakdown: [],
  pomodoros: 2,
};

const breakdown = [
  { key: 'mod_bio', label: 'Biology', color: 'green' as const, seconds: 2400, pct: 67 },
  { key: 'distracted', label: 'Distracted', color: 'red' as const, seconds: 600, pct: 17 },
];

describe('usernames', () => {
  it('normalizes and validates', () => {
    expect(api.normalizeUsername('  @Ada_L ')).toBe('ada_l');
    expect(api.usernameProblem('ada_l')).toBeNull();
    expect(api.usernameProblem('ab')).not.toBeNull();
    expect(api.usernameProblem('has space')).not.toBeNull();
    expect(api.emailFor('ada_l')).toBe('ada_l@larpless.local');
  });
});

describe('accounts', () => {
  it('signUp validates before calling Supabase', async () => {
    const f = fakeSupabase();
    await expect(api.signUp(f.client, 'a', 'Secret-12')).rejects.toThrow(/3–20/);
    await expect(api.signUp(f.client, 'ada_l', '123')).rejects.toThrow(/at least 8/);
    expect(f.auth.signUp).not.toHaveBeenCalled();
  });

  it('passwordProblem matches the Supabase policy: 8+, lowercase, uppercase, digit and symbol', () => {
    expect(api.passwordProblem('Secret-12')).toBeNull();
    expect(api.passwordProblem('Ab1!')).toBe('Passwords need at least 8 characters.');
    // Counted in code points, like the server: two emoji are two characters, not four.
    expect(api.passwordProblem('Ab1!😀😀')).toBe('Passwords need at least 8 characters.');
    expect(api.passwordProblem('secret-12')).toBe('Passwords need an uppercase letter.');
    expect(api.passwordProblem('SECRET-12')).toBe('Passwords need a lowercase letter.');
    expect(api.passwordProblem('Secret-ab')).toBe('Passwords need a digit.');
    expect(api.passwordProblem('Secret123')).toBe('Passwords need a symbol.');
    expect(api.passwordProblem('secret')).toBe('Passwords need at least 8 characters, an uppercase letter, a digit and a symbol.');
    for (const sym of '!@#$%^&*()_+-=[]{};\'\\:"|<>?,./`~') expect(api.passwordProblem(`Secret12${sym}`)).toBeNull();
  });

  it("signUp explains the server's weak-password rejection", async () => {
    const f = fakeSupabase();
    f.auth.signUp.mockResolvedValueOnce({
      data: { session: null } as never,
      error: { message: 'Password should be at least 12 characters.', code: 'weak_password' } as never,
    });
    await expect(api.signUp(f.client, 'ada_l', 'Secret-12')).rejects.toThrow(/too weak for this server\. Password should be at least 12/);
    f.auth.signUp.mockResolvedValueOnce({ data: { session: null } as never, error: { message: 'Database error saving new user' } });
    await expect(api.signUp(f.client, 'ada_l', 'Secret-12')).rejects.toThrow(/Try again in an hour/);
  });

  it('signUp sends the username as metadata on the fake email', async () => {
    const f = fakeSupabase();
    await api.signUp(f.client, 'Ada_L', 'Secret-12');
    expect(f.auth.signUp).toHaveBeenCalledWith({
      email: 'ada_l@larpless.local',
      password: 'Secret-12',
      options: { data: { username: 'ada_l' } },
    });
  });

  it('signUp explains a taken username and email confirmation', async () => {
    const f = fakeSupabase();
    f.auth.signUp.mockResolvedValueOnce({ data: { session: null } as never, error: { message: 'User already registered' } });
    await expect(api.signUp(f.client, 'ada_l', 'Secret-12')).rejects.toThrow('That username is taken.');
    f.auth.signUp.mockResolvedValueOnce({ data: { session: null } as never, error: null });
    await expect(api.signUp(f.client, 'ada_l', 'Secret-12')).rejects.toThrow(/Confirm email/);
  });

  it('signIn maps bad credentials', async () => {
    const f = fakeSupabase();
    f.auth.signInWithPassword.mockResolvedValue({ data: {}, error: { message: 'Invalid login credentials' } });
    await expect(api.signIn(f.client, 'ada_l', 'nope')).rejects.toThrow('Wrong username or password.');
    expect(f.auth.signInWithPassword.mock.calls.map((c) => (c[0] as { email: string }).email)).toEqual([
      'ada_l@larpless.local',
      'ada_l@focusline.local',
    ]);
    await expect(api.signIn(f.client, '', '')).rejects.toThrow(/Enter your username/);
  });

  it('signIn falls back to accounts created before the rebrand', async () => {
    const f = fakeSupabase();
    f.auth.signInWithPassword
      .mockResolvedValueOnce({ data: {}, error: { message: 'Invalid login credentials' } })
      .mockResolvedValueOnce({ data: {}, error: null });
    await api.signIn(f.client, 'carlos_cejas', 'pw');
    expect(f.auth.signInWithPassword.mock.calls.map((c) => (c[0] as { email: string }).email)).toEqual([
      'carlos_cejas@larpless.local',
      'carlos_cejas@focusline.local',
    ]);
  });

  it('signIn takes a username or a full email', async () => {
    const f = fakeSupabase();
    await api.signIn(f.client, 'Ada_L', 'pw');
    await api.signIn(f.client, ' Alper@Test.com ', 'pw');
    expect(f.auth.signInWithPassword.mock.calls.map((c) => (c[0] as { email: string }).email)).toEqual([
      'ada_l@larpless.local',
      'alper@test.com',
    ]);
  });

  it('deleteAccount calls delete_account, then forgets the dead session on this device only', async () => {
    const f = fakeSupabase();
    await api.deleteAccount(f.client);
    expect(f.rpc).toHaveBeenCalledWith('delete_account');
    expect(f.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('deleteAccount keeps the session when the server refuses, and explains an outdated schema', async () => {
    const f = fakeSupabase({
      'rpc:delete_account': [
        { error: { message: 'Could not find the function public.delete_account without parameters in the schema cache', code: 'PGRST202' } },
        { error: { message: 'JWT expired' } },
      ],
    });
    await expect(api.deleteAccount(f.client)).rejects.toThrow(/Run the latest supabase\/schema\.sql/);
    await expect(api.deleteAccount(f.client)).rejects.toThrow('JWT expired');
    expect(f.auth.signOut).not.toHaveBeenCalled();
  });

  it('getProfile errors clearly when the schema trigger never ran', async () => {
    const f = fakeSupabase({ profiles: [{ data: null }] });
    await expect(api.getProfile(f.client, ME)).rejects.toThrow(/schema.sql/);
  });
});

describe('recovery codes and passwords', () => {
  const CODE = '7KQ2M-9XWZT-0B4RD-HN3VE';
  const MISSING = { message: 'Could not find the function public.create_recovery_code', code: 'PGRST202' };

  it('passwordProblem also refuses what bcrypt would cut short (72 bytes)', () => {
    expect(api.passwordProblem(`Aa1!${'x'.repeat(68)}`)).toBeNull();
    expect(api.passwordProblem(`Aa1!${'x'.repeat(69)}`)).toMatch(/too long\. The limit is 72 bytes/);
    expect(api.passwordProblem(`Aa1!${'é'.repeat(35)}`)).toMatch(/too long/); // 4 + 70 bytes
  });

  it('normalizes codes the way the server does', () => {
    expect(api.normalizeRecoveryCode(' 7kq2m 9xwzt-ob4rd-hn3ve ')).toBe('7KQ2M9XWZT0B4RDHN3VE');
    expect(api.normalizeRecoveryCode('IL-il')).toBe('1111');
  });

  it('createRecoveryCode returns the new code and explains an outdated schema', async () => {
    const f = fakeSupabase({ 'rpc:create_recovery_code': [{ data: CODE }, { error: MISSING }, { error: { message: 'rate_limit:recovery_code' } }] });
    await expect(api.createRecoveryCode(f.client)).resolves.toBe(CODE);
    await expect(api.createRecoveryCode(f.client)).rejects.toThrow(/run the latest supabase\/schema\.sql/);
    await expect(api.createRecoveryCode(f.client)).rejects.toThrow("You've made a lot of recovery codes. Try again in an hour.");
  });

  it('recoveryCodeCreatedAt reads the date, or null without a code', async () => {
    const f = fakeSupabase({ 'rpc:recovery_code_created_at': [{ data: '2026-12-01T10:00:00+00:00' }, { data: null }] });
    expect(await api.recoveryCodeCreatedAt(f.client)).toBe(Date.parse('2026-12-01T10:00:00Z'));
    expect(await api.recoveryCodeCreatedAt(f.client)).toBeNull();
  });

  it('resetPassword checks the input before the round trip', async () => {
    const f = fakeSupabase();
    await expect(api.resetPassword(f.client, ' ', CODE, 'Secret-12')).rejects.toThrow('Enter your username.');
    await expect(api.resetPassword(f.client, 'ada', '7KQ2M-9XWZT', 'Secret-12')).rejects.toThrow(/20 letters and digits/);
    await expect(api.resetPassword(f.client, 'ada', CODE, 'secret')).rejects.toThrow(/Passwords need/);
    expect(f.rpc).not.toHaveBeenCalled();
  });

  it('resetPassword redeems the code, lets Auth set the password, makes the next code and signs the throwaway client out', async () => {
    const f = fakeSupabase({ 'rpc:redeem_recovery_code': [{ data: 'one-time' }], 'rpc:create_recovery_code': [{ data: 'NEXT0-NEXT0-NEXT0-NEXT0' }] });
    const next = await api.resetPassword(f.client, ' @Ada ', CODE.toLowerCase(), 'Secret-12');
    expect(next).toBe('NEXT0-NEXT0-NEXT0-NEXT0');
    expect(f.rpc).toHaveBeenNthCalledWith(1, 'redeem_recovery_code', { p_username: 'ada', p_code: CODE.toLowerCase() });
    expect(f.auth.signInWithPassword).toHaveBeenCalledWith({ email: 'ada@larpless.local', password: 'one-time' });
    expect(f.auth.updateUser).toHaveBeenCalledWith({ password: 'Secret-12' });
    expect(f.rpc).toHaveBeenNthCalledWith(2, 'create_recovery_code');
    expect(f.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('resetPassword returns null when only the next code failed: the password is set and the old code still works', async () => {
    const f = fakeSupabase({ 'rpc:redeem_recovery_code': [{ data: 'one-time' }], 'rpc:create_recovery_code': [{ error: { message: 'boom' } }] });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(api.resetPassword(f.client, 'ada', CODE, 'Secret-12')).resolves.toBeNull();
    warn.mockRestore();
    expect(f.auth.updateUser).toHaveBeenCalled();
  });

  it("resetPassword passes on Auth's refusal of the password and says the code still works", async () => {
    const f = fakeSupabase({ 'rpc:redeem_recovery_code': [{ data: 'one-time' }] });
    f.auth.updateUser.mockResolvedValueOnce({ data: {}, error: { message: 'Password is known to be weak.', code: 'weak_password' } });
    await expect(api.resetPassword(f.client, 'ada', CODE, 'Secret-12')).rejects.toThrow(
      'That password is too weak for this server. Password is known to be weak. Your recovery code still works, so choose another password and try again.',
    );
    expect(f.rpc).not.toHaveBeenCalledWith('create_recovery_code');
    expect(f.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('resetPassword explains a wrong code, the limit and an outdated schema', async () => {
    const f = fakeSupabase({
      'rpc:redeem_recovery_code': [
        { data: null },
        { error: { message: 'rate_limit:recovery' } },
        { error: { ...MISSING, message: 'Could not find the function public.redeem_recovery_code' } },
      ],
    });
    await expect(api.resetPassword(f.client, 'ada', CODE, 'Secret-12')).rejects.toThrow('Wrong username or recovery code.');
    await expect(api.resetPassword(f.client, 'ada', CODE, 'Secret-12')).rejects.toThrow('Too many tries for this account. Try again in an hour.');
    await expect(api.resetPassword(f.client, 'ada', CODE, 'Secret-12')).rejects.toThrow(/doesn't have recovery codes yet/);
    expect(f.auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it('changePassword updates the password, then signs out the other devices', async () => {
    const f = fakeSupabase();
    await api.changePassword(f.client, 'Secret-12');
    expect(f.auth.updateUser).toHaveBeenCalledWith({ password: 'Secret-12' });
    expect(f.auth.signOut).toHaveBeenCalledWith({ scope: 'others' });
  });

  it('changePassword checks the password first and explains what Supabase refuses', async () => {
    const f = fakeSupabase();
    await expect(api.changePassword(f.client, 'short')).rejects.toThrow(/Passwords need/);
    expect(f.auth.updateUser).not.toHaveBeenCalled();
    f.auth.updateUser
      .mockResolvedValueOnce({ data: {}, error: { message: 'New password should be different', code: 'same_password' } })
      .mockResolvedValueOnce({ data: {}, error: { message: 'Reauthentication required', code: 'reauthentication_needed' } });
    await expect(api.changePassword(f.client, 'Secret-12')).rejects.toThrow("That's already your password.");
    await expect(api.changePassword(f.client, 'Secret-12')).rejects.toThrow(/recent sign-in first/);
    expect(f.auth.signOut).not.toHaveBeenCalled();
  });
});

describe('friend requests', () => {
  it('rejects unknown users and yourself', async () => {
    const f = fakeSupabase({ 'rpc:find_profile': [{ data: [] }, { data: [{ id: ME, username: 'me' }] }] });
    await expect(api.sendFriendRequest(f.client, ME, 'ghost')).rejects.toThrow('No one is called @ghost.');
    await expect(api.sendFriendRequest(f.client, ME, 'me')).rejects.toThrow("That's you.");
  });

  it('rejects existing friends and duplicate requests', async () => {
    const target = { data: [{ id: THEM, username: 'them' }] };
    const f = fakeSupabase({
      'rpc:find_profile': [target, target],
      friendships: [
        { data: { id: 'f1', status: 'accepted', requester_id: THEM } },
        { data: { id: 'f1', status: 'pending', requester_id: ME } },
      ],
    });
    await expect(api.sendFriendRequest(f.client, ME, 'them')).rejects.toThrow(/already friends/);
    await expect(api.sendFriendRequest(f.client, ME, 'them')).rejects.toThrow(/already pending/);
  });

  it('accepts their request instead of sending a second one', async () => {
    const f = fakeSupabase({
      'rpc:find_profile': [{ data: [{ id: THEM, username: 'them' }] }],
      friendships: [{ data: { id: 'f1', status: 'pending', requester_id: THEM } }, {}],
    });
    await expect(api.sendFriendRequest(f.client, ME, '@Them')).resolves.toBe('accepted');
    expect(f.opsFor('friendships', 1)).toEqual([
      ['update', [{ status: 'accepted' }]],
      ['eq', ['id', 'f1']],
    ]);
  });

  it('inserts a pending request', async () => {
    const f = fakeSupabase({ 'rpc:find_profile': [{ data: [{ id: THEM, username: 'them' }] }], friendships: [{ data: null }, {}] });
    await expect(api.sendFriendRequest(f.client, ME, 'them')).resolves.toBe('sent');
    // Looked up by exact username through find_profile(), never by reading the profiles table (#6), and
    // only after a request of its own has counted the lookup.
    expect(f.rpc.mock.calls).toEqual([
      ['start_lookup', { p_username: 'them' }],
      ['find_profile', { p_username: 'them' }],
    ]);
    expect(f.calls.some((c) => c.table === 'profiles')).toBe(false);
    expect(f.opsFor('friendships', 1)).toEqual([['insert', [{ requester_id: ME, addressee_id: THEM }]]]);
  });

  it('explains the database limits and an out-of-date schema', async () => {
    const f = fakeSupabase({
      'rpc:start_lookup': [
        { error: { message: 'Could not find the function', code: 'PGRST202' } },
        { error: { message: 'rate_limit:lookup', code: 'P0001' } },
      ],
      'rpc:find_profile': [{ data: [{ id: THEM, username: 'them' }] }],
      friendships: [{ data: null }, { error: { message: 'rate_limit:friend_request', code: 'P0001' } }],
    });
    await expect(api.sendFriendRequest(f.client, ME, 'them')).rejects.toThrow(/run the latest supabase\/schema\.sql/);
    await expect(api.sendFriendRequest(f.client, ME, 'them')).rejects.toThrow(/looked up a lot of usernames/);
    await expect(api.sendFriendRequest(f.client, ME, 'them')).rejects.toThrow(/sent a lot of friend requests/);
  });

  it('splits friendships into friends, incoming and outgoing', () => {
    const lists = api.splitFriendships(
      [
        { id: 'a', status: 'accepted', requester_id: ME, addressee_id: 'u2', requester_username: 'me', addressee_username: 'zed' },
        { id: 'b', status: 'accepted', requester_id: 'u3', addressee_id: ME, requester_username: 'amy', addressee_username: 'me' },
        { id: 'c', status: 'pending', requester_id: 'u4', addressee_id: ME, requester_username: 'bo', addressee_username: 'me' },
        { id: 'd', status: 'pending', requester_id: ME, addressee_id: 'u5', requester_username: 'me', addressee_username: 'cy' },
      ],
      ME,
    );
    expect(lists.friends.map((f) => f.other.username)).toEqual(['amy', 'zed']);
    expect(lists.incoming.map((f) => [f.other.username, f.direction])).toEqual([['bo', 'incoming']]);
    expect(lists.outgoing.map((f) => [f.other.username, f.direction])).toEqual([['cy', 'outgoing']]);
  });
});

describe('posts', () => {
  it('the payload carries stats only', () => {
    const payload = api.postPayload(ME, { summary, breakdown, focusPct: 80.6, streak: 3, caption: '  Exam prep  ' });
    expect(Object.keys(payload).sort()).toEqual(
      ['breakdown', 'caption', 'focus_pct', 'local_session_id', 'pomodoros', 'started_at', 'streak', 'total_s', 'user_id'].sort(),
    );
    expect(payload).toMatchObject({ user_id: ME, local_session_id: 'sess_1', total_s: 3600, focus_pct: 81, pomodoros: 2, streak: 3, caption: 'Exam prep' });
    expect(payload.breakdown).toEqual([
      { label: 'Biology', color: 'green', seconds: 2400, pct: 67 },
      { label: 'Distracted', color: 'red', seconds: 600, pct: 17 },
    ]);
    expect(api.postPayload(ME, { summary, breakdown, focusPct: 80, streak: 0, caption: '   ' }).caption).toBeNull();
  });

  it('keeps labels and percentages within what the server accepts', () => {
    const long = { key: 'x', label: `${'a'.repeat(99)}📐📐`, color: 'blue' as const, seconds: 10, pct: 100.0000001 };
    const [entry] = api.postPayload(ME, { summary, breakdown: [long], focusPct: 80, streak: 0, caption: '' }).breakdown;
    // Cut by code point: the emoji stays whole instead of leaving half a surrogate pair.
    expect(entry.label).toBe(`${'a'.repeat(99)}📐`);
    expect(Array.from(entry.label)).toHaveLength(api.MAX_LABEL);
    expect(entry.pct).toBe(100);
  });

  it('posting the same session twice is fine, other errors throw', async () => {
    const f = fakeSupabase({
      posts: [{ error: { message: 'dup', code: '23505' } }, { error: { message: 'boom' } }, { error: { message: 'rate_limit:post', code: 'P0001' } }],
    });
    const input = { summary, breakdown, focusPct: 80, streak: 1, caption: '' };
    await expect(api.publishSession(f.client, ME, input)).resolves.toBeUndefined();
    await expect(api.publishSession(f.client, ME, input)).rejects.toThrow('boom');
    await expect(api.publishSession(f.client, ME, input)).rejects.toThrow(/posted a lot of sessions/);
  });

  it('maps feed rows', async () => {
    const f = fakeSupabase({
      'rpc:feed_posts': [
        {
          data: [
            {
              id: 'p1',
              user_id: THEM,
              local_session_id: 's9',
              total_s: 1800,
              focus_pct: 70,
              pomodoros: 1,
              streak: 2,
              breakdown: [{ label: 'Maths', color: 'blue', seconds: 1200, pct: 70 }],
              caption: null,
              started_at: '2026-10-09T13:00:00Z',
              created_at: '2026-10-09T13:30:00Z',
              username: 'them',
            },
          ],
        },
      ],
    });
    const feed = await api.fetchFeed(f.client);
    expect(feed[0]).toMatchObject({ id: 'p1', username: 'them', totalS: 1800, focusPct: 70, createdAt: Date.parse('2026-10-09T13:30:00Z') });
    expect(feed[0].breakdown[0]).toMatchObject({ label: 'Maths', color: 'blue', pct: 70 });
    expect(f.rpc).toHaveBeenCalledWith('feed_posts', { p_limit: 50 });
    // Signed-in users can't read these as tables, so nothing may try to.
    expect(f.calls).toEqual([]);
  });

  it('drops malformed breakdown entries from a friend’s post instead of passing them to the UI', () => {
    const row = {
      id: 'p1',
      user_id: THEM,
      local_session_id: 's9',
      total_s: 60,
      focus_pct: 50,
      pomodoros: 0,
      streak: 0,
      caption: null,
      started_at: '2026-10-09T13:00:00Z',
      created_at: '2026-10-09T13:30:00Z',
      username: 'them',
    };
    const post = api.toFeedPost({
      ...row,
      breakdown: [
        { label: 'Maths', color: 'nope', seconds: 30, pct: 150 },
        { label: { x: 1 }, color: 'blue', seconds: 30, pct: 50 },
        { label: 'Art', color: 'blue', seconds: -1, pct: 50 },
        { label: 'Art', color: 'blue', seconds: 30, pct: 'x' },
        null,
        'Maths',
        ...Array.from({ length: 30 }, (_, i) => ({ label: `S${i}`, color: 'green', seconds: 1, pct: -5 })),
      ],
    });
    expect(post.breakdown[0]).toEqual({ key: '0:Maths', label: 'Maths', color: 'gray', seconds: 30, pct: 100 });
    expect(post.breakdown).toHaveLength(1 + (api.MAX_BREAKDOWN - 6));
    expect(post.breakdown.every((e) => typeof e.label === 'string' && e.pct >= 0 && e.pct <= 100)).toBe(true);
    expect(api.toFeedPost({ ...row, breakdown: { label: 'Maths' } }).breakdown).toEqual([]);
    expect(api.toFeedPost({ ...row, breakdown: null }).breakdown).toEqual([]);
  });
});

describe('friend profiles', () => {
  const row = {
    id: 'p1',
    user_id: THEM,
    local_session_id: 's9',
    total_s: 1800,
    focus_pct: 70,
    pomodoros: 1,
    streak: 4,
    breakdown: [{ label: 'Maths', color: 'blue', seconds: 1200, pct: 70 }],
    caption: null,
    started_at: '2026-10-09T13:00:00Z',
    created_at: '2026-10-09T13:30:00Z',
    username: 'them',
  };

  it('lists one user’s posts and totals their shared time', async () => {
    const f = fakeSupabase({
      'rpc:get_profile': [{ data: [{ id: THEM, username: 'them' }] }],
      'rpc:feed_posts': [{ data: [row, { ...row, id: 'p0', total_s: 600, streak: 3 }] }],
      'rpc:post_reactions_for': [{ data: [] }],
      'rpc:recent_post_comments': [{ data: [] }],
    });
    const profile = await api.fetchFriendProfile(f.client, THEM, ME);
    expect(profile.profile).toEqual({ id: THEM, username: 'them' });
    expect(profile.posts.map((p) => p.id)).toEqual(['p1', 'p0']);
    expect(profile.streak).toBe(4);
    expect(profile.totalS).toBe(2400);
    expect(f.rpc).toHaveBeenCalledWith('get_profile', { p_user: THEM });
  });

  it('fetchUserPosts asks only for that user', async () => {
    const f = fakeSupabase({ 'rpc:feed_posts': [{ data: [row] }], 'rpc:post_reactions_for': [{ data: [] }], 'rpc:recent_post_comments': [{ data: [] }] });
    await api.fetchUserPosts(f.client, THEM);
    expect(f.rpc).toHaveBeenCalledWith('feed_posts', { p_user: THEM, p_limit: 50 });
  });

  it('fetchPost reads one post, and says so when it is gone or not visible', async () => {
    const f = fakeSupabase({ 'rpc:get_post': [{ data: [row] }, { data: [] }] });
    await expect(api.fetchPost(f.client, 'p1')).resolves.toMatchObject({ id: 'p1', username: 'them' });
    expect(f.rpc).toHaveBeenCalledWith('get_post', { p_post: 'p1' });
    await expect(api.fetchPost(f.client, 'p1')).rejects.toThrow('That session is no longer shared.');
  });

  it('asks for a schema update when the server predates the read functions', async () => {
    const missing = { error: { message: 'Could not find the function', code: 'PGRST202' } };
    const f = fakeSupabase({ 'rpc:feed_posts': [missing], 'rpc:get_profile': [missing], 'rpc:list_friendships': [missing] });
    await expect(api.fetchFeed(f.client)).rejects.toThrow(/needs an update/);
    await expect(api.getProfile(f.client, ME)).rejects.toThrow(/needs an update/);
    await expect(api.listFriendships(f.client, ME)).rejects.toThrow(/needs an update/);
  });
});

describe('reactions and comments', () => {
  it('commentProblem rejects empty, long, linked and blocked text', () => {
    expect(api.commentProblem('  ')).toBe('Write a comment first.');
    expect(api.commentProblem('x'.repeat(api.MAX_COMMENT + 1))).toMatch(/at most/);
    expect(api.commentProblem('see https://example.com')).toMatch(/links/);
    expect(api.commentProblem('please kys')).toMatch(/not allowed/);
    expect(api.commentProblem('Nice session')).toBeNull();
  });

  it('setReaction adds, changes or clears your emoji', async () => {
    const f = fakeSupabase({ post_reactions: [{ data: null }, { error: { message: 'duplicate key', code: '23505' } }, { data: null }, { data: null }] });
    await api.setReaction(f.client, ME, 'p1', '🔥');
    expect(f.opsFor('post_reactions')).toEqual([['insert', [{ post_id: 'p1', user_id: ME, emoji: '🔥' }]]]);
    await api.setReaction(f.client, ME, 'p1', '👍');
    // Only the emoji: updating post_id or user_id is refused by the schema's grants.
    expect(f.opsFor('post_reactions', 2)).toEqual([
      ['update', [{ emoji: '👍' }]],
      ['eq', ['post_id', 'p1']],
      ['eq', ['user_id', ME]],
    ]);
    await api.setReaction(f.client, ME, 'p1', null);
    expect(f.opsFor('post_reactions', 3)).toEqual([
      ['delete', []],
      ['eq', ['post_id', 'p1']],
      ['eq', ['user_id', ME]],
    ]);
  });

  it('addComment checks the text before the round trip', async () => {
    const f = fakeSupabase();
    await expect(api.addComment(f.client, ME, 'p1', '   ')).rejects.toThrow('Write a comment first.');
    expect(f.calls).toHaveLength(0);
    await api.addComment(f.client, ME, 'p1', '  Well done  ');
    expect(f.opsFor('post_comments')).toEqual([['insert', [{ post_id: 'p1', user_id: ME, body: 'Well done' }]]]);
  });

  it('hydrates reactions and the newest comments onto a feed post', async () => {
    const f = fakeSupabase({
      'rpc:feed_posts': [
        {
          data: [
            {
              id: 'p1',
              user_id: THEM,
              local_session_id: 's9',
              total_s: 1800,
              focus_pct: 70,
              pomodoros: 1,
              streak: 2,
              breakdown: [],
              caption: null,
              started_at: '2026-10-09T13:00:00Z',
              created_at: '2026-10-09T13:30:00Z',
              username: 'them',
            },
          ],
        },
      ],
      'rpc:post_reactions_for': [{ data: [{ post_id: 'p1', user_id: ME, emoji: '🔥' }, { post_id: 'p1', user_id: THEM, emoji: '🔥' }] }],
      'rpc:recent_post_comments': [
        {
          data: [
            {
              id: 'c1',
              post_id: 'p1',
              user_id: THEM,
              body: 'Thanks',
              hidden: false,
              created_at: '2026-10-09T14:00:00Z',
              username: 'them',
              comment_count: 12,
            },
          ],
        },
      ],
    });
    const [post] = await api.fetchFeed(f.client, 50, ME);
    expect(post.reactions).toEqual([{ emoji: '🔥', count: 2 }]);
    expect(post.myReaction).toBe('🔥');
    expect(post.comments).toEqual([expect.objectContaining({ id: 'c1', body: 'Thanks', username: 'them' })]);
    expect(post.commentCount).toBe(12);
    expect(f.rpc).toHaveBeenCalledWith('recent_post_comments', { p_post_ids: ['p1'] });
    expect(f.rpc).toHaveBeenCalledWith('post_reactions_for', { p_post_ids: ['p1'] });
  });
});

describe('deleting a post', () => {
  it('deletes only my post of that session', async () => {
    const f = fakeSupabase();
    await api.deletePost(f.client, ME, 'sess_1');
    expect(f.opsFor('posts')).toEqual([
      ['delete', []],
      ['eq', ['user_id', ME]],
      ['eq', ['local_session_id', 'sess_1']],
    ]);
  });

  it('reports a server error', async () => {
    const f = fakeSupabase({ posts: [{ error: { message: 'JWT expired' } }] });
    await expect(api.deletePost(f.client, ME, 'sess_1')).rejects.toThrow('JWT expired');
  });
});
