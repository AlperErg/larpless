/**
 * Accounts, friends and the feed. The local session flow never waits on this store:
 * every network failure leaves the last data in memory and flips `offline`.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { create } from 'zustand';
import * as api from '../social/api';
import type { FeedPost, FriendLists, FriendProfile, Profile, PublishInput, ReactionEmoji } from '../social/api';
import { getSupabase, isSupabaseConfigured, newResetSupabase } from '../social/supabase';

export type AuthStatus = 'unconfigured' | 'loading' | 'signedOut' | 'signedIn';

export interface SocialState {
  status: AuthStatus;
  userId: string | null;
  profile: Profile | null;
  feed: FeedPost[];
  feedLoaded: boolean;
  lists: FriendLists;
  /** Sessions posted from this device since launch (the feed covers older ones). */
  postedSessionIds: string[];
  offline: boolean;
  refreshing: boolean;
  /** When the account's recovery code was made; null if it has none, undefined until known. */
  recoveryCodeAt: number | null | undefined;
  /**
   * A recovery code just made (after sign-up, a reset or on request), shown until the user says they've
   * saved it. Memory only: never persisted or logged.
   */
  pendingRecoveryCode: string | null;
}

export interface SocialActions {
  init(): void;
  signIn(username: string, password: string): Promise<void>;
  signUp(username: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  /** Forgot password: set a new one with the recovery code, then sign in. The next code becomes pending. */
  resetPassword(username: string, code: string, password: string): Promise<void>;
  /** Signed in: set a new password and sign out the other devices. */
  changePassword(password: string): Promise<void>;
  /** Make a new recovery code (the old one stops working) and show it. */
  createRecoveryCode(): Promise<void>;
  /** The user has saved the pending code. */
  dismissRecoveryCode(): void;
  /** Delete the account and everything it posted, then sign out. Local history stays. */
  deleteAccount(): Promise<void>;
  /** Drop the current session and listen on the client for the latest keys. */
  reconfigure(): void;
  refresh(): Promise<void>;
  addFriend(username: string): Promise<'sent' | 'accepted'>;
  acceptRequest(friendshipId: string): Promise<void>;
  removeFriendship(friendshipId: string): Promise<void>;
  publish(input: PublishInput): Promise<void>;
  /** Delete your post of this session from the feed. The session itself stays in local history. */
  unpublish(sessionId: string): Promise<void>;
  loadFriend(userId: string): Promise<FriendProfile>;
  loadPost(postId: string): Promise<FeedPost>;
  react(postId: string, emoji: ReactionEmoji, current: ReactionEmoji | null): Promise<void>;
  comment(postId: string, body: string): Promise<void>;
  removeComment(commentId: string): Promise<void>;
  reportComment(commentId: string): Promise<void>;
}

export type SocialStore = SocialState & SocialActions;

const emptyLists: FriendLists = { friends: [], incoming: [], outgoing: [] };

const signedOutState = {
  userId: null,
  profile: null,
  feed: [],
  feedLoaded: false,
  lists: emptyLists,
  postedSessionIds: [],
  offline: false,
  refreshing: false,
  recoveryCodeAt: undefined,
} satisfies Omit<SocialState, 'status' | 'pendingRecoveryCode'>;

export function isSessionPosted(s: SocialState, sessionId: string): boolean {
  return (
    s.postedSessionIds.includes(sessionId) ||
    s.feed.some((p) => p.userId === s.userId && p.localSessionId === sessionId)
  );
}

/** `newResetClient` makes the throwaway client a password reset signs in with (api.resetPassword). */
export function createSocialStore(
  getClient: () => SupabaseClient,
  configured: boolean | (() => boolean),
  newResetClient: () => SupabaseClient = getClient,
) {
  const isConfigured = typeof configured === 'function' ? configured : () => configured;
  let initialized = false;
  let unsubscribe: (() => void) | null = null;
  /** Only the newest refresh may write: an older one that answers late would put back stale lists. */
  let refreshSeq = 0;
  /** The username a reset's pending code belongs to, so signing in as someone else drops it. */
  let pendingResetFor: string | null = null;

  return create<SocialStore>()((set, get) => {
    const requireUser = (): string => {
      const id = get().userId;
      if (!id) throw new api.SocialError('Sign in first.');
      return id;
    };

    const onSignedIn = async (userId: string) => {
      if (get().userId === userId) return;
      // A code made just now (sign-up, reset) belongs to this account, so its date stays.
      const fresh = get().pendingRecoveryCode !== null;
      set({ ...signedOutState, status: 'signedIn', userId, ...(fresh ? { recoveryCodeAt: get().recoveryCodeAt } : null) });
      try {
        const profile = await api.getProfile(getClient(), userId);
        if (get().userId === userId) set({ profile });
      } catch (e) {
        console.warn('[social] profile load failed:', e instanceof Error ? e.message : String(e));
      }
      api
        .recoveryCodeCreatedAt(getClient())
        // A code made meanwhile (sign-up, or a press on "Make a recovery code") is newer than this answer.
        .then((at) => get().userId === userId && get().recoveryCodeAt === undefined && set({ recoveryCodeAt: at }))
        .catch((e: unknown) => console.warn('[social] recovery code check failed:', e instanceof Error ? e.message : String(e)));
      await get().refresh();
    };

    const listen = () => {
      if (!isConfigured() || initialized) return;
      initialized = true;
      const { data } = getClient().auth.onAuthStateChange((_event, session) => {
        // Supabase warns against awaiting client calls inside this callback; defer them.
        setTimeout(() => {
          if (session?.user) {
            onSignedIn(session.user.id).catch(() => {});
          } else {
            set((s) => ({
              ...signedOutState,
              status: 'signedOut',
              // A reset that couldn't sign in still shows its new code on the reset screen.
              pendingRecoveryCode: s.userId ? null : s.pendingRecoveryCode,
            }));
          }
        }, 0);
      });
      unsubscribe = () => data.subscription.unsubscribe();
    };

    return {
      status: isConfigured() ? 'loading' : 'unconfigured',
      ...signedOutState,
      pendingRecoveryCode: null,

      init: listen,

      reconfigure: () => {
        unsubscribe?.();
        unsubscribe = null;
        initialized = false;
        set({ ...signedOutState, status: isConfigured() ? 'loading' : 'unconfigured', pendingRecoveryCode: null });
        listen();
      },

      signIn: (username, password) => {
        // A code left by a reset that couldn't sign in belongs to that account, not this one.
        if (pendingResetFor !== null && pendingResetFor !== api.normalizeUsername(username)) {
          pendingResetFor = null;
          set({ pendingRecoveryCode: null });
        }
        return api.signIn(getClient(), username, password);
      },
      signUp: async (username, password) => {
        const client = getClient();
        await api.signUp(client, username, password);
        // The new account's first code. If this fails, Friends offers to make one later.
        try {
          const code = await api.createRecoveryCode(client);
          set({ pendingRecoveryCode: code, recoveryCodeAt: Date.now() });
        } catch (e) {
          console.warn('[social] recovery code after sign-up failed:', e instanceof Error ? e.message : String(e));
        }
      },
      signOut: () => api.signOut(getClient()),

      resetPassword: async (username, code, password) => {
        const next = await api.resetPassword(newResetClient(), username, code, password);
        if (next !== null) {
          pendingResetFor = api.normalizeUsername(username);
          set({ pendingRecoveryCode: next, recoveryCodeAt: Date.now() });
        }
        try {
          await api.signIn(getClient(), username, password);
        } catch (e) {
          throw new api.SocialError(`Your password is changed, but signing in failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      },

      changePassword: async (password) => {
        requireUser();
        await api.changePassword(getClient(), password);
      },

      createRecoveryCode: async () => {
        const userId = requireUser();
        const code = await api.createRecoveryCode(getClient());
        if (get().userId === userId) set({ pendingRecoveryCode: code, recoveryCodeAt: Date.now() });
      },

      dismissRecoveryCode: () => set({ pendingRecoveryCode: null }),

      deleteAccount: async () => {
        requireUser();
        await api.deleteAccount(getClient());
        set({ ...signedOutState, status: 'signedOut', pendingRecoveryCode: null });
      },

      refresh: async () => {
        const userId = get().userId;
        if (!userId) return;
        const seq = ++refreshSeq;
        set({ refreshing: true });
        const client = getClient();
        const [feed, lists] = await Promise.allSettled([api.fetchFeed(client, 50, userId), api.listFriendships(client, userId)]);
        if (get().userId !== userId || seq !== refreshSeq) return;
        set({
          refreshing: false,
          offline: feed.status === 'rejected' || lists.status === 'rejected',
          ...(feed.status === 'fulfilled' ? { feed: feed.value, feedLoaded: true } : null),
          ...(lists.status === 'fulfilled' ? { lists: lists.value } : null),
        });
      },

      addFriend: async (username) => {
        const result = await api.sendFriendRequest(getClient(), requireUser(), username);
        await get().refresh();
        return result;
      },

      acceptRequest: async (friendshipId) => {
        requireUser();
        await api.acceptRequest(getClient(), friendshipId);
        await get().refresh();
      },

      removeFriendship: async (friendshipId) => {
        requireUser();
        await api.removeFriendship(getClient(), friendshipId);
        await get().refresh();
      },

      publish: async (input) => {
        await api.publishSession(getClient(), requireUser(), input);
        set((s) => ({ postedSessionIds: [...s.postedSessionIds, input.summary.id] }));
        await get().refresh();
      },

      unpublish: async (sessionId) => {
        const userId = requireUser();
        await api.deletePost(getClient(), userId, sessionId);
        set((s) => ({
          postedSessionIds: s.postedSessionIds.filter((id) => id !== sessionId),
          feed: s.feed.filter((p) => !(p.userId === userId && p.localSessionId === sessionId)),
        }));
      },

      loadFriend: (friendId) => api.fetchFriendProfile(getClient(), friendId, get().userId ?? undefined),

      loadPost: (postId) => api.fetchPost(getClient(), postId, get().userId ?? undefined),

      react: async (postId, emoji, current) => {
        const userId = requireUser();
        await api.setReaction(getClient(), userId, postId, current === emoji ? null : emoji);
        await get().refresh();
      },

      comment: async (postId, body) => {
        await api.addComment(getClient(), requireUser(), postId, body);
        await get().refresh();
      },

      removeComment: async (commentId) => {
        requireUser();
        await api.deleteComment(getClient(), commentId);
        await get().refresh();
      },

      reportComment: async (commentId) => {
        await api.reportComment(getClient(), requireUser(), commentId);
        await get().refresh();
      },
    };
  });
}

export const useSocialStore = createSocialStore(getSupabase, isSupabaseConfigured, newResetSupabase);
