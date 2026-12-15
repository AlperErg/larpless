/**
 * Summary (D7): stats, breakdown, and a relabel-able timeline of chunks.
 * Shows `lastSummary` by default, or `params.sessionId` when opened from Home/History.
 */
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import type { Chunk, SessionSummary, StudyModule } from '../../contracts/domain';
import { useAppStore } from '../../store/appStore';
import { useNavStore } from '../../store/navStore';
import { useSessionStore } from '../../store/sessionStore';
import { BreakdownBar, Button, Callout, DeleteSession, PrivacyBadge, Tag, Text, ToggleList, ToggleRow } from '../components';
import type { ToggleItem } from '../components';
import { SharePanel } from '../components/SharePanel';
import { Page } from '../layout/Page';
import { breakdownFromChunks, focusPctFromChunks, lookChunk, relookBreakdown } from '../lib/derive';
import { formatDuration, formatLegendDuration, formatLongDate, formatTime, formatTimeS } from '../lib/format';
import { chunkActivity, groupChunkRuns, TIMELINE_PAGE } from '../lib/timeline';
import type { ChunkRun } from '../lib/timeline';
import { colors, fonts, space, themed } from '../theme';
import { useAllModules } from '../lib/useAllModules';

type Patch = Pick<Chunk, 'kind' | 'moduleId' | 'reason'>;

export function SummaryPage() {
  const params = useNavStore((s) => s.params);
  const go = useNavStore((s) => s.go);
  const lastSummary = useSessionStore((s) => s.lastSummary);
  const liveSession = useSessionStore((s) => s.session);
  const storeChunks = useSessionStore((s) => s.chunks);
  const privacy = useSessionStore((s) => s.privacy);
  const relabelChunks = useSessionStore((s) => s.relabelChunks);
  const sessions = useAppStore((s) => s.sessions);
  const modules = useAllModules();
  const getChunks = useAppStore((s) => s.getChunks);

  const wantedId = params.sessionId ?? lastSummary?.id ?? null;
  const summary: SessionSummary | null =
    (wantedId && lastSummary?.id === wantedId ? lastSummary : sessions.find((s) => s.id === wantedId)) ?? lastSummary ?? null;
  const isCurrent = !!summary && liveSession?.id === summary.id;

  // Chunks: the store's for the session that just ended, otherwise loaded from the db.
  const [loaded, setLoaded] = useState<Chunk[] | null>(null);
  useEffect(() => {
    setLoaded(null);
    if (!summary || isCurrent) return undefined;
    let alive = true;
    getChunks(summary.id)
      .then((c) => {
        if (alive) setLoaded(c);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [summary?.id, isCurrent]); // eslint-disable-line react-hooks/exhaustive-deps

  // Optimistic relabels so the bar and tags react instantly; the store/db is the source of truth.
  const [overrides, setOverrides] = useState<Record<string, Patch>>({});
  useEffect(() => setOverrides({}), [summary?.id]);
  const chunks = useMemo(
    () =>
      (isCurrent ? storeChunks : loaded ?? []).map((c) =>
        overrides[c.id] ? { ...c, ...overrides[c.id], source: 'user' as const } : c,
      ),
    [isCurrent, storeChunks, loaded, overrides],
  );

  if (!summary) {
    return (
      <Page testID="page-summary" header={{ icon: 'flag', title: 'Summary' }}>
        <Callout testID="summary-empty" icon="sprout">
          <Text>No finished session yet. Start one and its summary lands here.</Text>
        </Callout>
        <Button title="Go home" variant="secondary" onPress={() => go('home')} style={styles.block} />
      </Page>
    );
  }

  const breakdown = chunks.length ? breakdownFromChunks(chunks, modules) : relookBreakdown(summary.breakdown, modules);
  const focusPct = chunks.length ? focusPctFromChunks(chunks) : summary.focusPct;
  const top = breakdown.find((e) => e.key !== 'distracted');

  const relabel = (cs: Chunk[], patch: Patch) => {
    setOverrides((o) => {
      const next = { ...o };
      for (const c of cs) next[c.id] = patch;
      return next;
    });
    relabelChunks(
      cs.map((c) => c.id),
      patch,
    ).catch((e: unknown) => console.warn('[ui] relabel failed:', e instanceof Error ? e.message : String(e)));
  };

  return (
    <Page
      testID="page-summary"
      header={{
        icon: 'flag',
        title: 'Session complete',
        cover: top?.color ?? null,
        subtitle: (
          <Text variant="small">{`${formatLongDate(summary.startedAt)} · ${formatTime(summary.startedAt)}–${formatTime(summary.endedAt)}`}</Text>
        ),
      }}>
      <View testID="summary-stats" style={styles.stats}>
        <Stat value={formatDuration(summary.totalS)} label="Focus time" />
        <Stat value={`${focusPct}%`} label="Focused" />
        <Stat value={String(summary.pomodoros)} label={summary.pomodoros === 1 ? 'Pomodoro' : 'Pomodoros'} />
      </View>

      <View style={styles.block}>
        <BreakdownBar testID="summary-breakdown" entries={breakdown} legend legendTime />
      </View>

      <SharePanel summary={summary} breakdown={breakdown} focusPct={focusPct} style={styles.section} />

      {isCurrent ? (
        <PrivacyBadge
          framesAnalysed={privacy.framesAnalysed}
          checksWithoutScreenshot={privacy.checksWithoutScreenshot}
          framesStored={privacy.framesStored}
          style={styles.block}
        />
      ) : null}

      <View style={styles.section}>
        {chunks.length ? (
          <Timeline chunks={chunks} modules={modules} onRelabel={relabel} />
        ) : (
          <Text variant="small">{loaded === null && !isCurrent ? 'Loading the timeline…' : 'No checks recorded for this session.'}</Text>
        )}
      </View>

      <View style={[styles.section, styles.row, styles.wrap]}>
        <Button testID="summary-done" title="Done" variant="primary" onPress={() => go('home')} />
        <Button title="History" variant="ghost" onPress={() => go('history')} style={styles.gapLeft} />
        <DeleteSession summary={summary} onDeleted={() => go('history')} style={styles.gapLeft} />
      </View>
    </Page>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <View style={styles.stat}>
      <Text serif style={styles.statValue}>
        {value}
      </Text>
      <Text variant="small">{label}</Text>
    </View>
  );
}

type Relabel = (cs: Chunk[], p: Patch) => void;

/**
 * Consecutive checks that look the same are one row (a run); expanding it relabels the whole run or, below,
 * single checks. Rows are paged. Long sessions used to mount a pressable row per check, which made the page
 * lag while scrolling on macOS (each one re-checks the mouse on every scroll frame).
 */
function Timeline({ chunks, modules, onRelabel }: { chunks: Chunk[]; modules: StudyModule[]; onRelabel: Relabel }) {
  const [open, setOpen] = useState(true);
  const runs = useMemo(() => groupChunkRuns(chunks, modules), [chunks, modules]);
  const outer: ToggleItem = {
    key: 'timeline',
    header: <Text weight="semibold">{`Timeline (${chunks.length} checks)`}</Text>,
  };
  return (
    <View testID="summary-timeline">
      <ToggleRow item={outer} open={open} onToggle={() => setOpen((o) => !o)} />
      {open ? (
        <PagedToggleList
          testID="summary-timeline-more"
          style={styles.timeline}
          items={runs.map((run) => runItem(run, modules, onRelabel))}
        />
      ) : null}
    </View>
  );
}

/** A ToggleList that mounts TIMELINE_PAGE rows at a time, with a "Show more" button under them. */
function PagedToggleList({ items, testID, style }: { items: ToggleItem[]; testID: string; style?: StyleProp<ViewStyle> }) {
  const [shown, setShown] = useState(TIMELINE_PAGE);
  const rest = items.length - shown;
  return (
    <View style={style}>
      <ToggleList items={rest > 0 ? items.slice(0, shown) : items} />
      {rest > 0 ? (
        <Button
          testID={testID}
          title={`Show ${Math.min(rest, TIMELINE_PAGE)} more`}
          variant="ghost"
          onPress={() => setShown((n) => n + TIMELINE_PAGE)}
          style={styles.more}
        />
      ) : null}
    </View>
  );
}

function runItem(run: ChunkRun, modules: StudyModule[], onRelabel: Relabel): ToggleItem {
  if (run.chunks.length === 1) return checkItem(run.chunks[0], modules, onRelabel);
  return {
    key: `run-${run.id}`,
    header: <RunHeader run={run} modules={modules} />,
    body: () => (
      <View>
        <RelabelChips
          testID={`relabel-run-${run.id}`}
          c={run.chunks[0]}
          label={`Relabel all ${run.chunks.length}:`}
          modules={modules}
          onPick={(p) => onRelabel(run.chunks, p)}
        />
        <PagedToggleList
          testID={`run-more-${run.id}`}
          style={styles.runChecks}
          items={run.chunks.map((c) => checkItem(c, modules, onRelabel))}
        />
      </View>
    ),
  };
}

function checkItem(c: Chunk, modules: StudyModule[], onRelabel: Relabel): ToggleItem {
  return {
    key: c.id,
    header: <ChunkHeader c={c} modules={modules} />,
    body: () => <RelabelChips testID={`relabel-${c.id}`} c={c} modules={modules} onPick={(p) => onRelabel([c], p)} />,
  };
}

const SOURCE_LABEL: Record<Chunk['source'], string> = {
  vlm: 'AI',
  rule: 'rule',
  cache: 'cache',
  webcam: 'camera',
  none: '',
  user: 'edited',
  title: 'title',
  embed: 'on-device',
};

function ChunkHeader({ c, modules }: { c: Chunk; modules: StudyModule[] }) {
  const look = lookChunk(c, modules);
  return (
    <View style={styles.chunkRow}>
      <Text variant="small" style={styles.chunkTime}>
        {formatTimeS(c.startedAt)}
      </Text>
      <Tag label={look.label} color={look.color} style={styles.chunkTag} />
      <Text numberOfLines={1} style={styles.flex}>
        {chunkActivity(c)}
      </Text>
      <Text variant="small" numberOfLines={1} style={styles.chunkApp}>
        {[c.appName, SOURCE_LABEL[c.source]].filter(Boolean).join(' · ')}
      </Text>
    </View>
  );
}

function RunHeader({ run, modules }: { run: ChunkRun; modules: StudyModule[] }) {
  const c = run.chunks[0];
  const look = lookChunk(c, modules);
  return (
    <View style={styles.chunkRow}>
      <Text variant="small" style={styles.chunkTime}>
        {formatTimeS(run.startedAt)}
      </Text>
      <Tag label={look.label} color={look.color} style={styles.chunkTag} />
      <Text numberOfLines={1} style={styles.flex}>
        {chunkActivity(c)}
      </Text>
      <Text variant="small" numberOfLines={1} style={styles.chunkApp}>
        {[c.appName, `${run.chunks.length} checks · ${formatLegendDuration(run.totalS)}`].filter(Boolean).join(' · ')}
      </Text>
    </View>
  );
}

function RelabelChips({
  testID,
  c,
  label = 'Relabel:',
  modules,
  onPick,
}: {
  testID: string;
  /** The chunk whose label is shown as selected (a run's first chunk). */
  c: Chunk;
  label?: string;
  modules: StudyModule[];
  onPick: (p: Patch) => void;
}) {
  return (
    <View testID={testID} style={styles.chips}>
      <Text variant="small" style={styles.chipsLabel}>
        {label}
      </Text>
      {modules.map((m) => (
        <Tag
          key={m.id}
          testID={`${testID}-${m.id}`}
          label={m.name}
          color={m.color}
          selected={c.kind === 'subject' && c.moduleId === m.id}
          onPress={() => onPick({ kind: 'subject', moduleId: m.id, reason: null })}
          style={styles.chip}
        />
      ))}
      <Tag
        testID={`${testID}-distracted`}
        label="Distracted"
        color="red"
        selected={c.kind === 'distracted'}
        onPress={() => onPick({ kind: 'distracted', moduleId: null, reason: c.reason ?? 'screen' })}
        style={styles.chip}
      />
      <Tag
        testID={`${testID}-away`}
        label="Away"
        color="gray"
        selected={c.kind === 'away'}
        onPress={() => onPick({ kind: 'away', moduleId: null, reason: null })}
        style={styles.chip}
      />
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center' },
  wrap: { flexWrap: 'wrap' },
  gapLeft: { marginLeft: space.md },
  block: { marginTop: space.lg },
  section: { marginTop: space.xxl },
  stats: { flexDirection: 'row', flexWrap: 'wrap' },
  stat: { marginRight: space.xxxl, marginBottom: space.sm },
  statValue: { fontFamily: fonts.serif, fontSize: 48, lineHeight: 58, color: colors.text },
  timeline: { marginTop: space.xs },
  runChecks: { marginTop: space.sm },
  more: { alignSelf: 'flex-start', marginTop: space.xs },
  chunkRow: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  chunkTime: { width: 64 },
  chunkTag: { marginRight: space.sm, alignSelf: 'center' },
  chunkApp: { marginLeft: space.sm, maxWidth: 160, color: colors.faint },
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  chipsLabel: { marginRight: space.sm },
  chip: { marginRight: space.xs + 2, marginVertical: 2 },
}));
