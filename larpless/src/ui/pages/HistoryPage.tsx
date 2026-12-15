import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { addDays, format } from 'date-fns';
import { useAppStore } from '../../store/appStore';
import { useNavStore } from '../../store/navStore';
import { Button, Callout, Strong, Tag, Text, ToggleList, sessionToggleItem } from '../components';
import { StatsRing } from '../components/stats/StatsRing';
import { Page } from '../layout/Page';
import { groupByWeek, totalsBySubject } from '../lib/derive';
import { formatDuration, formatHours } from '../lib/format';
import { colors, space, themed } from '../theme';
import { useAllModules } from '../lib/useAllModules';

/**
 * Sessions listed before "Show more", and how many each press adds. Every row is a pressable, and on macOS each
 * one re-checks the mouse on every scroll frame, so listing a whole history made the page lag as it grew.
 */
export const HISTORY_PAGE = 20;

/** The weeks to list and how many of each week's sessions fit in the first `limit` sessions (newest first). */
export function pageWeeks<W extends { sessions: unknown[] }>(weeks: W[], limit: number): Array<{ week: W; count: number }> {
  const out: Array<{ week: W; count: number }> = [];
  let left = limit;
  for (const week of weeks) {
    if (left <= 0) break;
    const count = Math.min(left, week.sessions.length);
    out.push({ week, count });
    left -= count;
  }
  return out;
}

export function HistoryPage() {
  const sessions = useAppStore((s) => s.sessions);
  const modules = useAllModules();
  const go = useNavStore((s) => s.go);
  const weeks = useMemo(() => groupByWeek(sessions), [sessions]);
  const totals = useMemo(() => totalsBySubject(sessions, modules), [sessions, modules]);
  const totalS = sessions.reduce((a, s) => a + s.totalS, 0);
  const open = (id: string) => go('summary', { sessionId: id });
  const [shown, setShown] = useState(HISTORY_PAGE);
  const rest = sessions.length - shown;

  return (
    <Page testID="page-history" header={{ icon: 'calendar', title: 'History' }}>
      {sessions.length === 0 ? (
        <Callout testID="history-empty" icon="sprout">
          <Text>Nothing here yet. Finish a session and it shows up, grouped by week.</Text>
        </Callout>
      ) : (
        <>
          <Text muted>
            <Strong color={colors.text}>{formatDuration(totalS)}</Strong>
            {` across ${sessions.length} session${sessions.length === 1 ? '' : 's'}`}
          </Text>

          <StatsRing testID="history-stats" sessions={sessions} style={styles.section} />

          <View style={styles.section}>
            <Text variant="h3" style={styles.h3}>
              By subject
            </Text>
            <View testID="history-totals" style={styles.totals}>
              {totals.map((t) => (
                <View key={t.key} style={styles.total}>
                  <Tag label={t.label} color={t.color} />
                  <Text weight="medium" style={styles.totalHours}>
                    {formatHours(t.seconds)}
                  </Text>
                </View>
              ))}
            </View>
          </View>

          {pageWeeks(weeks, shown).map(({ week: w, count }) => (
            <View key={w.key} testID={`week-${w.key}`} style={styles.section}>
              <View style={styles.weekHeader}>
                <Text variant="h3">{`Week of ${format(w.weekStart, 'd MMM')}–${format(addDays(w.weekStart, 6), 'd MMM')}`}</Text>
                <Text muted style={styles.weekTotal}>
                  {`${formatDuration(w.totalS)} · ${w.sessions.length} session${w.sessions.length === 1 ? '' : 's'}`}
                </Text>
              </View>
              <ToggleList items={w.sessions.slice(0, count).map((s) => sessionToggleItem(s, modules, open, true))} />
            </View>
          ))}
          {rest > 0 ? (
            <Button
              testID="history-more"
              title={`Show ${Math.min(rest, HISTORY_PAGE)} more`}
              variant="secondary"
              onPress={() => setShown((n) => n + HISTORY_PAGE)}
              style={styles.more}
            />
          ) : null}
        </>
      )}
    </Page>
  );
}

const styles = themed(() => StyleSheet.create({
  section: { marginTop: space.xxl },
  h3: { marginBottom: space.sm },
  totals: { flexDirection: 'row', flexWrap: 'wrap' },
  total: { flexDirection: 'row', alignItems: 'center', marginRight: space.xl, marginBottom: space.sm },
  totalHours: { marginLeft: space.sm },
  weekHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    paddingBottom: space.xs,
    marginBottom: space.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  weekTotal: { marginLeft: space.md },
  more: { alignSelf: 'flex-start', marginTop: space.xl },
}));
