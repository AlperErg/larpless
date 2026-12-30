import { Linking } from 'react-native';
import { act, create } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import type { BreakdownEntry, SessionSummary } from '../../src/contracts/domain';
import * as api from '../../src/social/api';
import type { FeedPost, FriendLists } from '../../src/social/api';
import { config, DEFAULT_SETTINGS } from '../../src/config';
import { useAppStore } from '../../src/store/appStore';
import { useNavStore } from '../../src/store/navStore';
import { useSocialStore } from '../../src/store/socialStore';
import type { SocialStore } from '../../src/store/socialStore';
import { SharePanel } from '../../src/ui/components/SharePanel';
import { buildCommands } from '../../src/ui/layout/CommandPalette';
import { PostCard } from '../../src/ui/components/PostCard';
import { FEED_PAGE, FriendsPage } from '../../src/ui/pages/FriendsPage';
import { FriendProfilePage } from '../../src/ui/pages/FriendProfilePage';
import { PRIVACY_URL, TERMS_URL } from '../../src/ui/lib/links';

function textOf(r: ReactTestRenderer): string {
  const out: string[] = [];
  const walk = (n: unknown): void => {
    if (n == null) return;
    if (typeof n === 'string') out.push(n);
    else if (Array.isArray(n)) n.forEach(walk);
    else if (typeof n === 'object' && 'children' in (n as object)) walk((n as { children: unknown }).children);
  };
  walk(r.toJSON());
  return out.join('');
}

function byTestID(r: ReactTestRenderer, id: string, prop = 'onPress'): ReactTestInstance {
  const hits = r.root.findAll((n) => n.props.testID === id && typeof n.props[prop] === 'function');
  if (!hits.length) throw new Error(`no ${id} with ${prop}`);
  return hits[0];
}

const mounted: ReactTestRenderer[] = [];

async function render(el: React.ReactElement): Promise<ReactTestRenderer> {
  let r: ReactTestRenderer;
  await act(async () => {
    r = create(el);
  });
  mounted.push(r!);
  return r!;
}

const original = { ...useSocialStore.getState() };
const noLists: FriendLists = { friends: [], incoming: [], outgoing: [] };

function signedIn(patch: Partial<SocialStore> = {}) {
  useSocialStore.setState({
    status: 'signedIn',
    userId: 'u1',
    profile: { id: 'u1', username: 'ada' },
    feed: [],
    feedLoaded: true,
    lists: noLists,
    postedSessionIds: [],
    offline: false,
    refreshing: false,
    refresh: jest.fn(async () => {}),
    ...patch,
  });
}

const friendPost: FeedPost = {
  id: 'p1',
  userId: 'u2',
  username: 'grace',
  localSessionId: 's1',
  totalS: 5400,
  focusPct: 88,
  pomodoros: 3,
  streak: 4,
  breakdown: [{ key: '0:Physics', label: 'Physics', color: 'purple', seconds: 4800, pct: 88 }],
  caption: 'Mock exam done',
  startedAt: Date.now() - 2 * 3600_000,
  createdAt: Date.now() - 3600_000,
};

const summary: SessionSummary = {
  id: 'sess_1',
  startedAt: Date.now() - 3600_000,
  endedAt: Date.now(),
  totalS: 3600,
  focusS: 3000,
  focusPct: 83,
  breakdown: [],
  pomodoros: 2,
};
const breakdown: BreakdownEntry[] = [{ key: 'm1', label: 'Biology', color: 'green', seconds: 3000, pct: 83 }];

beforeEach(() => {
  jest.useFakeTimers(); // the auth and header fades must not outlive a test
});

afterEach(() => {
  // Unmount before resetting the stores: a mounted page would re-render into the reset status
  // (e.g. 'unconfigured' without Supabase settings) and start a fade on real timers.
  act(() => {
    mounted.splice(0).forEach((r) => r.unmount());
    useSocialStore.setState(original, true);
    useNavStore.setState({ route: 'home', params: {}, paletteOpen: false });
  });
  jest.useRealTimers();
});

describe('FriendsPage', () => {
  it('shows the login form when signed out', async () => {
    act(() => useSocialStore.setState({ status: 'signedOut' }));
    const r = await render(<FriendsPage />);
    expect(r.root.findAll((n) => n.props.testID === 'page-login').length).toBeGreaterThan(0);
    expect(textOf(r)).toContain('Create an account');
  });

  it('offers to turn Friends on while it is off', async () => {
    const updateSettings = jest.fn(async () => {});
    const app = { ...useAppStore.getState() };
    act(() => {
      useAppStore.setState({ settings: DEFAULT_SETTINGS, updateSettings });
      useSocialStore.setState({ status: 'unconfigured' });
    });
    try {
      const r = await render(<FriendsPage />);
      expect(textOf(r)).toContain('Friends is off');
      await act(async () => byTestID(r, 'friends-enable').props.onPress());
      expect(updateSettings).toHaveBeenCalledWith({ friendsEnabled: true });
      const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
      await act(async () => byTestID(r, 'friends-privacy').props.onPress());
      expect(openURL).toHaveBeenCalledWith(PRIVACY_URL);
      openURL.mockRestore();
    } finally {
      act(() => useAppStore.setState(app, true));
    }
  });

  it('points to "Use your own server" when on without a server', async () => {
    const app = { ...useAppStore.getState() };
    const hosted = { ...config.HOSTED_SUPABASE };
    Object.assign(config.HOSTED_SUPABASE, { url: '', publishableKey: '' });
    act(() => {
      useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, friendsEnabled: true } });
      useSocialStore.setState({ status: 'unconfigured' });
    });
    try {
      const r = await render(<FriendsPage />);
      expect(textOf(r)).toContain('Use your own server');
      await act(async () => byTestID(r, 'login-open-settings').props.onPress());
      expect(useNavStore.getState().route).toBe('settings');
    } finally {
      Object.assign(config.HOSTED_SUPABASE, hosted);
      act(() => useAppStore.setState(app, true));
    }
  });

  it('opens a create-account screen and submits the new account', async () => {
    const signUp = jest.fn(async () => {});
    act(() => useSocialStore.setState({ status: 'signedOut', signUp }));
    const r = await render(<FriendsPage />);
    await act(async () => byTestID(r, 'login-create').props.onPress());
    expect(r.root.findAll((n) => n.props.testID === 'page-signup').length).toBeGreaterThan(0);
    expect(textOf(r)).toContain('Create account');
    await act(async () => byTestID(r, 'signup-username', 'onChangeText').props.onChangeText('ada_l'));
    expect(textOf(r)).toContain('@ada_l');
    await act(async () => byTestID(r, 'signup-password', 'onChangeText').props.onChangeText('secret1'));
    await act(async () => byTestID(r, 'signup-confirm', 'onChangeText').props.onChangeText('secret1'));
    await act(async () => byTestID(r, 'signup-submit').props.onPress());
    expect(signUp).toHaveBeenCalledWith('ada_l', 'secret1');
  });

  it('sign-up states the terms and age, and links the terms and privacy policy', async () => {
    act(() => useSocialStore.setState({ status: 'signedOut' }));
    const r = await render(<FriendsPage />);
    await act(async () => byTestID(r, 'login-create').props.onPress());
    expect(textOf(r)).toContain("By creating an account, you agree to the Terms of Use and confirm you're 16 or older.");
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    try {
      await act(async () => byTestID(r, 'signup-terms').props.onPress());
      await act(async () => byTestID(r, 'signup-privacy').props.onPress());
      expect(openURL.mock.calls.map((c) => c[0])).toEqual([TERMS_URL, PRIVACY_URL]);
    } finally {
      openURL.mockRestore();
    }
  });

  it('stays on create-account when the passwords differ', async () => {
    const signUp = jest.fn(async () => {});
    act(() => useSocialStore.setState({ status: 'signedOut', signUp }));
    const r = await render(<FriendsPage />);
    await act(async () => byTestID(r, 'login-create').props.onPress());
    await act(async () => byTestID(r, 'signup-password', 'onChangeText').props.onChangeText('secret1'));
    await act(async () => byTestID(r, 'signup-confirm', 'onChangeText').props.onChangeText('nope'));
    await act(async () => byTestID(r, 'signup-submit').props.onPress());
    expect(signUp).not.toHaveBeenCalled();
    expect(textOf(r)).toContain("Those passwords don't match.");
  });

  it('resets a forgotten password with a recovery code from the sign-in screen', async () => {
    const resetPassword = jest.fn(async () => {});
    act(() => useSocialStore.setState({ status: 'signedOut', resetPassword }));
    const r = await render(<FriendsPage />);
    await act(async () => byTestID(r, 'login-forgot').props.onPress());
    expect(r.root.findAll((n) => n.props.testID === 'page-reset').length).toBeGreaterThan(0);
    expect(textOf(r)).toContain('support@larpless.app');
    await act(async () => byTestID(r, 'reset-username', 'onChangeText').props.onChangeText('ada'));
    await act(async () => byTestID(r, 'reset-code', 'onChangeText').props.onChangeText('7KQ2M-9XWZT-0B4RD-HN3VE'));
    await act(async () => byTestID(r, 'reset-password', 'onChangeText').props.onChangeText('Secret-12'));
    await act(async () => byTestID(r, 'reset-confirm', 'onChangeText').props.onChangeText('Secret-1'));
    await act(async () => byTestID(r, 'reset-submit').props.onPress());
    expect(resetPassword).not.toHaveBeenCalled();
    expect(textOf(r)).toContain("Those passwords don't match.");
    await act(async () => byTestID(r, 'reset-confirm', 'onChangeText').props.onChangeText('Secret-12'));
    await act(async () => byTestID(r, 'reset-submit').props.onPress());
    expect(resetPassword).toHaveBeenCalledWith('ada', '7KQ2M-9XWZT-0B4RD-HN3VE', 'Secret-12');
    await act(async () => byTestID(r, 'reset-signin').props.onPress());
    expect(r.root.findAll((n) => n.props.testID === 'page-login').length).toBeGreaterThan(0);
  });

  it('a reset that changed the password but could not sign in still shows the new code', async () => {
    const resetPassword = jest.fn(async () => {
      useSocialStore.setState({ pendingRecoveryCode: 'NEXT0-NEXT0-NEXT0-NEXT0' });
      throw new Error('Your password is changed, but signing in failed: offline');
    });
    act(() => useSocialStore.setState({ status: 'signedOut', resetPassword }));
    act(() => useNavStore.setState({ route: 'feed', params: { auth: 'reset' } }));
    const r = await render(<FriendsPage />);
    await act(async () => byTestID(r, 'reset-username', 'onChangeText').props.onChangeText('ada'));
    await act(async () => byTestID(r, 'reset-code', 'onChangeText').props.onChangeText('7KQ2M-9XWZT-0B4RD-HN3VE'));
    await act(async () => byTestID(r, 'reset-password', 'onChangeText').props.onChangeText('Secret-12'));
    await act(async () => byTestID(r, 'reset-confirm', 'onChangeText').props.onChangeText('Secret-12'));
    await act(async () => byTestID(r, 'reset-submit').props.onPress());
    expect(textOf(r)).toContain('Your password is changed, but signing in failed');
    expect(textOf(r)).toContain('NEXT0-NEXT0-NEXT0-NEXT0');
  });

  it('on your own server, the reset screen points to admin_issue_recovery_code instead of email', async () => {
    const app = { ...useAppStore.getState() };
    act(() => {
      useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, friendsEnabled: true, supabaseUrl: 'https://x.supabase.co', supabaseKey: 'sb_publishable_x' } });
      useSocialStore.setState({ status: 'signedOut' });
      useNavStore.setState({ route: 'feed', params: { auth: 'reset' } });
    });
    try {
      const r = await render(<FriendsPage />);
      expect(textOf(r)).toContain('admin_issue_recovery_code');
      expect(textOf(r)).not.toContain('support@larpless.app');
    } finally {
      act(() => useAppStore.setState(app, true));
    }
  });

  it('shows a new recovery code until you say you saved it', async () => {
    act(() => signedIn({ pendingRecoveryCode: '7KQ2M-9XWZT-0B4RD-HN3VE', recoveryCodeAt: Date.now() }));
    const r = await render(<FriendsPage />);
    expect(textOf(r)).toContain('Save your recovery code');
    expect(textOf(r)).toContain('7KQ2M-9XWZT-0B4RD-HN3VE');
    expect(textOf(r)).toContain('@ada');
    await act(async () => byTestID(r, 'recovery-code-done').props.onPress());
    expect(useSocialStore.getState().pendingRecoveryCode).toBeNull();
    expect(textOf(r)).not.toContain('7KQ2M-9XWZT-0B4RD-HN3VE');
    expect(r.root.findAll((n) => n.props.testID === 'recovery-missing')).toHaveLength(0);
  });

  it('offers a recovery code to an account that has none, and shows why making one failed', async () => {
    const createRecoveryCode = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(new Error("This Friends server doesn't have recovery codes yet."))
      .mockImplementationOnce(async () => {
        useSocialStore.setState({ pendingRecoveryCode: '7KQ2M-9XWZT-0B4RD-HN3VE', recoveryCodeAt: Date.now() });
      });
    act(() => signedIn({ recoveryCodeAt: null, createRecoveryCode }));
    const r = await render(<FriendsPage />);
    expect(textOf(r)).toContain('Make a recovery code.');
    await act(async () => byTestID(r, 'recovery-make').props.onPress());
    expect(textOf(r)).toContain("doesn't have recovery codes yet");
    await act(async () => byTestID(r, 'recovery-make').props.onPress());
    expect(textOf(r)).toContain('7KQ2M-9XWZT-0B4RD-HN3VE');
  });

  it('says nothing about recovery codes while it is unknown whether the account has one', async () => {
    act(() => signedIn({ recoveryCodeAt: undefined }));
    const r = await render(<FriendsPage />);
    expect(r.root.findAll((n) => n.props.testID === 'recovery-missing' || n.props.testID === 'recovery-code-card')).toHaveLength(0);
  });

  it('signs out from the friends header', async () => {
    const signOut = jest.fn(async () => {});
    act(() => signedIn({ signOut }));
    const r = await render(<FriendsPage />);
    await act(async () => byTestID(r, 'friends-signout').props.onPress());
    expect(signOut).toHaveBeenCalled();
  });

  it('surfaces sign-in errors inline', async () => {
    const signIn = jest.fn(async () => {
      throw new Error('Wrong username or password.');
    });
    act(() => useSocialStore.setState({ status: 'signedOut', signIn }));
    const r = await render(<FriendsPage />);
    await act(async () => byTestID(r, 'login-username', 'onChangeText').props.onChangeText('ada'));
    await act(async () => byTestID(r, 'login-password', 'onChangeText').props.onChangeText('pw'));
    await act(async () => byTestID(r, 'login-submit').props.onPress());
    expect(signIn).toHaveBeenCalledWith('ada', 'pw');
    expect(textOf(r)).toContain('Wrong username or password.');
  });

  it('renders friends’ posts with stats, breakdown and an offline tag', async () => {
    act(() => signedIn({ feed: [friendPost], offline: true, lists: { ...noLists, friends: [] } }));
    const r = await render(<FriendsPage />);
    const t = textOf(r);
    expect(t).toContain('Signed in as @ada');
    expect(t).toContain('@grace');
    expect(t).toContain('1h 30m');
    expect(t).toContain('88%');
    expect(t).toContain('Physics');
    expect(t).toContain('Mock exam done');
    expect(t).toContain('Offline');
  });

  it('a friend’s malformed post still renders alongside the others', async () => {
    const bad = api.toFeedPost({
      id: 'p2',
      user_id: 'u3',
      local_session_id: 's2',
      total_s: 60,
      focus_pct: 50,
      pomodoros: 0,
      streak: 0,
      breakdown: [
        { label: 'Maths', color: 'nope', seconds: 30, pct: 50 },
        { label: { x: 1 }, color: 'blue', seconds: 30, pct: 50 },
      ],
      caption: 'bad post',
      started_at: '2026-10-09T13:00:00Z',
      created_at: '2026-10-09T13:30:00Z',
      profiles: { username: 'mallory' },
    });
    act(() => signedIn({ feed: [bad, friendPost], lists: { ...noLists, friends: [] } }));
    const r = await render(<FriendsPage />);
    const t = textOf(r);
    expect(t).not.toContain('hit a snag');
    expect(t).toContain('@mallory');
    expect(t).toContain('Maths');
    expect(t).toContain('@grace');
    expect(t).toContain('Physics');
  });

  it('mounts the feed a page at a time, with Show more for the rest', async () => {
    const feed = Array.from({ length: FEED_PAGE * 2 + 3 }, (_, i) => ({ ...friendPost, id: `p${i}` }));
    act(() => signedIn({ feed, lists: { ...noLists, friends: [] } }));
    const r = await render(<FriendsPage />);
    const posts = () => r.root.findAll((n) => typeof n.props.testID === 'string' && /^post-p\d+$/.test(n.props.testID) && n.type === PostCard);
    expect(posts()).toHaveLength(FEED_PAGE);
    expect(textOf(r)).toContain(`Show ${FEED_PAGE} more`);
    act(() => byTestID(r, 'feed-more').props.onPress());
    expect(posts()).toHaveLength(FEED_PAGE * 2);
    expect(textOf(r)).toContain('Show 3 more');
    act(() => byTestID(r, 'feed-more').props.onPress());
    expect(posts()).toHaveLength(feed.length);
    expect(r.root.findAll((n) => n.props.testID === 'feed-more')).toHaveLength(0);
  });

  it('shows the empty state and incoming requests with Accept', async () => {
    const acceptRequest = jest.fn(async () => {});
    act(() =>
      signedIn({
        acceptRequest,
        lists: {
          friends: [],
          incoming: [{ id: 'f1', status: 'pending', direction: 'incoming', other: { id: 'u3', username: 'linus' } }],
          outgoing: [],
        },
      }),
    );
    const r = await render(<FriendsPage />);
    expect(textOf(r)).toContain('Add friends to see their sessions here.');
    expect(textOf(r)).toContain('Friends · 1 new');
    await act(async () => byTestID(r, 'friends-tab-friends').props.onPress());
    expect(textOf(r)).toContain('@linus');
    await act(async () => byTestID(r, 'accept-linus').props.onPress());
    expect(acceptRequest).toHaveBeenCalledWith('f1');
  });

  it('adds a friend by username and reports the result', async () => {
    const addFriend = jest.fn(async () => 'sent' as const);
    act(() => signedIn({ addFriend }));
    const r = await render(<FriendsPage />);
    await act(async () => byTestID(r, 'friends-tab-friends').props.onPress());
    await act(async () => byTestID(r, 'friend-username', 'onChangeText').props.onChangeText('@grace'));
    await act(async () => byTestID(r, 'friend-send').props.onPress());
    expect(addFriend).toHaveBeenCalledWith('grace');
    expect(textOf(r)).toContain('Request sent to @grace.');
  });

  it('opens a friend’s profile from the feed and from the friends list', async () => {
    act(() =>
      signedIn({
        feed: [friendPost],
        lists: {
          friends: [{ id: 'f1', status: 'accepted', direction: 'outgoing', other: { id: 'u2', username: 'grace' } }],
          incoming: [],
          outgoing: [],
        },
      }),
    );
    const r = await render(<FriendsPage />);
    await act(async () => byTestID(r, 'post-p1-author').props.onPress());
    expect(useNavStore.getState()).toMatchObject({ route: 'profile', params: { userId: 'u2' } });

    act(() => useNavStore.setState({ route: 'feed', params: {} }));
    await act(async () => byTestID(r, 'friends-tab-friends').props.onPress());
    await act(async () => byTestID(r, 'friend-grace-open').props.onPress());
    expect(useNavStore.getState()).toMatchObject({ route: 'profile', params: { userId: 'u2' } });
  });

  it('shows one comment until View comments, and can react', async () => {
    const react = jest.fn(async () => {});
    const comments = [
      { id: 'c1', postId: 'p1', userId: 'u2', username: 'grace', body: 'First', hidden: false, createdAt: Date.now() - 2000 },
      { id: 'c2', postId: 'p1', userId: 'u3', username: 'linus', body: 'Second', hidden: false, createdAt: Date.now() - 1000 },
    ];
    act(() => signedIn({ feed: [{ ...friendPost, comments, commentCount: 12, reactions: [{ emoji: '🔥', count: 1 }], myReaction: null }], react }));
    const r = await render(<FriendsPage />);
    expect(textOf(r)).toContain('Second');
    expect(textOf(r)).not.toContain('First');
    expect(textOf(r)).toContain('View 2 comments');
    await act(async () => byTestID(r, 'post-p1-comments-more').props.onPress());
    expect(textOf(r)).toContain('First');
    expect(textOf(r)).toContain('Showing the 10 most recent comments');
    await act(async () => byTestID(r, 'post-p1-react-🔥').props.onPress());
    expect(react).toHaveBeenCalledWith('p1', '🔥', null);
  });

  it('hides the comment box once a post has 20 comments', async () => {
    act(() => signedIn({ feed: [{ ...friendPost, comments: [], commentCount: 20 }] }));
    const r = await render(<FriendsPage />);
    expect(textOf(r)).toContain('This post already has 20 comments.');
    expect(r.root.findAll((n) => n.props.testID === 'post-p1-comment')).toHaveLength(0);
  });
});

describe('FriendProfilePage', () => {
  it('shows a friend’s shared sessions and opens one read-only', async () => {
    const loadFriend = jest.fn(async () => ({
      profile: { id: 'u2', username: 'grace' },
      posts: [friendPost],
      streak: 4,
      totalS: 5400,
    }));
    const loadPost = jest.fn(async () => friendPost);
    act(() => {
      signedIn({ loadFriend, loadPost });
      useNavStore.setState({ route: 'profile', params: { userId: 'u2' } });
    });
    const r = await render(<FriendProfilePage />);
    expect(textOf(r)).toContain('@grace');
    expect(textOf(r)).toContain('4 day streak');
    expect(textOf(r)).toContain('1h 30m shared');
    expect(textOf(r)).toContain('Physics');
    await act(async () => byTestID(r, 'post-p1-open').props.onPress());
    expect(useNavStore.getState()).toMatchObject({ route: 'profile', params: { userId: 'u2', postId: 'p1' } });
  });
});

describe('account commands', () => {
  it('puts sign-in, create account and sign-out on the command palette', () => {
    const signedOut = buildCommands({ status: 'idle', demoFast: false, hasSummary: false, devTools: false, auth: 'signedOut' });
    expect(signedOut.map((c) => c.id)).toEqual(expect.arrayContaining(['sign-in', 'create-account']));
    act(() => signedOut.find((c) => c.id === 'create-account')?.run());
    expect(useNavStore.getState()).toMatchObject({ route: 'feed', params: { auth: 'signUp' } });

    const signedInCmds = buildCommands({
      status: 'idle',
      demoFast: false,
      hasSummary: false,
      devTools: false,
      auth: 'signedIn',
      username: 'ada',
    });
    expect(signedInCmds.find((c) => c.id === 'sign-out')).toMatchObject({ title: 'Sign out', hint: '@ada' });
  });
});

describe('SharePanel', () => {
  it('asks you to sign in when signed out', async () => {
    act(() => useSocialStore.setState({ status: 'signedOut' }));
    const r = await render(<SharePanel summary={summary} breakdown={breakdown} focusPct={83} />);
    expect(textOf(r)).toContain('Sign in to share');
  });

  it('renders nothing when Supabase is unconfigured', async () => {
    act(() => useSocialStore.setState({ status: 'unconfigured' }));
    const r = await render(<SharePanel summary={summary} breakdown={breakdown} focusPct={83} />);
    expect(r.toJSON()).toBeNull();
  });

  it('posts the summary stats with the caption', async () => {
    const publish = jest.fn(async () => {});
    act(() => signedIn({ publish }));
    const r = await render(<SharePanel summary={summary} breakdown={breakdown} focusPct={83} />);
    await act(async () => byTestID(r, 'share-caption', 'onChangeText').props.onChangeText('Cells!'));
    await act(async () => byTestID(r, 'share-post').props.onPress());
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ summary, breakdown, focusPct: 83, caption: 'Cells!' }));
  });

  it('shows Posted once the session is in the feed', async () => {
    act(() => signedIn({ postedSessionIds: ['sess_1'] }));
    const r = await render(<SharePanel summary={summary} breakdown={breakdown} focusPct={83} />);
    expect(textOf(r)).toContain("Posted to your friends' feed.");
  });
});
