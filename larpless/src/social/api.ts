/**
 * Supabase calls for accounts, friends and posts. Every helper takes the client, so tests pass a fake.
 * Posts carry stats only: never chunks, app names, window titles or images.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { BreakdownEntry, SessionSummary, TagColor } from '../contracts/domain';
import { commentProblem, isReaction } from './moderation';
import type { ReactionEmoji } from './moderation';

export { commentProblem, COMMENTS_LOADED, MAX_COMMENT, MAX_COMMENTS_PER_POST, REACTIONS } from './moderation';
export type { ReactionEmoji } from './moderation';

export interface Profile {
  id: string;
  username: string;
}

export type FriendshipStatus = 'pending' | 'accepted';

export interface Friendship {
  id: string;
  status: FriendshipStatus;
  /** 'outgoing' when I sent the request. */
  direction: 'incoming' | 'outgoing';
  other: Profile;
}

export interface FriendLists {
  friends: Friendship[];
  incoming: Friendship[];
  outgoing: Friendship[];
}

export interface FeedPost {
  id: string;
  userId: string;
  username: string;
  localSessionId: string;
  totalS: number;
  focusPct: number;
  pomodoros: number;
  streak: number;
  breakdown: BreakdownEntry[];
  caption: string | null;
  startedAt: number;
  createdAt: number;
  reactions?: ReactionTally[];
  myReaction?: ReactionEmoji | null;
  comments?: FeedComment[];
  /** Total comments on the post, including ones older than the loaded slice. */
  commentCount?: number;
}

export interface ReactionTally {
  emoji: ReactionEmoji;
  count: number;
}

export interface FeedComment {
  id: string;
  postId: string;
  userId: string;
  username: string;
  body: string;
  hidden: boolean;
  createdAt: number;
}

export interface FriendProfile {
  profile: Profile;
  posts: FeedPost[];
  streak: number;
  totalS: number;
}

export interface PublishInput {
  summary: SessionSummary;
  /** Breakdown and focus % after any relabelling on the Summary page. */
  breakdown: BreakdownEntry[];
  focusPct: number;
  streak: number;
  caption: string;
}

export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
/** Matches the Supabase project's Auth policy: 8+ characters with a lowercase, an uppercase, a digit and a symbol. */
export const MIN_PASSWORD = 8;
/** bcrypt, which Supabase Auth uses, reads only this many bytes; Auth refuses longer passwords. */
export const MAX_PASSWORD_BYTES = 72;
/** The symbols Supabase's "lowercase, uppercase, digits and symbols" rule accepts. */
const PASSWORD_SYMBOL_RE = /[!@#$%^&*()_+\-=[\]{};'\\:"|<>?,./`~]/;
export const MAX_CAPTION = 280;
/** Most subjects a post's breakdown carries. supabase/schema.sql enforces the same cap. */
export const MAX_BREAKDOWN = 20;
/** Longest breakdown label (characters, i.e. code points), as supabase/schema.sql's valid_breakdown() allows. */
export const MAX_LABEL = 100;
const TAG_COLORS: readonly TagColor[] = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];
const EMAIL_DOMAIN = 'larpless.local';
/** Accounts created before the rebrand. Username sign-in still accepts them. */
const LEGACY_EMAIL_DOMAIN = 'focusline.local';
const UNIQUE_VIOLATION = '23505';
/** PostgREST: no such function in its schema cache (schema.sql predates it). */
const MISSING_FUNCTION = 'PGRST202';

export class SocialError extends Error {}

/** Limits enforced by supabase/schema.sql (check_rate, handle_new_user), worded for people. */
const LIMIT_MESSAGES: Record<string, string> = {
  'rate_limit:friend_request': "You've sent a lot of friend requests. Try again in an hour.",
  'rate_limit:lookup': "You've looked up a lot of usernames. Try again in an hour.",
  'rate_limit:post': "You've posted a lot of sessions. Try again later.",
  'rate_limit:comment': "You've posted a lot of comments. Try again later.",
  comment_limit: 'This post already has 20 comments.',
  'rate_limit:report': "You've sent a lot of reports. Try again later.",
  'rate_limit:recovery': 'Too many tries for this account. Try again in an hour.',
  'rate_limit:recovery_all': "That code didn't match, and the server is limiting wrong codes right now. Check the code, or try again in an hour.",
  'rate_limit:recovery_code': "You've made a lot of recovery codes. Try again in an hour.",
};

/** A server error as a SocialError, with the database's limits explained. */
function serverError(error: { message: string }): SocialError {
  for (const [key, text] of Object.entries(LIMIT_MESSAGES)) {
    // Whole kinds only: rate_limit:recovery must not match rate_limit:recovery_code.
    if (new RegExp(`${key}(?![a-z_])`).test(error.message)) return new SocialError(text);
  }
  return new SocialError(error.message);
}

/** As serverError(), for the functions the app reads through: a server without them has an older schema. */
function readError(error: { message: string; code?: string }): SocialError {
  if (error.code === MISSING_FUNCTION) {
    return new SocialError('This Friends server needs an update. Its owner needs to run the latest supabase/schema.sql.');
  }
  return serverError(error);
}

export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@/, '').toLowerCase();
}

export function usernameProblem(username: string): string | null {
  if (USERNAME_RE.test(username)) return null;
  return 'Usernames are 3–20 characters: letters, numbers and underscores.';
}

/** Null when Supabase will accept it; otherwise what is missing, so sign-up fails before the round trip. */
export function passwordProblem(password: string): string | null {
  const missing: string[] = [];
  // Code points, as people count characters (an emoji is two UTF-16 units but one character).
  if ([...password].length < MIN_PASSWORD) missing.push(`at least ${MIN_PASSWORD} characters`);
  if (!/[a-z]/.test(password)) missing.push('a lowercase letter');
  if (!/[A-Z]/.test(password)) missing.push('an uppercase letter');
  if (!/[0-9]/.test(password)) missing.push('a digit');
  if (!PASSWORD_SYMBOL_RE.test(password)) missing.push('a symbol');
  if (!missing.length) {
    return utf8Length(password) > MAX_PASSWORD_BYTES
      ? `That password is too long. The limit is ${MAX_PASSWORD_BYTES} bytes, which is fewer characters with accents or emoji.`
      : null;
  }
  const list = missing.length > 1 ? `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}` : missing[0];
  return `Passwords need ${list}.`;
}

function utf8Length(text: string): number {
  let n = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
}

export const emailFor = (username: string) => `${username}@${EMAIL_DOMAIN}`;

// Accounts -------------------------------------------------------------------

export async function signUp(client: SupabaseClient, rawUsername: string, password: string): Promise<void> {
  const username = normalizeUsername(rawUsername);
  const problem = usernameProblem(username);
  if (problem) throw new SocialError(problem);
  const weak = passwordProblem(password);
  if (weak) throw new SocialError(weak);
  const { data, error } = await client.auth.signUp({ email: emailFor(username), password, options: { data: { username } } });
  if (error) {
    if (/already registered|already exists/i.test(error.message)) throw new SocialError('That username is taken.');
    // The server's policy is the one that counts (a self-hosted project may set a stricter one).
    if ((error as { code?: string }).code === 'weak_password' || /weak|password should/i.test(error.message)) {
      throw new SocialError(`That password is too weak for this server. ${error.message}`);
    }
    // A failed profile insert (handle_new_user), which in practice is the hourly sign-up cap.
    if (/database error saving new user|signup_limit/i.test(error.message)) {
      throw new SocialError("Couldn't create the account right now. Try again in an hour.");
    }
    throw new SocialError(error.message);
  }
  if (!data.session) throw new SocialError('Account created, but Supabase wants email confirmation. Turn off "Confirm email" in the dashboard.');
}

/** Accepts a username or, for accounts made outside the app, a full email address. */
export async function signIn(client: SupabaseClient, rawUsername: string, password: string): Promise<void> {
  const username = normalizeUsername(rawUsername);
  if (!username || !password) throw new SocialError('Enter your username and password.');
  const email = username.includes('@') ? username : emailFor(username);
  let { error } = await client.auth.signInWithPassword({ email, password });
  if (error && /invalid login credentials/i.test(error.message) && !username.includes('@')) {
    const retry = await client.auth.signInWithPassword({
      email: `${username}@${LEGACY_EMAIL_DOMAIN}`,
      password,
    });
    if (!retry.error) return;
    error = retry.error ?? error;
  }
  if (error) {
    if (/invalid login credentials/i.test(error.message)) throw new SocialError('Wrong username or password.');
    throw new SocialError(error.message);
  }
}

export async function signOut(client: SupabaseClient): Promise<void> {
  const { error } = await client.auth.signOut();
  if (error) throw new SocialError(error.message);
}

/** Deletes the signed-in account with its profile, friendships and posts (delete_account in supabase/schema.sql). */
export async function deleteAccount(client: SupabaseClient): Promise<void> {
  const { error } = await client.rpc('delete_account');
  if (error) {
    if (error.code === MISSING_FUNCTION) throw new SocialError("This Supabase project can't delete accounts yet. Run the latest supabase/schema.sql.");
    throw new SocialError(error.message);
  }
  // The tokens belong to a user that no longer exists, so only forget them here.
  await client.auth.signOut({ scope: 'local' });
}

// Recovery codes and passwords ------------------------------------------------
// Accounts have no real email, so a recovery code (supabase/schema.sql, "Account recovery") is the
// way back in after a forgotten password. The server keeps only its hash; the app shows it once
// and never stores or logs it.

/** Characters in a recovery code, without its dashes. */
export const RECOVERY_CODE_LENGTH = 20;

const NEEDS_SCHEMA = "This Friends server doesn't have recovery codes yet. Its owner needs to run the latest supabase/schema.sql.";

/** As supabase/schema.sql's normalize_recovery_code(): upper case, no spaces or dashes, O/I/L read as 0/1/1. */
export function normalizeRecoveryCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/[^0-9A-Z]/g, '');
}

function recoveryError(error: { message: string; code?: string }): SocialError {
  if (error.code === MISSING_FUNCTION) return new SocialError(NEEDS_SCHEMA);
  return serverError(error);
}

/** auth.updateUser's refusal of a new password, worded for people. */
function passwordUpdateError(error: { message: string; code?: string }): SocialError {
  if (error.code === 'same_password') return new SocialError("That's already your password.");
  if (error.code === 'weak_password') return new SocialError(`That password is too weak for this server. ${error.message}`);
  if (error.code === 'reauthentication_needed') {
    return new SocialError('This server wants a recent sign-in first. Sign out, sign back in and try again.');
  }
  return new SocialError(error.message);
}

/** Makes the signed-in account a new recovery code (the old one stops working) and returns it. */
export async function createRecoveryCode(client: SupabaseClient): Promise<string> {
  const { data, error } = await client.rpc('create_recovery_code');
  if (error) throw recoveryError(error);
  if (typeof data !== 'string' || !data) throw new SocialError("The server didn't send a recovery code. Try again.");
  return data;
}

/** When the signed-in account's recovery code was made (ms since the epoch), or null if it has none. */
export async function recoveryCodeCreatedAt(client: SupabaseClient): Promise<number | null> {
  const { data, error } = await client.rpc('recovery_code_created_at');
  if (error) throw recoveryError(error);
  if (typeof data !== 'string' || !data) return null;
  const at = Date.parse(data);
  return Number.isFinite(at) ? at : null;
}

/**
 * Forgot password. `client` must be a throwaway one (supabase.ts newResetSupabase): the server checks the
 * code and hands back a one-time password, which signs `client` in so that Supabase Auth itself sets the
 * new password, by the same rules as sign-up. Then the account gets its next code, which is returned
 * (null if making it failed: the old code still works then, and Friends offers a new one). The app's
 * own client isn't signed in here; the caller does that with the new password.
 * If Auth refuses the password, the code still works, so the user can try another.
 */
export async function resetPassword(client: SupabaseClient, rawUsername: string, rawCode: string, password: string): Promise<string | null> {
  const username = normalizeUsername(rawUsername);
  if (!username) throw new SocialError('Enter your username.');
  if (normalizeRecoveryCode(rawCode).length !== RECOVERY_CODE_LENGTH) {
    throw new SocialError(`Recovery codes have ${RECOVERY_CODE_LENGTH} letters and digits, in four groups of five.`);
  }
  const weak = passwordProblem(password);
  if (weak) throw new SocialError(weak);
  const { data, error } = await client.rpc('redeem_recovery_code', { p_username: username, p_code: rawCode });
  if (error) throw recoveryError(error);
  if (typeof data !== 'string' || !data) throw new SocialError('Wrong username or recovery code.');
  try {
    await signIn(client, username, data);
    const updated = await client.auth.updateUser({ password });
    if (updated.error) {
      const why = passwordUpdateError(updated.error);
      throw new SocialError(`${why.message} Your recovery code still works, so choose another password and try again.`);
    }
    try {
      return await createRecoveryCode(client);
    } catch (e) {
      console.warn('[social] recovery code after a reset failed:', e instanceof Error ? e.message : String(e));
      return null;
    }
  } finally {
    // Ends the one-time session on the server too; the app's own client signs in separately.
    await client.auth.signOut({ scope: 'local' }).catch(() => {});
  }
}

/** Sets a new password for the signed-in account, then signs out its other devices. */
export async function changePassword(client: SupabaseClient, password: string): Promise<void> {
  const weak = passwordProblem(password);
  if (weak) throw new SocialError(weak);
  const { error } = await client.auth.updateUser({ password });
  if (error) throw passwordUpdateError(error);
  const others = await client.auth.signOut({ scope: 'others' });
  if (others.error) console.warn('[social] signing out other devices failed:', others.error.message);
}

export async function getProfile(client: SupabaseClient, userId: string): Promise<Profile> {
  const { data, error } = await client.rpc('get_profile', { p_user: userId });
  if (error) throw readError(error);
  const profile = ((data ?? []) as Profile[])[0];
  if (!profile) throw new SocialError('No profile found for this account. Has supabase/schema.sql been run?');
  return profile;
}

// Friends --------------------------------------------------------------------

interface FriendshipRow {
  id: string;
  status: FriendshipStatus;
  requester_id: string;
  addressee_id: string;
  requester_username: string;
  addressee_username: string;
}

export function splitFriendships(rows: FriendshipRow[], myId: string): FriendLists {
  const lists: FriendLists = { friends: [], incoming: [], outgoing: [] };
  for (const r of rows) {
    const outgoing = r.requester_id === myId;
    const other: Profile = outgoing
      ? { id: r.addressee_id, username: r.addressee_username }
      : { id: r.requester_id, username: r.requester_username };
    const f: Friendship = { id: r.id, status: r.status, direction: outgoing ? 'outgoing' : 'incoming', other };
    if (r.status === 'accepted') lists.friends.push(f);
    else (outgoing ? lists.outgoing : lists.incoming).push(f);
  }
  const byName = (a: Friendship, b: Friendship) => a.other.username.localeCompare(b.other.username);
  lists.friends.sort(byName);
  lists.incoming.sort(byName);
  lists.outgoing.sort(byName);
  return lists;
}

export async function listFriendships(client: SupabaseClient, myId: string): Promise<FriendLists> {
  const { data, error } = await client.rpc('list_friendships');
  if (error) throw readError(error);
  return splitFriendships((data ?? []) as FriendshipRow[], myId);
}

/** Sends a request, or accepts theirs if they already asked you. Returns what happened. */
export async function sendFriendRequest(
  client: SupabaseClient,
  myId: string,
  rawUsername: string,
): Promise<'sent' | 'accepted'> {
  const username = normalizeUsername(rawUsername);
  if (!username) throw new SocialError('Enter a username.');
  // Profiles of strangers aren't readable (#6); find_profile() matches one exact username. It answers only
  // once start_lookup() has counted the lookup, in a request of its own so that the count can't be undone.
  const counted = await client.rpc('start_lookup', { p_username: username });
  if (counted.error) throw readError(counted.error);
  const { data: found, error: findError } = await client.rpc('find_profile', { p_username: username });
  if (findError) throw readError(findError);
  const target = (Array.isArray(found) ? found[0] : null) as Profile | null | undefined;
  if (!target) throw new SocialError(`No one is called @${username}.`);
  if (target.id === myId) throw new SocialError("That's you.");

  const { data: existing, error: existingError } = await client
    .from('friendships')
    .select('id, status, requester_id')
    .or(`and(requester_id.eq.${myId},addressee_id.eq.${target.id}),and(requester_id.eq.${target.id},addressee_id.eq.${myId})`)
    .maybeSingle();
  if (existingError) throw new SocialError(existingError.message);
  if (existing) {
    if (existing.status === 'accepted') throw new SocialError(`You're already friends with @${username}.`);
    if (existing.requester_id === myId) throw new SocialError(`Request to @${username} is already pending.`);
    await acceptRequest(client, existing.id);
    return 'accepted';
  }

  const { error } = await client.from('friendships').insert({ requester_id: myId, addressee_id: target.id });
  if (error) {
    if (error.code === UNIQUE_VIOLATION) throw new SocialError(`Request to @${username} is already pending.`);
    throw serverError(error);
  }
  return 'sent';
}

export async function acceptRequest(client: SupabaseClient, friendshipId: string): Promise<void> {
  const { error } = await client.from('friendships').update({ status: 'accepted' }).eq('id', friendshipId);
  if (error) throw new SocialError(error.message);
}

/** Decline, cancel or unfriend. */
export async function removeFriendship(client: SupabaseClient, friendshipId: string): Promise<void> {
  const { error } = await client.from('friendships').delete().eq('id', friendshipId);
  if (error) throw new SocialError(error.message);
}

// Posts ----------------------------------------------------------------------

interface PostRow {
  id: string;
  user_id: string;
  local_session_id: string;
  total_s: number;
  focus_pct: number;
  pomodoros: number;
  streak: number;
  /** Written by other people's clients: may hold anything, so it is checked in toFeedPost(). */
  breakdown: unknown;
  caption: string | null;
  started_at: string;
  created_at: string;
  username: string;
}

export function postPayload(myId: string, input: PublishInput) {
  const caption = input.caption.trim().slice(0, MAX_CAPTION);
  return {
    user_id: myId,
    local_session_id: input.summary.id,
    total_s: Math.round(input.summary.totalS),
    focus_pct: Math.round(input.focusPct),
    pomodoros: input.summary.pomodoros,
    streak: input.streak,
    breakdown: input.breakdown.slice(0, MAX_BREAKDOWN).map((e) => ({
      // By code point: cutting a surrogate pair in half would make the JSON invalid for Postgres.
      label: Array.from(e.label).slice(0, MAX_LABEL).join(''),
      color: e.color,
      seconds: Math.round(e.seconds),
      pct: Math.min(100, Math.max(0, e.pct)),
    })),
    caption: caption || null,
    started_at: new Date(input.summary.startedAt).toISOString(),
  };
}

/** Posting the same session twice counts as success. */
export async function publishSession(client: SupabaseClient, myId: string, input: PublishInput): Promise<void> {
  const { error } = await client.from('posts').insert(postPayload(myId, input));
  if (error && error.code !== UNIQUE_VIOLATION) throw serverError(error);
}

/** Takes one of your sessions off the feed. A session that was never posted counts as success. */
export async function deletePost(client: SupabaseClient, myId: string, localSessionId: string): Promise<void> {
  const { error } = await client.from('posts').delete().eq('user_id', myId).eq('local_session_id', localSessionId);
  if (error) throw new SocialError(error.message);
}

/** Keeps only well-formed entries, so one friend's bad post can't break the feed. */
function cleanBreakdown(raw: unknown): BreakdownEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: BreakdownEntry[] = [];
  for (const e of raw.slice(0, MAX_BREAKDOWN)) {
    if (!e || typeof e !== 'object') continue;
    const { label, color, seconds, pct } = e as Record<string, unknown>;
    if (typeof label !== 'string' || typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) continue;
    if (typeof pct !== 'number' || !Number.isFinite(pct)) continue;
    out.push({
      key: `${out.length}:${label}`,
      label,
      color: TAG_COLORS.includes(color as TagColor) ? (color as TagColor) : 'gray',
      seconds,
      pct: Math.min(100, Math.max(0, pct)),
    });
  }
  return out;
}

export function toFeedPost(r: PostRow): FeedPost {
  return {
    id: r.id,
    userId: r.user_id,
    username: r.username ?? 'unknown',
    localSessionId: r.local_session_id,
    totalS: r.total_s,
    focusPct: r.focus_pct,
    pomodoros: r.pomodoros,
    streak: r.streak,
    breakdown: cleanBreakdown(r.breakdown),
    caption: typeof r.caption === 'string' ? r.caption : null,
    startedAt: Date.parse(r.started_at),
    createdAt: Date.parse(r.created_at),
    reactions: [],
    myReaction: null,
    comments: [],
    commentCount: 0,
  };
}

// Posts and profiles are read through functions, never as tables: schema.sql, "Reading through functions".

/** You and your accepted friends, newest first (the server does the filtering, and sends 50 at most). */
export async function fetchFeed(client: SupabaseClient, limit = 50, myId?: string): Promise<FeedPost[]> {
  const { data, error } = await client.rpc('feed_posts', { p_limit: limit });
  if (error) throw readError(error);
  return hydratePosts(client, ((data ?? []) as PostRow[]).map(toFeedPost), myId);
}

/** One friend's shared sessions, newest first. Empty for anyone who isn't you or an accepted friend. */
export async function fetchUserPosts(client: SupabaseClient, userId: string, myId?: string, limit = 50): Promise<FeedPost[]> {
  const { data, error } = await client.rpc('feed_posts', { p_user: userId, p_limit: limit });
  if (error) throw readError(error);
  return hydratePosts(client, ((data ?? []) as PostRow[]).map(toFeedPost), myId);
}

export async function fetchPost(client: SupabaseClient, postId: string, myId?: string): Promise<FeedPost> {
  const { data, error } = await client.rpc('get_post', { p_post: postId });
  if (error) throw readError(error);
  const row = ((data ?? []) as PostRow[])[0];
  if (!row) throw new SocialError('That session is no longer shared.');
  const [post] = await hydratePosts(client, [toFeedPost(row)], myId);
  return post;
}

/** Profile plus shared-session totals. Streak is the newest post's, or 0 with none. */
export async function fetchFriendProfile(client: SupabaseClient, userId: string, myId?: string): Promise<FriendProfile> {
  const [profile, posts] = await Promise.all([getProfile(client, userId), fetchUserPosts(client, userId, myId)]);
  return {
    profile,
    posts,
    streak: posts[0]?.streak ?? 0,
    totalS: posts.reduce((sum, p) => sum + p.totalS, 0),
  };
}

interface ReactionRow {
  post_id: string;
  user_id: string;
  emoji: string;
}

interface CommentRow {
  id: string;
  post_id: string;
  user_id: string;
  body: string;
  hidden: boolean;
  created_at: string;
  username: string | null;
  comment_count: number;
}

/** Adds reactions and the newest comments. If either can't be read, the posts are shown without them. */
async function hydratePosts(client: SupabaseClient, posts: FeedPost[], myId?: string): Promise<FeedPost[]> {
  if (!posts.length) return posts;
  const ids = posts.map((p) => p.id);
  const [reactions, comments] = await Promise.all([
    client.rpc('post_reactions_for', { p_post_ids: ids }),
    client.rpc('recent_post_comments', { p_post_ids: ids }),
  ]);
  if (reactions.error || comments.error) return posts;

  const byPost = new Map(
    posts.map((p) => [p.id, { ...p, reactions: [] as ReactionTally[], comments: [] as FeedComment[], myReaction: null as ReactionEmoji | null, commentCount: 0 }]),
  );
  for (const row of (reactions.data ?? []) as ReactionRow[]) {
    const post = byPost.get(row.post_id);
    if (!post || !isReaction(row.emoji)) continue;
    const tally = post.reactions.find((r) => r.emoji === row.emoji);
    if (tally) tally.count += 1;
    else post.reactions.push({ emoji: row.emoji, count: 1 });
    if (myId && row.user_id === myId) post.myReaction = row.emoji;
  }
  for (const row of (comments.data ?? []) as CommentRow[]) {
    const post = byPost.get(row.post_id);
    if (!post || typeof row.body !== 'string') continue;
    post.commentCount = typeof row.comment_count === 'number' ? row.comment_count : post.commentCount;
    post.comments.push({
      id: row.id,
      postId: row.post_id,
      userId: row.user_id,
      username: row.username ?? 'unknown',
      body: row.body,
      hidden: row.hidden === true,
      createdAt: Date.parse(row.created_at),
    });
  }
  return posts.map((p) => byPost.get(p.id) ?? p);
}

/** Sets, replaces or clears your reaction. Passing the current emoji removes it. */
export async function setReaction(
  client: SupabaseClient,
  myId: string,
  postId: string,
  emoji: ReactionEmoji | null,
): Promise<void> {
  if (emoji === null) {
    const { error } = await client.from('post_reactions').delete().eq('post_id', postId).eq('user_id', myId);
    if (error) throw new SocialError(error.message);
    return;
  }
  if (!isReaction(emoji)) throw new SocialError('That reaction is not allowed.');
  // Not an upsert: that sets every column it sends, and signed-in users may only update the emoji.
  const { error } = await client.from('post_reactions').insert({ post_id: postId, user_id: myId, emoji });
  if (!error) return;
  if (error.code !== UNIQUE_VIOLATION) throw serverError(error);
  const changed = await client.from('post_reactions').update({ emoji }).eq('post_id', postId).eq('user_id', myId);
  if (changed.error) throw serverError(changed.error);
}

export async function addComment(client: SupabaseClient, myId: string, postId: string, raw: string): Promise<void> {
  const problem = commentProblem(raw);
  if (problem) throw new SocialError(problem);
  const body = raw.trim();
  const { error } = await client.from('post_comments').insert({ post_id: postId, user_id: myId, body });
  if (error) {
    if (/comment_limit/i.test(error.message)) throw new SocialError('This post already has 20 comments.');
    throw serverError(error);
  }
}

export async function deleteComment(client: SupabaseClient, commentId: string): Promise<void> {
  const { error } = await client.from('post_comments').delete().eq('id', commentId);
  if (error) throw new SocialError(error.message);
}

export async function reportComment(client: SupabaseClient, myId: string, commentId: string): Promise<void> {
  const { error } = await client.from('comment_reports').insert({ comment_id: commentId, reporter_id: myId });
  if (error) {
    if (error.code === UNIQUE_VIOLATION) return;
    if (/cannot report your own comment/i.test(error.message)) throw new SocialError("You can't report your own comment.");
    throw serverError(error);
  }
}
