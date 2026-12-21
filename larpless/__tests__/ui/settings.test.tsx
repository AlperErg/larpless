import AsyncStorage from '@react-native-async-storage/async-storage';
import { Linking } from 'react-native';
import { act, create } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { config, DEFAULT_SETTINGS } from '../../src/config';
import type { Settings } from '../../src/contracts/domain';
import { initialAppState, useAppStore } from '../../src/store/appStore';
import { useNavStore } from '../../src/store/navStore';
import { initialSessionState, useSessionStore } from '../../src/store/sessionStore';
import { useSocialStore } from '../../src/store/socialStore';
import { mockNowPlaying } from '../../src/native/mock/nowPlaying';
import { isSupabaseConfigured, setSupabaseCredentials } from '../../src/social/supabase';
import { SettingsPage } from '../../src/ui/pages/SettingsPage';
import { APP_VERSION, GUIDE_URL, PRIVACY_URL, TERMS_URL } from '../../src/ui/lib/links';

function render(): ReactTestRenderer {
  let r: ReactTestRenderer;
  act(() => {
    r = create(<SettingsPage />);
  });
  return r!;
}

/** First element matching `match` that has `prop` as a function (the composite, not its host view). */
function find(root: ReactTestInstance, match: (n: ReactTestInstance) => boolean, prop = 'onPress'): ReactTestInstance {
  const hit = root.findAll((n) => match(n) && typeof n.props[prop] === 'function')[0];
  if (!hit) throw new Error(`nothing matched with ${prop}`);
  return hit;
}
const byTestID = (r: ReactTestRenderer, id: string, prop = 'onPress') => find(r.root, (n) => n.props.testID === id, prop);
const byLabel = (root: ReactTestInstance, label: string) => find(root, (n) => n.props.accessibilityLabel === label);
const byID = (r: ReactTestRenderer, id: string) => r.root.findAll((n) => n.props.testID === id)[0];

/** Press, then let updateSettings' AsyncStorage write settle. */
async function press(el: ReactTestInstance) {
  await act(async () => {
    el.props.onPress();
  });
}

async function type(r: ReactTestRenderer, id: string, text: string, commit: 'onBlur' | 'onSubmitEditing') {
  act(() => byTestID(r, id, 'onChangeText').props.onChangeText(text));
  // Re-query: the commit handler closes over the state the keystroke just set.
  await act(async () => {
    byTestID(r, id, commit).props[commit]();
  });
}

function textOf(node: ReactTestInstance | ReactTestRenderer): string {
  const out: string[] = [];
  const walk = (n: unknown): void => {
    if (n == null) return;
    if (typeof n === 'string') out.push(n);
    else if (Array.isArray(n)) n.forEach(walk);
    else if (typeof n === 'object' && 'children' in (n as object)) walk((n as { children: unknown }).children);
  };
  walk('toJSON' in node ? node.toJSON() : node);
  return out.join('');
}

const settings = () => useAppStore.getState().settings;
const stored = async (): Promise<Partial<Settings>> => JSON.parse((await AsyncStorage.getItem('fl:settings')) ?? '{}');
const settingsWrites = () => (AsyncStorage.setItem as jest.Mock).mock.calls.filter((c) => c[0] === 'fl:settings').length;
/** accessibilityState of the pressable behind a chip or switch. */
const a11y = (r: ReactTestRenderer, id: string) => r.root.findAll((n) => n.props.testID === id && n.props.accessibilityState)[0].props.accessibilityState;
const isSelected = (r: ReactTestRenderer, id: string) => a11y(r, id).selected === true;
const isOn = (r: ReactTestRenderer, id: string) => a11y(r, id).checked === true;

const actionsBackup = { session: { ...useSessionStore.getState() }, app: { ...useAppStore.getState() }, social: { ...useSocialStore.getState() } };

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

/** The committed build's hosted Friends server; each test starts without one and sets it when needed. */
const hostedBackup = { ...config.HOSTED_SUPABASE };

beforeEach(async () => {
  jest.useFakeTimers(); // the Switch animation must not run past the test
  Object.assign(config.HOSTED_SUPABASE, { url: '', publishableKey: '' });
  await AsyncStorage.clear();
  (AsyncStorage.setItem as jest.Mock).mockClear();
});

afterEach(() => {
  jest.useRealTimers();
  Object.assign(config.HOSTED_SUPABASE, hostedBackup);
  setSupabaseCredentials('', '');
  act(() => {
    useSessionStore.setState({ ...actionsBackup.session, ...initialSessionState });
    useAppStore.setState({ ...actionsBackup.app, ...initialAppState });
    useNavStore.setState({ route: 'home', params: {}, paletteOpen: false });
    useSocialStore.setState(actionsBackup.social, true);
  });
});

describe('Settings page', () => {
  it('Custom pomodoro opens a study/break editor whose −/+ save the minutes', async () => {
    const r = render();
    expect(byID(r, 'settings-pomodoro-custom-focus')).toBeUndefined();
    await press(byTestID(r, 'settings-pomodoro-custom'));
    expect(settings().pomodoroDefault).toBe('custom');
    expect(byID(r, 'settings-pomodoro-custom-focus')).toBeDefined();

    // Study steps by 5 (45 → 40 → 35), break by 1 (15 → 16).
    await press(byTestID(r, 'settings-pomodoro-custom-focus-minus'));
    await press(byTestID(r, 'settings-pomodoro-custom-focus-minus'));
    await press(byTestID(r, 'settings-pomodoro-custom-break-plus'));
    expect(settings().pomodoroCustom).toEqual({ focusMin: 35, breakMin: 16 });
    expect(textOf(byID(r, 'settings-pomodoro-custom-focus'))).toContain('35');
    expect(await stored()).toMatchObject({ pomodoroDefault: 'custom', pomodoroCustom: { focusMin: 35, breakMin: 16 } });
  });

  it('focus and sound choices apply at once, persist, and show as selected', async () => {
    const r = render();
    expect(isSelected(r, 'settings-strictness-1')).toBe(true);
    expect(isSelected(r, 'settings-power-medium')).toBe(true);

    await press(byTestID(r, 'settings-power-eco'));
    await press(byTestID(r, 'settings-strictness-5'));
    await press(byTestID(r, 'settings-pomodoro-25/5'));
    await press(byTestID(r, 'settings-sound-rain'));
    await press(byTestID(r, 'settings-demoFast'));
    await press(byTestID(r, 'settings-webcam'));
    await press(byTestID(r, 'settings-sounds'));
    await press(byTestID(r, 'settings-pomodoro-countdown'));

    const expected = {
      powerProfile: 'eco',
      strictness: 5,
      pomodoroDefault: '25/5',
      defaultSound: 'rain',
      demoFast: true,
      webcamEnabled: false,
      soundsEnabled: false,
      pomodoroShowRemaining: false,
    };
    expect(settings()).toMatchObject(expected);
    expect(await stored()).toMatchObject(expected);
    expect(isSelected(r, 'settings-power-eco')).toBe(true);
    expect(isSelected(r, 'settings-power-medium')).toBe(false);
    expect(isSelected(r, 'settings-strictness-5')).toBe(true);
    expect(isSelected(r, 'settings-strictness-1')).toBe(false);
    expect(isSelected(r, 'settings-pomodoro-25/5')).toBe(true);
    expect(isSelected(r, 'settings-sound-rain')).toBe(true);
    expect(isOn(r, 'settings-demoFast')).toBe(true);
    expect(isOn(r, 'settings-webcam')).toBe(false);

    await press(byTestID(r, 'settings-webcam'));
    expect(settings().webcamEnabled).toBe(true);
    expect((await stored()).webcamEnabled).toBe(true);
    act(() => r.unmount());
  });

  it('now playing switch persists the flag and never stores a track title', async () => {
    const r = render();
    expect(isOn(r, 'settings-now-playing')).toBe(true);

    await press(byTestID(r, 'settings-now-playing'));
    expect(settings().nowPlayingEnabled).toBe(false);
    expect((await stored()).nowPlayingEnabled).toBe(false);
    expect(mockNowPlaying.enabled).toBe(false);
    expect(mockNowPlaying).not.toHaveProperty('title');
    expect(await AsyncStorage.getItem('fl:settings')).not.toContain('artist');

    await press(byTestID(r, 'settings-now-playing'));
    expect(settings().nowPlayingEnabled).toBe(true);
    expect(mockNowPlaying.enabled).toBe(true);
    act(() => r.unmount());
  });

  it('volume: − and + step by 10 %, a bar step sets it directly, and it stays within 0–100 %', async () => {
    const r = render();
    const bar = byID(r, 'settings-volume');
    expect(textOf(bar)).toContain('50%');

    await press(byLabel(bar, '+'));
    expect(settings().volume).toBe(0.6); // rounded, not 0.6000000000000001
    expect(textOf(bar)).toContain('60%');

    await press(byLabel(bar, 'Volume 30%'));
    expect(settings().volume).toBe(0.3);
    for (let i = 0; i < 4; i++) await press(byLabel(bar, '−'));
    expect(settings().volume).toBe(0);

    await press(byLabel(bar, 'Volume 100%'));
    await press(byLabel(bar, '+'));
    expect(settings().volume).toBe(1);
    expect((await stored()).volume).toBe(1);
    act(() => r.unmount());
  });

  it('volume changes reach the live session’s sound, but not when no session is running', async () => {
    const setVolume = jest.fn();
    act(() => useSessionStore.setState({ setVolume }));
    const r = render();
    const bar = byID(r, 'settings-volume');

    await press(byLabel(bar, '+'));
    expect(setVolume).not.toHaveBeenCalled();

    for (const status of ['running', 'paused', 'break'] as const) {
      act(() => useSessionStore.setState({ status }));
      await press(byLabel(bar, '+'));
    }
    expect(setVolume.mock.calls).toEqual([[0.7], [0.8], [0.9]]);
    act(() => r.unmount());
  });

  it('model and Ollama URL save on blur or Enter, trimmed; blank or unchanged values are ignored', async () => {
    const r = render();

    await type(r, 'settings-model', '  llava:7b  ', 'onBlur');
    expect(settings().model).toBe('llava:7b');
    expect((await stored()).model).toBe('llava:7b');

    await type(r, 'settings-url', 'http://localhost:11500 ', 'onSubmitEditing');
    expect(settings().ollamaUrl).toBe('http://localhost:11500');

    const writes = settingsWrites();
    await type(r, 'settings-model', '   ', 'onBlur');
    await type(r, 'settings-url', 'http://localhost:11500', 'onBlur');
    expect(settingsWrites()).toBe(writes);
    expect(settings()).toMatchObject({ model: 'llava:7b', ollamaUrl: 'http://localhost:11500' });
    act(() => r.unmount());
  });

  it('rejects an Ollama URL that is not on this computer', async () => {
    const r = render();
    const writes = settingsWrites();

    await type(r, 'settings-url', 'https://example.com', 'onBlur');
    expect(settingsWrites()).toBe(writes);
    expect(settings().ollamaUrl).toBe('http://127.0.0.1:11434');
    expect(r.root.findAllByProps({ testID: 'settings-url-error' }).length).toBeGreaterThan(0);

    await type(r, 'settings-url', 'http://127.0.0.1:11500', 'onBlur');
    expect(settings().ollamaUrl).toBe('http://127.0.0.1:11500');
    expect(r.root.findAllByProps({ testID: 'settings-url-error' })).toHaveLength(0);
    act(() => r.unmount());
  });

  it('saves the Supabase URL and publishable key together', async () => {
    const r = render();

    await type(r, 'settings-supabase-url', ' https://example.supabase.co ', 'onBlur');
    expect(settings()).toMatchObject({ supabaseUrl: 'https://example.supabase.co', supabaseKey: '' });

    await type(r, 'settings-supabase-key', ' anon-key ', 'onBlur');
    expect(settings()).toMatchObject({ supabaseUrl: 'https://example.supabase.co', supabaseKey: 'anon-key' });
    expect(await stored()).toMatchObject({ supabaseUrl: 'https://example.supabase.co', supabaseKey: 'anon-key' });
    act(() => r.unmount());
  });

  it('refuses a secret key in the publishable key field', async () => {
    const r = render();
    await type(r, 'settings-supabase-url', 'https://example.supabase.co', 'onBlur');
    await type(r, 'settings-supabase-key', 'sb_secret_abc', 'onBlur');
    expect(settings().supabaseKey).toBe('');
    expect(textOf(r)).toContain("That's a secret key");

    await type(r, 'settings-supabase-key', 'sb_publishable_abc', 'onBlur');
    expect(settings().supabaseKey).toBe('sb_publishable_abc');
    expect(r.root.findAll((n) => n.props.testID === 'settings-supabase-key-error')).toHaveLength(0);
    act(() => r.unmount());
  });

  it('Friends is off by default and only connects once turned on', async () => {
    const r = render();
    expect(isOn(r, 'settings-friends-enabled')).toBe(false);
    await type(r, 'settings-supabase-url', 'https://example.supabase.co', 'onBlur');
    await type(r, 'settings-supabase-key', 'anon-key', 'onBlur');
    expect(isSupabaseConfigured()).toBe(false);

    await press(byTestID(r, 'settings-friends-enabled'));
    expect(settings().friendsEnabled).toBe(true);
    expect(await stored()).toMatchObject({ friendsEnabled: true });
    expect(isSupabaseConfigured()).toBe(true);

    await press(byTestID(r, 'settings-friends-enabled'));
    expect(isSupabaseConfigured()).toBe(false);
    act(() => r.unmount());
  });

  it('uses the hosted server unless "Use your own server" is filled in', async () => {
    Object.assign(config.HOSTED_SUPABASE, { url: 'https://hosted.supabase.co', publishableKey: 'hosted-key' });
    const r = render();
    expect(isOn(r, 'settings-own-server')).toBe(false);
    expect(r.root.findAll((n) => n.props.testID === 'settings-supabase-url')).toHaveLength(0);

    await press(byTestID(r, 'settings-friends-enabled'));
    expect(isSupabaseConfigured()).toBe(true);

    await press(byTestID(r, 'settings-own-server'));
    await type(r, 'settings-supabase-url', 'https://own.supabase.co', 'onBlur');
    await type(r, 'settings-supabase-key', 'own-key', 'onBlur');
    expect(settings()).toMatchObject({ supabaseUrl: 'https://own.supabase.co', supabaseKey: 'own-key' });

    // Switching back clears the own project, so the hosted one applies again.
    await press(byTestID(r, 'settings-own-server'));
    expect(settings()).toMatchObject({ supabaseUrl: '', supabaseKey: '' });
    expect(r.root.findAll((n) => n.props.testID === 'settings-supabase-url')).toHaveLength(0);
    expect(isSupabaseConfigured()).toBe(true);
    act(() => r.unmount());
  });

  it('About shows the version and opens the guide, feedback, the privacy policy and the terms', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    try {
      const r = render();
      expect(textOf(byID(r, 'settings-version'))).toBe(APP_VERSION);
      await press(byTestID(r, 'settings-guide'));
      await press(byTestID(r, 'settings-feedback'));
      await press(byTestID(r, 'settings-privacy'));
      await press(byTestID(r, 'settings-terms'));
      expect(openURL.mock.calls.map((c) => c[0] as string)).toEqual([
        GUIDE_URL,
        expect.stringContaining(`/issues/new?template=feedback.yml&version=${APP_VERSION}`),
        PRIVACY_URL,
        TERMS_URL,
      ]);
      act(() => r.unmount());
    } finally {
      openURL.mockRestore();
    }
  });

  it('follows settings changed elsewhere, e.g. loaded after the page opened', () => {
    const r = render();
    act(() => useAppStore.setState({ settings: { ...DEFAULT_SETTINGS, model: 'gemma3:4b', strictness: 10, webcamEnabled: false } }));
    expect(byTestID(r, 'settings-model', 'onChangeText').props.value).toBe('gemma3:4b');
    expect(isSelected(r, 'settings-strictness-10')).toBe(true);
    expect(isOn(r, 'settings-webcam')).toBe(false);
    act(() => r.unmount());
  });

  it('shows the Ollama status; Retry re-checks, disables itself meanwhile and survives a failure', async () => {
    let finish!: (ok: boolean) => void;
    const refreshOllama = jest.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = (ok) => (ok ? resolve() : reject(new Error('down')));
        }),
    );
    act(() => useSessionStore.setState({ refreshOllama, ollama: { status: 'down', model: 'qwen3-vl:4b' } }));
    const r = render();
    expect(textOf(byID(r, 'settings-ollama'))).toContain('Ollama offline');

    await press(byLabel(r.root, 'Retry'));
    expect(refreshOllama).toHaveBeenCalledTimes(1);
    expect(byLabel(r.root, 'Checking…').props.disabled).toBe(true);

    await act(async () => {
      useSessionStore.setState({ ollama: { status: 'ok', model: 'qwen3-vl:4b' } });
      finish(true);
    });
    expect(byLabel(r.root, 'Retry').props.disabled).toBeFalsy();
    expect(textOf(byID(r, 'settings-ollama'))).toContain('qwen3-vl:4b ready');

    await press(byLabel(r.root, 'Retry'));
    await act(async () => finish(false));
    expect(byLabel(r.root, 'Retry').props.disabled).toBeFalsy();
    act(() => r.unmount());
  });

  it('Dev tools and onboarding open from Settings, and a rerun clears onboarded', async () => {
    useAppStore.setState({ settings: { ...useAppStore.getState().settings, onboarded: true } });
    const r = render();
    await press(byTestID(r, 'settings-devtools'));
    expect(useNavStore.getState().route).toBe('dev');
    await press(byTestID(r, 'settings-onboarding'));
    expect(useNavStore.getState().route).toBe('onboarding');
    expect(useAppStore.getState().settings.onboarded).toBe(false);
    act(() => r.unmount());
  });

  it('a failed save is logged, and the control still shows your choice', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    const r = render();
    await press(byTestID(r, 'settings-strictness-10'));
    expect(warn).toHaveBeenCalledWith('[ui] updateSettings failed:', 'disk full');
    expect(isSelected(r, 'settings-strictness-10')).toBe(true);
    warn.mockRestore();
    act(() => r.unmount());
  });

  it('signs out, and opens the create-account screen when signed out', async () => {
    const signOut = jest.fn(async () => {});
    act(() =>
      useSocialStore.setState({
        status: 'signedIn',
        userId: 'u1',
        profile: { id: 'u1', username: 'ada' },
        signOut,
      }),
    );
    const r = render();
    expect(textOf(r)).toContain('@ada');
    await press(byTestID(r, 'settings-signout'));
    expect(signOut).toHaveBeenCalled();
    act(() => r.unmount());

    act(() => useSocialStore.setState({ status: 'signedOut', profile: null, userId: null }));
    const signedOut = render();
    await press(byTestID(signedOut, 'settings-signup'));
    expect(useNavStore.getState()).toMatchObject({ route: 'feed', params: { auth: 'signUp' } });
    act(() => signedOut.unmount());
  });

  it('changes the password with a confirmation, and shows why it failed', async () => {
    const changePassword = jest
      .fn<Promise<void>, [string]>()
      .mockRejectedValueOnce(new Error("That's already your password."))
      .mockResolvedValueOnce(undefined);
    act(() => useSocialStore.setState({ status: 'signedIn', userId: 'u1', profile: { id: 'u1', username: 'ada' }, changePassword }));
    const r = render();
    expect(byID(r, 'settings-new-password')).toBeUndefined();
    await press(byTestID(r, 'settings-change-password'));
    act(() => byTestID(r, 'settings-new-password', 'onChangeText').props.onChangeText('Secret-12'));
    act(() => byTestID(r, 'settings-confirm-password', 'onChangeText').props.onChangeText('Secret-13'));
    await press(byTestID(r, 'settings-password-save'));
    expect(changePassword).not.toHaveBeenCalled();
    expect(textOf(byID(r, 'settings-password-error'))).toContain("don't match");

    act(() => byTestID(r, 'settings-confirm-password', 'onChangeText').props.onChangeText('Secret-12'));
    await press(byTestID(r, 'settings-password-save'));
    expect(changePassword).toHaveBeenCalledWith('Secret-12');
    expect(textOf(byID(r, 'settings-password-error'))).toContain('already your password');

    await press(byTestID(r, 'settings-password-save'));
    expect(changePassword).toHaveBeenCalledTimes(2);
    expect(byID(r, 'settings-new-password')).toBeUndefined();
    expect(textOf(byID(r, 'settings-password-done'))).toContain('Password changed.');
    act(() => r.unmount());
  });

  it('shows when the recovery code was made and makes a new one, shown once', async () => {
    const createRecoveryCode = jest.fn(async () => {
      useSocialStore.setState({ pendingRecoveryCode: '7KQ2M-9XWZT-0B4RD-HN3VE', recoveryCodeAt: Date.parse('2026-12-16T12:00:00') });
    });
    act(() =>
      useSocialStore.setState({
        status: 'signedIn',
        userId: 'u1',
        profile: { id: 'u1', username: 'ada' },
        recoveryCodeAt: Date.parse('2026-12-01T12:00:00'),
        pendingRecoveryCode: null,
        createRecoveryCode,
      }),
    );
    const r = render();
    expect(textOf(r)).toContain('Made Tuesday 1 December 2026.');
    await press(byTestID(r, 'settings-recovery-code'));
    expect(createRecoveryCode).toHaveBeenCalled();
    expect(textOf(r)).toContain('7KQ2M-9XWZT-0B4RD-HN3VE');
    await press(byTestID(r, 'recovery-code-done'));
    expect(textOf(r)).not.toContain('7KQ2M-9XWZT-0B4RD-HN3VE');
    expect(textOf(r)).toContain('Made Wednesday 16 December 2026.');
    act(() => r.unmount());

    act(() => useSocialStore.setState({ recoveryCodeAt: null }));
    const none = render();
    expect(textOf(none)).toContain("You don't have one yet.");
    expect(textOf(byID(none, 'settings-recovery-code'))).toContain('Make a recovery code');
    act(() => none.unmount());
  });

  it('deletes the account only after a second, explicit click, and shows why it failed', async () => {
    const deleteAccount = jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(new Error("This Supabase project can't delete accounts yet. Run the latest supabase/schema.sql."))
      .mockResolvedValueOnce(undefined);
    act(() => useSocialStore.setState({ status: 'signedIn', userId: 'u1', profile: { id: 'u1', username: 'ada' }, deleteAccount }));
    const r = render();
    expect(byID(r, 'settings-delete-confirm')).toBeUndefined();
    await press(byTestID(r, 'settings-delete-account'));
    await press(byTestID(r, 'settings-delete-cancel'));
    expect(deleteAccount).not.toHaveBeenCalled();

    await press(byTestID(r, 'settings-delete-account'));
    await press(byTestID(r, 'settings-delete-confirm'));
    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(textOf(byID(r, 'settings-delete-error'))).toContain("can't delete accounts yet");

    await press(byTestID(r, 'settings-delete-account'));
    await press(byTestID(r, 'settings-delete-confirm'));
    expect(deleteAccount).toHaveBeenCalledTimes(2);
    expect(byID(r, 'settings-delete-error')).toBeUndefined();
    act(() => r.unmount());
  });

  it('opens the acknowledgements', async () => {
    const r = render();
    await press(byTestID(r, 'settings-acknowledgements'));
    expect(useNavStore.getState().route).toBe('acknowledgements');
    act(() => r.unmount());
  });

  it('pins dark mode and follows the system again', async () => {
    const r = render();
    expect(isSelected(r, 'settings-appearance-system')).toBe(true);
    await press(byTestID(r, 'settings-appearance-dark'));
    expect(settings().appearance).toBe('dark');
    expect((await stored()).appearance).toBe('dark');
    expect(isSelected(r, 'settings-appearance-dark')).toBe(true);
    await press(byTestID(r, 'settings-appearance-system'));
    expect(settings().appearance).toBe('system');
    act(() => r.unmount());
  });
});

describe('Settings: screen language', () => {
  it('saves the screen language and shows it as selected', async () => {
    const r = render();
    expect(isSelected(r, 'settings-screen-language-en')).toBe(true);
    await press(byTestID(r, 'settings-screen-language-es'));
    expect(settings().screenLanguage).toBe('es');
    expect((await stored()).screenLanguage).toBe('es');
    expect(isSelected(r, 'settings-screen-language-es')).toBe(true);
    act(() => r.unmount());
  });

  it('hides the Ollama model, URL and status while the on-device classifier is chosen (#48)', () => {
    const r = render();
    const ollamaRows = () => ['settings-model', 'settings-url', 'settings-ollama'].filter((id) => byID(r, id) !== undefined);
    expect(ollamaRows()).toEqual(['settings-model', 'settings-url', 'settings-ollama']);
    act(() => useAppStore.setState({ settings: { ...settings(), classifierMode: 'classifier' } }));
    expect(ollamaRows()).toEqual([]);
    expect(textOf(r)).not.toContain('Ollama URL');
    act(() => useAppStore.setState({ settings: { ...settings(), classifierMode: 'vlm' } }));
    expect(ollamaRows()).toEqual(['settings-model', 'settings-url', 'settings-ollama']);
    act(() => r.unmount());
  });

  it('warns when the on-device classifier would read Spanish without the OCR language pack', () => {
    const { useScreenModelStore } = require('../../src/store/screenModelStore');
    const status = { supported: true, installed: true, missing: [], loaded: false, ocrLanguages: ['en-US'] };
    act(() => {
      useScreenModelStore.setState({ status, refresh: async () => {} });
      useAppStore.setState({ settings: { ...settings(), classifierMode: 'classifier', screenLanguage: 'es' } });
    });
    const r = render();
    expect(byID(r, 'settings-ocr-language-missing')).toBeDefined();
    act(() => useScreenModelStore.setState({ status: { ...status, ocrLanguages: ['en-US', 'es-ES'] } }));
    expect(byID(r, 'settings-ocr-language-missing')).toBeUndefined();
    act(() => r.unmount());
    act(() => useScreenModelStore.setState({ status: null }));
  });
});
