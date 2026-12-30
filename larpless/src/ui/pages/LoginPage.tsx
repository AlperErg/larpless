/** Signed-out Friends: a sign-in screen, and a separate create-account screen. */
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Animated, Easing, View } from 'react-native';
import { config } from '../../config';
import { friendsServer } from '../../core/friendsServer';
import { useAppStore } from '../../store/appStore';
import { useNavStore } from '../../store/navStore';
import { useSocialStore } from '../../store/socialStore';
import { Button, Callout, Text } from '../components';
import { RecoveryCodeCard } from '../components/RecoveryCodeCard';
import { TextField } from '../components/TextField';
import { Page } from '../layout/Page';
import { errorText } from '../lib/social';
import { openLink, PRIVACY_URL, SUPPORT_EMAIL, TERMS_URL } from '../lib/links';
import { colors, motion, space, tag, themed } from '../theme';
import { DEVICE } from '../platform';

type AuthScreen = 'signIn' | 'signUp' | 'reset';

const SCREENS: readonly AuthScreen[] = ['signIn', 'signUp', 'reset'];

export function AuthGate() {
  const status = useSocialStore((s) => s.status);
  const screen: AuthScreen = useNavStore((s) => SCREENS.find((a) => a === s.params.auth) ?? 'signIn');
  const fade = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (status !== 'signedIn') return;
    const nav = useNavStore.getState();
    if (nav.route === 'login') nav.go('feed');
  }, [status]);

  useEffect(() => {
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: motion.base, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
    return () => fade.stopAnimation();
  }, [screen, fade]);

  const show = (next: AuthScreen) => {
    const nav = useNavStore.getState();
    nav.go(nav.route, { ...nav.params, auth: next });
  };

  if (status === 'unconfigured') return <FriendsUnavailable />;

  return (
    <Animated.View style={[styles.fill, { opacity: fade }]}>
      {screen === 'signUp' ? (
        <SignupPage onSignIn={() => show('signIn')} />
      ) : screen === 'reset' ? (
        <ResetPasswordPage onSignIn={() => show('signIn')} />
      ) : (
        <LoginPage onCreateAccount={() => show('signUp')} onForgot={() => show('reset')} />
      )}
    </Animated.View>
  );
}

/** Friends is off (the default), or on with no server to talk to. Nothing has been sent anywhere. */
function FriendsUnavailable() {
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const server = friendsServer(settings, config.HOSTED_SUPABASE);
  const openSettings = () => useNavStore.getState().go('settings');

  if (server.kind === 'off') {
    return (
      <Page testID="page-login" header={{ icon: 'users', title: 'Friends' }}>
        <Text muted>{`Share finished sessions with friends and see how they're studying. Friends is off, so nothing leaves this ${DEVICE}.`}</Text>
        <Callout icon="lock" tone="gray" style={styles.notice}>
          <Text>
            Turned on, the Friends server stores your username, your friends, the stats of sessions you choose to share, and reactions
            and comments on those posts. Never screenshots, window titles or app names. You can turn it off again in Settings.
          </Text>
        </Callout>
        <Button
          testID="friends-enable"
          title="Turn on Friends"
          variant="primary"
          onPress={() => {
            updateSettings({ friendsEnabled: true }).catch((e: unknown) =>
              console.warn('[ui] updateSettings failed:', e instanceof Error ? e.message : String(e)),
            );
          }}
          style={styles.submit}
        />
        <Button testID="friends-privacy" title="Read the Privacy Policy" variant="ghost" onPress={() => openLink(PRIVACY_URL)} style={styles.link} />
      </Page>
    );
  }

  return (
    <Page testID="page-login" header={{ icon: 'users', title: 'Friends' }}>
      <Callout icon="alert" tone="orange">
        <Text>This build has no Friends server. Add your own Supabase project in Settings → Friends → Use your own server.</Text>
      </Callout>
      <Button testID="login-open-settings" title="Open Settings" variant="secondary" onPress={openSettings} style={styles.submit} />
    </Page>
  );
}

export function LoginPage({ onCreateAccount, onForgot }: { onCreateAccount: () => void; onForgot: () => void }) {
  const status = useSocialStore((s) => s.status);
  const signIn = useSocialStore((s) => s.signIn);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    signIn(username, password)
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };

  return (
    <Page testID="page-login" header={{ icon: 'key', title: 'Sign in' }}>
      <Text muted>{`Share finished sessions with friends and see how they're studying. Only the stats you post leave this ${DEVICE}.`}</Text>
      <View style={styles.card}>
        <Field label="Username or email" testID="login-username" value={username} onChangeText={setUsername} placeholder="e.g. ada_l" onSubmit={submit} />
        <Field label="Password" testID="login-password" value={password} onChangeText={setPassword} secure onSubmit={submit} />
        {error ? <ErrorLine testID="login-error" text={error} /> : null}
        <Button
          testID="login-submit"
          title={busy ? 'One moment…' : 'Sign in'}
          variant="primary"
          disabled={busy || status === 'loading'}
          onPress={submit}
          style={styles.submit}
        />
        <View style={styles.switchRow}>
          <Text variant="small">New here?</Text>
          <Button testID="login-create" title="Create an account" variant="ghost" onPress={onCreateAccount} />
        </View>
        <View style={styles.switchRow}>
          <Text variant="small">Forgot your password?</Text>
          <Button testID="login-forgot" title="Use a recovery code" variant="ghost" onPress={onForgot} />
        </View>
      </View>
    </Page>
  );
}

/** Forgot password: accounts have no email, so the recovery code sets a new password. */
export function ResetPasswordPage({ onSignIn }: { onSignIn: () => void }) {
  const resetPassword = useSocialStore((s) => s.resetPassword);
  const pending = useSocialStore((s) => s.pendingRecoveryCode);
  const settings = useAppStore((s) => s.settings);
  const ownServer = friendsServer(settings, config.HOSTED_SUPABASE).kind === 'own';
  const [username, setUsername] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    if (busy) return;
    if (password !== confirm) {
      setError("Those passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    resetPassword(username, code, password)
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };

  return (
    <Page testID="page-reset" header={{ icon: 'key', title: 'Reset password' }}>
      <Text muted>Accounts have no email address, so your recovery code is how you set a new password.</Text>
      {/* Only after a reset whose sign-in failed: the next code, before it's gone. */}
      {pending ? <RecoveryCodeCard style={styles.notice} /> : null}
      <View style={styles.card}>
        <Field label="Username" testID="reset-username" value={username} onChangeText={setUsername} placeholder="e.g. ada_l" onSubmit={submit} />
        <Field
          label="Recovery code"
          testID="reset-code"
          value={code}
          onChangeText={setCode}
          placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
          onSubmit={submit}
        />
        <Field label="New password" testID="reset-password" value={password} onChangeText={setPassword} placeholder="8+ characters" secure onSubmit={submit} />
        <Field label="Confirm password" testID="reset-confirm" value={confirm} onChangeText={setConfirm} placeholder="Type it again" secure onSubmit={submit} />
        {error ? <ErrorLine testID="reset-error" text={error} /> : null}
        <Button
          testID="reset-submit"
          title={busy ? 'One moment…' : 'Set new password'}
          variant="primary"
          disabled={busy}
          onPress={submit}
          style={styles.submit}
        />
        <Text variant="small" style={styles.hint}>
          Your devices are signed out, and you get a new recovery code: each one works once.
        </Text>
        <Text testID="reset-no-code" variant="small" style={styles.hint}>
          {ownServer
            ? "No code? Whoever runs your Friends server can make one in Supabase's SQL editor with admin_issue_recovery_code."
            : `No code? Email ${SUPPORT_EMAIL} with your username, never in a public issue. A code is only sent once it's clear the account is yours; if that can't be shown, make a new account.`}
        </Text>
        <View style={styles.switchRow}>
          <Text variant="small">Remembered it?</Text>
          <Button testID="reset-signin" title="Sign in" variant="ghost" onPress={onSignIn} />
        </View>
      </View>
    </Page>
  );
}

export function SignupPage({ onSignIn }: { onSignIn: () => void }) {
  const status = useSocialStore((s) => s.status);
  const signUp = useSocialStore((s) => s.signUp);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    if (busy) return;
    if (password !== confirm) {
      setError("Those passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    signUp(username, password)
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };

  return (
    <Page testID="page-signup" header={{ icon: 'sparkles', title: 'Create account' }}>
      <Text muted>{`Pick a username friends can add. Only the stats you post leave this ${DEVICE}.`}</Text>
      <View style={styles.card}>
        <NameMark username={username} />
        <Field label="Username" testID="signup-username" value={username} onChangeText={setUsername} placeholder="e.g. ada_l" onSubmit={submit} />
        <Field
          label="Password"
          testID="signup-password"
          value={password}
          onChangeText={setPassword}
          placeholder="8+ characters"
          secure
          onSubmit={submit}
        />
        <Field label="Confirm password" testID="signup-confirm" value={confirm} onChangeText={setConfirm} placeholder="Type it again" secure onSubmit={submit} />
        {error ? <ErrorLine testID="signup-error" text={error} /> : null}
        <Button
          testID="signup-submit"
          title={busy ? 'One moment…' : 'Create account'}
          variant="primary"
          disabled={busy || status === 'loading'}
          onPress={submit}
          style={styles.submit}
        />
        <Text variant="small" style={styles.hint}>
          Friends add you by your username. It's 3–20 letters, numbers or underscores. Passwords need 8 or more characters,
          with a lowercase and an uppercase letter, a digit and a symbol.
        </Text>
        <Text variant="small" style={styles.hint}>
          By creating an account, you agree to the Terms of Use and confirm you're 16 or older. The Privacy Policy explains what
          the Friends server stores.
        </Text>
        <View style={styles.switchRow}>
          <Button testID="signup-terms" title="Terms of Use" variant="ghost" onPress={() => openLink(TERMS_URL)} />
          <Button testID="signup-privacy" title="Privacy Policy" variant="ghost" onPress={() => openLink(PRIVACY_URL)} />
        </View>
        <View style={styles.switchRow}>
          <Text variant="small">Already have an account?</Text>
          <Button testID="signup-signin" title="Sign in" variant="ghost" onPress={onSignIn} />
        </View>
      </View>
    </Page>
  );
}

function NameMark({ username }: { username: string }) {
  const name = username.trim().replace(/^@/, '').toLowerCase();
  return (
    <Text testID="signup-name" serif numberOfLines={1} style={styles.markName} color={name ? colors.text : colors.faint}>
      {name ? `@${name}` : '@username'}
    </Text>
  );
}

function Field({
  label,
  testID,
  value,
  onChangeText,
  placeholder,
  secure,
  onSubmit,
}: {
  label: string;
  testID: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  secure?: boolean;
  onSubmit: () => void;
}) {
  return (
    <>
      <Text variant="small" style={styles.label}>
        {label}
      </Text>
      <TextField
        testID={testID}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        secureTextEntry={secure}
        onSubmitEditing={onSubmit}
        style={styles.inset}
      />
    </>
  );
}

function ErrorLine({ testID, text }: { testID: string; text: string }) {
  return (
    <Text testID={testID} variant="small" color={tag.red.text} style={styles.error}>
      {text}
    </Text>
  );
}

const styles = themed(() => StyleSheet.create({
  fill: { flex: 1 },
  notice: { marginTop: space.lg, maxWidth: 520 },
  link: { marginTop: space.sm, alignSelf: 'flex-start' },
  card: {
    marginTop: space.xl,
    maxWidth: 360,
    paddingHorizontal: space.lg,
    paddingBottom: space.lg,
    backgroundColor: colors.raised,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
  },
  markName: { fontSize: 28, lineHeight: 34, letterSpacing: -0.4, marginTop: space.lg },
  inset: { backgroundColor: colors.bg },
  label: { marginTop: space.md, marginBottom: space.xs, color: colors.muted },
  error: { marginTop: space.sm },
  submit: { marginTop: space.lg, alignSelf: 'stretch' },
  hint: { marginTop: space.md },
  switchRow: { flexDirection: 'row', alignItems: 'center', marginTop: space.xs },
}));
