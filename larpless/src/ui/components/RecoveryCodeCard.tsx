/**
 * A recovery code the app just made (after sign-up, a password reset or on request), shown until the user
 * says they've saved it. The code lives only in the social store's memory; the server keeps a hash.
 */
import { StyleSheet } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { useSocialStore } from '../../store/socialStore';
import { space } from '../theme';
import { Button } from './Button';
import { Callout } from './Callout';
import { CodeBlock } from './CodeBlock';
import { Strong, Text } from './Text';

export function RecoveryCodeCard({ style }: { style?: StyleProp<ViewStyle> }) {
  const code = useSocialStore((s) => s.pendingRecoveryCode);
  const username = useSocialStore((s) => s.profile?.username);
  const dismiss = useSocialStore((s) => s.dismissRecoveryCode);
  if (!code) return null;
  return (
    <Callout testID="recovery-code-card" icon="key" tone="yellow" style={style}>
      <Strong>Save your recovery code</Strong>
      <Text style={styles.line}>
        {`If you forget your password, this code is the only way back into ${username ? `@${username}` : 'your account'}. `}
        Keep it somewhere safe, like a password manager. LarpLess won't show it again, and each code works once.
      </Text>
      <CodeBlock testID="recovery-code" code={code} style={styles.code} />
      <Button testID="recovery-code-done" title="I've saved it" variant="primary" onPress={dismiss} style={styles.done} />
    </Callout>
  );
}

const styles = StyleSheet.create({
  line: { marginTop: space.xs },
  code: { marginTop: space.sm, alignSelf: 'stretch' },
  done: { marginTop: space.sm, alignSelf: 'flex-start' },
});
