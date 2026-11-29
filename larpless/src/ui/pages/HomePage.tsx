import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { startOfWeek } from 'date-fns';
import type { PomodoroPreset } from '../../contracts/domain';
import { useAppStore } from '../../store/appStore';
import { useNavStore } from '../../store/navStore';
import { useSessionStore } from '../../store/sessionStore';
import { Button, Callout, Heatmap, Icon, PomodoroPicker, ProgressBar, Strong, Text, ToggleList, isAltPress, sessionToggleItem } from '../components';
import { Page } from '../layout/Page';
import { isLive, startSession } from '../lib/actions';
import { streakDays } from '../lib/derive';
import { formatDuration, homeGreeting } from '../lib/format';
import { colors, space } from '../theme';
import { ALT, MOD } from '../platform';
import { useAllModules } from '../lib/useAllModules';
import { planProgress } from '../../core/plan';
import { usePlanStore } from '../../store/planStore';
import { planProgressLine, usePlanLoad, useTodaySeconds } from '../lib/usePlan';

const RECENT = 7;

/** Times Home has been opened since launch; each visit shows the next greeting. */
let homeVisits = 0;

export function HomePage() {
  // Fixed for as long as the page stays mounted, so the greeting doesn't change under the reader.
  const [visit] = useState(() => homeVisits++);
  const sessions = useAppStore((s) => s.sessions);
  const modules = useAllModules();
  const pomodoroDefault = useAppStore((s) => s.settings.pomodoroDefault);
  const pomodoroCustom = useAppStore((s) => s.settings.pomodoroCustom);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const status = useSessionStore((s) => s.status);
  const go = useNavStore((s) => s.go);

  // Local mirror so the chips respond immediately even before the store persists the setting.
  const [preset, setPreset] = useState<PomodoroPreset | 'off'>(pomodoroDefault);
  useEffect(() => setPreset(pomodoroDefault), [pomodoroDefault]);

  const now = Date.now();
  const streak = useMemo(() => streakDays(sessions, now), [sessions]); // eslint-disable-line react-hooks/exhaustive-deps
  const weekS = useMemo(() => {
    const ws = startOfWeek(now, { weekStartsOn: 1 }).getTime();
    return sessions.filter((s) => s.startedAt >= ws).reduce((a, s) => a + s.totalS, 0);
  }, [sessions]); // eslint-disable-line react-hooks/exhaustive-deps
  const recent = sessions.slice(0, RECENT);
  const live = isLive(status);

  return (
    <Page
      testID="page-home"
      header={{ icon: 'target', title: 'LarpLess', subtitle: <Text muted>{homeGreeting(now, streak, visit)}</Text> }}>
      {live ? (
        <Callout testID="home-live" icon="timer" tone="green">
          <View style={styles.liveRow}>
            <Text style={styles.flex}>
              A session is {status === 'break' ? 'on a break' : status === 'paused' ? 'paused' : 'running'}.
            </Text>
            <Button title="Open session" variant="secondary" onPress={() => go('session')} />
          </View>
        </Callout>
      ) : (
        <View>
          <View style={styles.startRow}>
            <Button
              testID="start-session"
              title="Start session"
              icon="play"
              variant="primary"
              size="lg"
              tooltip={`${ALT}click for a demo session`}
              onPress={(e) => startSession({ pomodoro: preset, demo: isAltPress(e) })}
            />
            <View style={styles.preset}>
              <Text variant="small" style={styles.presetLabel}>
                Pomodoro
              </Text>
              <PomodoroPicker
                value={preset}
                custom={pomodoroCustom}
                onChange={(v) => {
                  setPreset(v);
                  updateSettings({ pomodoroDefault: v }).catch(() => {});
                }}
                onCustomChange={(c) => updateSettings({ pomodoroCustom: c }).catch(() => {})}
              />
            </View>
          </View>
          <Text variant="small" style={styles.tip}>
            {`${ALT}click Start for a demo session · ${MOD}K for every command`}
          </Text>
        </View>
      )}

      <TodayCard onOpen={() => go('plan')} />

      <View style={styles.section}>
        <View style={styles.streakRow}>
          <View style={styles.streakTitle}>
            <Icon name="flame" size={18} color={colors.text} />
            <Text variant="h2" testID="streak">
              {streak > 0 ? `${streak}-day streak` : 'No streak yet'}
            </Text>
          </View>
          <Text muted style={styles.week}>
            This week: <Strong>{formatDuration(weekS)}</Strong>
          </Text>
        </View>
        <Heatmap testID="home-heatmap" sessions={sessions} style={styles.heatmap} />
      </View>

      <View style={styles.section}>
        <Text variant="h3" style={styles.h3}>
          Recent sessions
        </Text>
        {recent.length ? (
          <ToggleList testID="recent-sessions" items={recent.map((s) => sessionToggleItem(s, modules, (id) => go('summary', { sessionId: id })))} />
        ) : (
          <Callout testID="home-empty" icon="sprout">
            <Text>No sessions yet. Your first one will show up here.</Text>
          </Callout>
        )}
        {sessions.length > RECENT ? (
          <Button title={`All ${sessions.length} sessions →`} variant="ghost" onPress={() => go('history')} style={styles.more} />
        ) : null}
      </View>
    </Page>
  );
}

/** Today's plan at a glance (#88): progress when there is a plan, else a way to make one. */
function TodayCard({ onOpen }: { onOpen: () => void }) {
  usePlanLoad();
  const plan = usePlanStore((s) => s.plan);
  const seconds = useTodaySeconds();
  if (!plan.items.length) {
    return (
      <View style={styles.today}>
        <Button testID="home-plan-today" title="Plan today" icon="listTodo" variant="ghost" onPress={onOpen} />
      </View>
    );
  }
  const p = planProgress(plan, seconds);
  return (
    <View testID="home-today" style={[styles.today, styles.todayCard]}>
      <View style={styles.liveRow}>
        <Icon name="listTodo" size={16} color={colors.text} />
        <Text style={[styles.flex, styles.todayText]} testID="home-today-progress">
          <Strong>Today</Strong>
          {`  ${planProgressLine(p)}`}
        </Text>
        <Button testID="home-open-plan" title="Open" variant="secondary" onPress={onOpen} />
      </View>
      <ProgressBar value={p.targetS > 0 ? p.doneS / p.targetS : p.done / p.total} style={styles.todayBar} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  today: { marginTop: space.lg, alignItems: 'flex-start' },
  todayCard: { alignItems: 'stretch' },
  todayText: { marginLeft: space.sm, marginRight: space.sm },
  todayBar: { marginTop: space.sm },
  liveRow: { flexDirection: 'row', alignItems: 'center' },
  startRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  preset: { flexDirection: 'row', alignItems: 'center', marginLeft: space.xl },
  presetLabel: { marginRight: space.sm },
  tip: { marginTop: space.sm },
  block: { marginTop: space.lg },
  section: { marginTop: space.xxl },
  streakRow: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap' },
  streakTitle: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  week: { marginLeft: space.lg },
  heatmap: { marginTop: space.md },
  h3: { marginBottom: space.sm },
  more: { marginTop: space.sm },
});
