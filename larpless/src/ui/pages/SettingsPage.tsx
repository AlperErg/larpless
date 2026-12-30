import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { config } from '../../config';
import type { Settings, SoundId } from '../../contracts/domain';
import type { OllamaHostInfo } from '../../contracts/native';
import { hasHostedServer, supabaseKeyProblem } from '../../core/friendsServer';
import { isLocalUrl } from '../../core/ollamaHost';
import { ocrLanguageMissing, SCREEN_LANGUAGES } from '../../core/screenLanguage';
import { useAppStore } from '../../store/appStore';
import { useNavStore } from '../../store/navStore';
import { useOllamaStore } from '../../store/ollamaStore';
import { useScreenModelStore } from '../../store/screenModelStore';
import { useSessionStore } from '../../store/sessionStore';
import { normalizeSupabaseProjectUrl } from '../../social/supabase';
import { useSocialStore } from '../../store/socialStore';
import { Button, CodeBlock, MacPressable, ModelDownload, PomodoroPicker, ScreenModelDownload, Segmented, Switch, Text } from '../components';
import { RecoveryCodeCard } from '../components/RecoveryCodeCard';
import { TextField } from '../components/TextField';
import { Page } from '../layout/Page';
import { isLive } from '../lib/actions';
import { errorText } from '../lib/social';
import { formatLongDate } from '../lib/format';
import { APP_VERSION, GUIDE_URL, openFeedback, openLink, PRIVACY_URL, TERMS_URL } from '../lib/links';
import { APPEARANCE_OPTIONS, CLASSIFIER_OPTIONS, POWER_OPTIONS, SOUNDS, SOUND_ICON, SOUND_LABEL, STRICTNESS_OPTIONS } from '../lib/labels';
import { ollamaLine } from '../layout/Sidebar';
import { DEVICE, IS_WINDOWS } from '../platform';
import { colors, space, tag, themed } from '../theme';

/** Local mirror of settings so controls respond instantly; every change also goes to updateSettings. */
function useSettingsDraft(): [Settings, (patch: Partial<Settings>) => void] {
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const [local, setLocal] = useState(settings);
  useEffect(() => setLocal(settings), [settings]);
  const update = (patch: Partial<Settings>) => {
    setLocal((l) => ({ ...l, ...patch }));
    updateSettings(patch).catch((e: unknown) => console.warn('[ui] updateSettings failed:', e instanceof Error ? e.message : String(e)));
  };
  return [local, update];
}

export function SettingsPage() {
  const [s, update] = useSettingsDraft();
  const ollama = useSessionStore((st) => st.ollama);
  const refreshOllama = useSessionStore((st) => st.refreshOllama);
  const status = useSessionStore((st) => st.status);
  const setVolume = useSessionStore((st) => st.setVolume);
  const go = useNavStore((st) => st.go);
  // ScreenModelDownload (in the "Screen check" row) refreshes this on mount and after a download.
  const screenModelInstalled = useScreenModelStore((st) => st.status?.installed === true);
  const ocrLanguages = useScreenModelStore((st) => st.status?.ocrLanguages);
  const [model, setModel] = useState(s.model);
  const [url, setUrl] = useState(s.ollamaUrl);
  const [urlRejected, setUrlRejected] = useState(false);
  const [supabaseUrl, setSupabaseUrl] = useState(s.supabaseUrl);
  const [supabaseKey, setSupabaseKey] = useState(s.supabaseKey);
  const [keyRejected, setKeyRejected] = useState<string | null>(null);
  useEffect(() => setModel(s.model), [s.model]);
  useEffect(() => setUrl(s.ollamaUrl), [s.ollamaUrl]);
  useEffect(() => setSupabaseUrl(s.supabaseUrl), [s.supabaseUrl]);
  useEffect(() => setSupabaseKey(s.supabaseKey), [s.supabaseKey]);
  const hostedServer = hasHostedServer(config.HOSTED_SUPABASE);
  const [ownServerChosen, setOwnServerChosen] = useState(false);
  // Shown when chosen, when fields are already filled in, or when there is no hosted server to fall back to.
  const ownServer = ownServerChosen || !hostedServer || !!s.supabaseUrl || !!s.supabaseKey;
  const toggleOwnServer = (on: boolean) => {
    setOwnServerChosen(on);
    if (on) return;
    // Back to the LarpLess server: drop the own project so the fields don't keep overriding it.
    setSupabaseUrl('');
    setSupabaseKey('');
    setKeyRejected(null);
    if (s.supabaseUrl || s.supabaseKey) update({ supabaseUrl: '', supabaseKey: '' });
  };
  const [checking, setChecking] = useState(false);
  const host = useOllamaStore((st) => st.host);
  const starting = useOllamaStore((st) => st.starting);
  const prepared = useOllamaStore((st) => st.prepared);
  const pull = useOllamaStore((st) => st.pull);
  const prepare = useOllamaStore((st) => st.prepare);
  const refreshHost = useOllamaStore((st) => st.refreshHost);
  const local = isLocalUrl(s.ollamaUrl);
  useEffect(() => {
    refreshHost().catch(() => {});
  }, [refreshHost]);

  const retry = () => {
    setChecking(true);
    refreshHost().catch(() => {});
    refreshOllama()
      .catch(() => {})
      .finally(() => setChecking(false));
  };
  const startOllama = (force: boolean) => {
    prepare({ launch: true, force }).catch(() => {});
  };
  const commitModel = () => {
    const v = model.trim();
    if (v && v !== s.model) update({ model: v });
  };
  const commitUrl = () => {
    const v = url.trim();
    // Screenshots go to this URL, so it has to be this machine.
    const ok = !v || isLocalUrl(v);
    setUrlRejected(!ok);
    if (!ok) {
      setUrl(s.ollamaUrl);
      return;
    }
    if (v && v !== s.ollamaUrl) update({ ollamaUrl: v });
  };
  const commitSupabase = () => {
    const nextUrl = normalizeSupabaseProjectUrl(supabaseUrl);
    const nextKey = supabaseKey.trim();
    if (nextUrl !== supabaseUrl) setSupabaseUrl(nextUrl);
    // A secret key would give this app full database access; it's never saved.
    const problem = supabaseKeyProblem(nextKey);
    setKeyRejected(problem);
    if (problem) {
      setSupabaseKey(s.supabaseKey);
      return;
    }
    if (nextUrl === s.supabaseUrl && nextKey === s.supabaseKey) return;
    update({ supabaseUrl: nextUrl, supabaseKey: nextKey });
  };
  const changeVolume = (v: number) => {
    const clamped = Math.max(0, Math.min(1, Math.round(v * 10) / 10));
    update({ volume: clamped });
    if (isLive(status)) setVolume(clamped);
  };
  const ol = ollamaLine(ollama.status, ollama.model, pull);
  const usesOllama = s.classifierMode !== 'classifier';

  return (
    <Page testID="page-settings" header={{ icon: 'settings', title: 'Settings' }}>
      <SectionTitle>Appearance</SectionTitle>
      <Row label="Theme" hint="Dark mode, light mode, or follow the system.">
        <Segmented
          testID="settings-appearance"
          options={APPEARANCE_OPTIONS}
          value={s.appearance}
          onChange={(v) => update({ appearance: v })}
        />
      </Row>
      <SectionTitle>Friends</SectionTitle>
      <Row
        label="Friends"
        hint={`Off by default, and then nothing leaves this ${DEVICE}. Turned on, the Friends server stores your username, your friends, the stats of sessions you choose to share, and reactions and comments on those posts. Never screenshots, window titles or app names.`}>
        <Switch testID="settings-friends-enabled" accessibilityLabel="Friends" value={s.friendsEnabled} onChange={(v) => update({ friendsEnabled: v })} />
      </Row>
      <Row
        label="Use your own server"
        hint={
          hostedServer
            ? 'A Supabase project of your own, set up with supabase/schema.sql. Leave both fields empty to use the LarpLess server.'
            : 'This build has no LarpLess server, so Friends needs a Supabase project of your own, set up with supabase/schema.sql.'
        }>
        <Switch testID="settings-own-server" accessibilityLabel="Use your own server" value={ownServer} disabled={!hostedServer} onChange={toggleOwnServer} />
      </Row>
      {ownServer ? (
        <>
          <Row label="Project URL" hint="Supabase → Project Settings → API → Project URL (not the /rest/v1/ path).">
            <TextField
              testID="settings-supabase-url"
              value={supabaseUrl}
              onChangeText={setSupabaseUrl}
              onBlur={commitSupabase}
              onSubmitEditing={commitSupabase}
              placeholder="https://your-project.supabase.co"
              style={styles.input}
            />
          </Row>
          <Row
            label="Publishable key"
            hint="Supabase → Project Settings → API Keys → Publishable key (sb_publishable_…). A legacy anon key works until Supabase retires it. Never a secret key. Both fields are saved together.">
            <TextField
              testID="settings-supabase-key"
              value={supabaseKey}
              onChangeText={setSupabaseKey}
              onBlur={commitSupabase}
              onSubmitEditing={commitSupabase}
              secureTextEntry
              placeholder="sb_publishable_…"
              style={styles.input}
            />
            {keyRejected ? (
              <Text testID="settings-supabase-key-error" variant="small" color={tag.red.text}>
                {keyRejected}
              </Text>
            ) : null}
          </Row>
        </>
      ) : null}
      <AccountSection />
      <SectionTitle>Local AI</SectionTitle>
      <Row
        label="Screen check"
        hint={
          s.classifierMode === 'classifier'
            ? `A small on-device classifier reads the screen in under a second, on any ${DEVICE}. Ollama is never opened; unsure screens count as unknown.`
            : screenModelInstalled
              ? IS_WINDOWS
                ? 'A vision language model in Ollama reads each screenshot. Best on powerful PCs with a GPU; on CPU alone a check can take 30 s.'
                : 'A vision language model in Ollama reads each screenshot. Fast on Apple silicon; on an M1 Mac a check can take 20 s.'
              : IS_WINDOWS
                ? 'A vision language model in Ollama reads each screenshot. Best on powerful PCs with a GPU. On a slower PC, download the on-device classifier below and use it instead.'
                : 'A vision language model in Ollama reads each screenshot. Fast on Apple silicon. On an older Macbook Air (M1/M2) or any Macbook with 8 GB of memory, download the on-device classifier below and use it instead.'
        }>
        <Segmented
          testID="settings-classifier"
          // The classifier with no model would make every check unknown. Already chosen, it stays selectable
          // so it can be switched back.
          options={CLASSIFIER_OPTIONS.map((o) =>
            o.value === 'classifier' && !screenModelInstalled && s.classifierMode !== 'classifier' ? { ...o, disabled: true } : o,
          )}
          value={s.classifierMode}
          onChange={(v) => update({ classifierMode: v })}
        />
        <View style={styles.screenModel}>
          <ScreenModelDownload testID="settings-screen-model" />
        </View>
      </Row>
      <Row
        label="Screen language"
        hint="The language most of your study material is in. LarpLess reads the screen's text in it and adds that language's subject keywords.">
        <Segmented
          testID="settings-screen-language"
          options={SCREEN_LANGUAGES}
          value={s.screenLanguage}
          onChange={(v) => update({ screenLanguage: v })}
        />
        {s.classifierMode === 'classifier' && ocrLanguageMissing(ocrLanguages, s.screenLanguage) ? (
          <Text testID="settings-ocr-language-missing" variant="small" color={tag.red.text} style={styles.ocrHint}>
            {`This ${DEVICE} can't read ${SCREEN_LANGUAGES.find((l) => l.value === s.screenLanguage)?.label ?? ''} text yet. Add it in Windows Settings → Time & language → Language & region (with its optical character recognition feature), then restart LarpLess.`}
          </Text>
        ) : null}
      </Row>
      {/* The on-device classifier never opens Ollama, so its settings only show for the vision LLM. */}
      {usesOllama ? (
        <>
          <Row label="Model" hint="Ollama vision model used to read the screen.">
            <TextField
              testID="settings-model"
              value={model}
              onChangeText={setModel}
              onBlur={commitModel}
              onSubmitEditing={commitModel}
              style={styles.input}
            />
          </Row>
          <Row label="Ollama URL" hint="Must be on this computer: localhost or 127.0.0.1.">
            <TextField
              testID="settings-url"
              value={url}
              onChangeText={setUrl}
              onBlur={commitUrl}
              onSubmitEditing={commitUrl}
              style={styles.input}
            />
            {urlRejected ? (
              <Text testID="settings-url-error" variant="small" color={tag.red.text}>
                Screenshots never leave this computer, so the Ollama URL has to point at it.
              </Text>
            ) : null}
          </Row>
          <Row label="Status">
            <View style={styles.inline}>
              <Text testID="settings-ollama" style={styles.statusText}>
                <Text color={tag[ol.color].text}>● </Text>
                {ol.text}
              </Text>
              <Button title={checking ? 'Checking…' : 'Retry'} icon="refresh" variant="ghost" disabled={checking} onPress={retry} />
              {ollama.status === 'down' && local && host?.appInstalled ? (
                <Button
                  testID="settings-open-ollama"
                  title={starting ? 'Opening…' : 'Open Ollama'}
                  variant="secondary"
                  disabled={starting}
                  onPress={() => startOllama(false)}
                />
              ) : null}
            </View>
            {ollama.status === 'modelMissing' || pull.status === 'pulling' ? <ModelDownload testID="settings-pull" /> : null}
          </Row>
          {local && host?.promptCache ? (
            <Row label="Memory saver" hint="Runs Ollama without the prompt cache that can hold 8 GB of RAM.">
              <View style={styles.inline}>
                <Text testID="settings-memory" style={styles.statusText}>
                  {MEMORY_TEXT[host.promptCache]}
                </Text>
                {host.promptCache === 'default' && host.server === 'app' ? (
                  <Button
                    testID="settings-restart-ollama"
                    title={starting ? 'Restarting…' : 'Restart Ollama'}
                    variant="secondary"
                    disabled={starting}
                    onPress={() => startOllama(true)}
                  />
                ) : null}
              </View>
              {host.promptCache === 'default' && host.server !== 'app' ? (
                <CodeBlock code="LLAMA_ARG_CACHE_RAM=0 ollama serve" style={styles.code} />
              ) : null}
              {prepared === 'failed' ? (
                <Text variant="small" color={tag.red.text}>
                  Couldn’t restart Ollama.
                </Text>
              ) : null}
            </Row>
          ) : null}
        </>
      ) : null}

      <SectionTitle>Focus</SectionTitle>
      <Row label="Power" hint="Slower machines use Eco so the model can finish.">
        <Segmented testID="settings-power" options={POWER_OPTIONS} value={s.powerProfile} onChange={(v) => update({ powerProfile: v })} />
      </Row>
      <Row label="Strictness" hint="Minutes of distraction before a notification.">
        <Segmented testID="settings-strictness" options={STRICTNESS_OPTIONS} value={s.strictness} onChange={(v) => update({ strictness: v })} />
      </Row>
      <Row label="Pomodoro" hint="Default for new sessions. Custom sets your own study and break lengths.">
        <PomodoroPicker
          testID="settings-pomodoro"
          value={s.pomodoroDefault}
          custom={s.pomodoroCustom}
          onChange={(v) => update({ pomodoroDefault: v })}
          onCustomChange={(c) => update({ pomodoroCustom: c })}
        />
      </Row>
      <Row label="Pomodoro countdown" hint="Show the time left in each round by default. The eye button on the timer hides or shows it during a session.">
        <Switch
          testID="settings-pomodoro-countdown"
          accessibilityLabel="Pomodoro countdown"
          value={s.pomodoroShowRemaining}
          onChange={(v) => update({ pomodoroShowRemaining: v })}
        />
      </Row>
      <Row label="Demo fast mode" hint="Alerts after 20 s. Check rate stays on the power profile you picked.">
        <Switch testID="settings-demoFast" accessibilityLabel="Demo fast mode" value={s.demoFast} onChange={(v) => update({ demoFast: v })} />
      </Row>
      <Row label="Webcam" hint="Presence and phone detection, on device at 1 fps.">
        <Switch testID="settings-webcam" accessibilityLabel="Webcam" value={s.webcamEnabled} onChange={(v) => update({ webcamEnabled: v })} />
      </Row>
      <Row label="Now playing" hint="Song, time left, and skip on the timer. The title is never saved.">
        <Switch testID="settings-now-playing" accessibilityLabel="Now playing" value={s.nowPlayingEnabled} onChange={(v) => update({ nowPlayingEnabled: v })} />
      </Row>

      <SectionTitle>Sound</SectionTitle>
      <Row label="Chimes & alerts">
        <Switch testID="settings-sounds" accessibilityLabel="Sounds" value={s.soundsEnabled} onChange={(v) => update({ soundsEnabled: v })} />
      </Row>
      <Row label="Default sound">
        <Segmented<SoundId>
          testID="settings-sound"
          color="purple"
          options={SOUNDS.map((id) => ({ value: id, label: SOUND_LABEL[id], icon: SOUND_ICON[id] }))}
          value={s.defaultSound}
          onChange={(v) => update({ defaultSound: v })}
        />
      </Row>
      <Row label="Volume">
        <VolumeBar value={s.volume} onChange={changeVolume} />
      </Row>

      <SectionTitle>About</SectionTitle>
      <Row label="Version" hint="LarpLess is in early testing.">
        <Text testID="settings-version" muted>
          {APP_VERSION}
        </Text>
      </Row>
      <Row label="Guide" hint="How sessions, subjects, focus and Friends work, and how to pick keywords for your own courses.">
        <Button testID="settings-guide" title="Open guide" icon="book" variant="secondary" onPress={() => openLink(GUIDE_URL)} />
      </Row>
      <Row label="Send feedback" hint="Report a problem, a wrong label or an idea on GitHub. The issue is public.">
        <Button testID="settings-feedback" title="Open GitHub" icon="megaphone" variant="secondary" onPress={openFeedback} />
      </Row>
      <Row label="Privacy Policy" hint="What LarpLess handles, and what the Friends server stores.">
        <Button testID="settings-privacy" title="View" icon="shield" variant="secondary" onPress={() => openLink(PRIVACY_URL)} />
      </Row>
      <Row label="Terms of Use" hint="The rules for using LarpLess and Friends.">
        <Button testID="settings-terms" title="View" icon="scale" variant="secondary" onPress={() => openLink(TERMS_URL)} />
      </Row>
      <Row label="Acknowledgements" hint="Open-source software, fonts and models in LarpLess.">
        <Button testID="settings-acknowledgements" title="View" icon="scale" variant="secondary" onPress={() => go('acknowledgements')} />
      </Row>
      <Row label="Onboarding" hint="Set up modules, permissions, Ollama and the AI model again.">
        <Button
          testID="settings-onboarding"
          title="Run again"
          variant="secondary"
          onPress={() => {
            // A real rerun: quitting partway brings onboarding back on the next launch.
            update({ onboarded: false, onboardingStep: '' });
            go('onboarding');
          }}
        />
      </Row>

      {config.SHOW_DEV_TOOLS ? (
        <>
          <SectionTitle>Developer</SectionTitle>
          <View style={styles.inline}>
            <Button testID="settings-devtools" title="Dev tools" icon="wrench" variant="secondary" onPress={() => go('dev')} />
          </View>
        </>
      ) : null}
    </Page>
  );
}

const MEMORY_TEXT: Record<NonNullable<OllamaHostInfo['promptCache']>, string> = {
  off: 'On',
  default: 'Off: Ollama may hold up to 8 GB more RAM',
  custom: 'Custom prompt cache size',
};

function AccountSection() {
  const status = useSocialStore((s) => s.status);
  const profile = useSocialStore((s) => s.profile);
  const signOut = useSocialStore((s) => s.signOut);
  const [busy, setBusy] = useState(false);
  if (status !== 'signedIn' && status !== 'signedOut') return null;

  const openAuth = (auth: 'signIn' | 'signUp') => {
    useNavStore.getState().go('feed', { auth });
  };

  return (
    <>
      <SectionTitle>Account</SectionTitle>
      {status === 'signedIn' ? (
        <>
          <Row label={profile ? `@${profile.username}` : 'Signed in'} hint="This is the name friends see on posts you share.">
            <Button
              testID="settings-signout"
              title={busy ? 'Signing out…' : 'Sign out'}
              variant="danger"
              disabled={busy}
              onPress={() => {
                if (busy) return;
                setBusy(true);
                signOut()
                  .catch(() => {})
                  .finally(() => setBusy(false));
              }}
            />
          </Row>
          <ChangePasswordRow />
          <RecoveryCodeRow />
          <DeleteAccountRow />
        </>
      ) : (
        <Row label="Friends" hint="Sign in to share sessions, or make an account.">
          <View style={styles.inline}>
            <Button testID="settings-signin" title="Sign in" variant="secondary" onPress={() => openAuth('signIn')} />
            <Button testID="settings-signup" title="Create account" variant="primary" onPress={() => openAuth('signUp')} style={styles.gapLeft} />
          </View>
        </Row>
      )}
    </>
  );
}

function ChangePasswordRow() {
  const changePassword = useSocialStore((s) => s.changePassword);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const close = () => {
    setOpen(false);
    setPassword('');
    setConfirm('');
    setError(null);
  };

  const save = () => {
    if (busy) return;
    if (password !== confirm) {
      setError("Those passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    changePassword(password)
      .then(() => {
        close();
        setDone(true);
      })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };

  return (
    <Row label="Password" hint="Changing it signs out your other devices.">
      {open ? (
        <>
          <TextField
            testID="settings-new-password"
            value={password}
            onChangeText={setPassword}
            placeholder="New password"
            secureTextEntry
            onSubmitEditing={save}
            style={styles.input}
          />
          <TextField
            testID="settings-confirm-password"
            value={confirm}
            onChangeText={setConfirm}
            placeholder="Type it again"
            secureTextEntry
            onSubmitEditing={save}
            style={[styles.input, styles.gapTop]}
          />
          <Text variant="small" style={styles.gapTop}>
            8 or more characters, with a lowercase and an uppercase letter, a digit and a symbol.
          </Text>
          <View style={[styles.inline, styles.gapTop]}>
            <Button testID="settings-password-save" title={busy ? 'Saving…' : 'Save password'} variant="primary" disabled={busy} onPress={save} />
            <Button testID="settings-password-cancel" title="Cancel" variant="ghost" disabled={busy} onPress={close} style={styles.gapLeft} />
          </View>
        </>
      ) : (
        <Button
          testID="settings-change-password"
          title="Change password…"
          variant="secondary"
          onPress={() => {
            setDone(false);
            setOpen(true);
          }}
        />
      )}
      {error ? (
        <Text testID="settings-password-error" variant="small" color={tag.red.text}>
          {error}
        </Text>
      ) : null}
      {done ? (
        <Text testID="settings-password-done" variant="small">
          Password changed.
        </Text>
      ) : null}
    </Row>
  );
}

/** The account's recovery code: when it was made, and a button for a new one (shown once, below). */
function RecoveryCodeRow() {
  const at = useSocialStore((s) => s.recoveryCodeAt);
  const pending = useSocialStore((s) => s.pendingRecoveryCode);
  const createRecoveryCode = useSocialStore((s) => s.createRecoveryCode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const make = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    createRecoveryCode()
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };

  const hint =
    at === null
      ? "You don't have one yet. If you forget your password, a recovery code is the only way back in."
      : at === undefined
        ? 'If you forget your password, your recovery code is the only way back in.'
        : `Made ${formatLongDate(at)}. Making a new one stops this one working.`;

  return (
    <Row label="Recovery code" hint={hint}>
      {pending ? (
        <RecoveryCodeCard style={styles.codeCard} />
      ) : (
        <Button
          testID="settings-recovery-code"
          title={busy ? 'Making…' : at ? 'Make a new code' : 'Make a recovery code'}
          variant="secondary"
          disabled={busy}
          onPress={make}
        />
      )}
      {error ? (
        <Text testID="settings-recovery-error" variant="small" color={tag.red.text}>
          {error}
        </Text>
      ) : null}
    </Row>
  );
}

/** Two steps, so one stray click can't delete an account. */
function DeleteAccountRow() {
  const deleteAccount = useSocialStore((s) => s.deleteAccount);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    deleteAccount()
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => {
        setBusy(false);
        setConfirming(false);
      });
  };

  return (
    <Row
      label="Delete account"
      hint={`Deletes your username, friends, sessions you posted, and your reactions and comments. History on this ${DEVICE} stays.`}>
      {confirming ? (
        <View style={styles.inline}>
          <Button testID="settings-delete-confirm" title={busy ? 'Deleting…' : 'Delete for good'} variant="danger" disabled={busy} onPress={run} />
          <Button
            testID="settings-delete-cancel"
            title="Cancel"
            variant="ghost"
            disabled={busy}
            onPress={() => setConfirming(false)}
            style={styles.gapLeft}
          />
        </View>
      ) : (
        <Button testID="settings-delete-account" title="Delete account…" variant="secondary" onPress={() => setConfirming(true)} />
      )}
      {error ? (
        <Text testID="settings-delete-error" variant="small" color={tag.red.text}>
          {error}
        </Text>
      ) : null}
    </Row>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <Text variant="h3" style={styles.section}>
      {children}
    </Text>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <View style={styles.row}>
      <View style={styles.rowLabel}>
        <Text>{label}</Text>
        {hint ? <Text variant="small">{hint}</Text> : null}
      </View>
      <View style={styles.rowControl}>{children}</View>
    </View>
  );
}

/** 10-step volume bar with − / +. */
function VolumeBar({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const steps = Math.round(value * 10);
  return (
    <View testID="settings-volume" style={styles.inline}>
      <Button title="−" variant="ghost" onPress={() => onChange(value - 0.1)} />
      <View style={styles.volBar}>
        {Array.from({ length: 10 }, (_, i) => (
          <MacPressable
            key={i}
            accessibilityRole="button"
            accessibilityLabel={`Volume ${(i + 1) * 10}%`}
            enableFocusRing={false}
            onPress={() => onChange((i + 1) / 10)}
            style={[styles.volStep, { backgroundColor: i < steps ? colors.accent : colors.active }]}
          />
        ))}
      </View>
      <Button title="+" variant="ghost" onPress={() => onChange(value + 0.1)} />
      <Text variant="small" style={styles.volPct}>{`${steps * 10}%`}</Text>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  section: { marginTop: space.xxl, marginBottom: space.xs },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: space.sm + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowLabel: { width: 220, paddingRight: space.lg },
  rowControl: { flex: 1, alignItems: 'flex-start' },
  inline: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  statusText: { marginRight: space.sm },
  input: { alignSelf: 'stretch', maxWidth: 320 },
  volBar: { flexDirection: 'row', marginHorizontal: space.xs },
  volStep: { width: 14, height: 14, borderRadius: 2, marginRight: 3 },
  volPct: { marginLeft: space.sm, width: 36 },
  gapLeft: { marginLeft: space.md },
  gapTop: { marginTop: space.sm },
  codeCard: { alignSelf: 'stretch', maxWidth: 420 },
  code: { alignSelf: 'stretch', maxWidth: 420, marginTop: space.xs },
  screenModel: { alignSelf: 'stretch', maxWidth: 420, marginTop: space.sm },
  ocrHint: { maxWidth: 420, marginTop: space.sm },
}));
