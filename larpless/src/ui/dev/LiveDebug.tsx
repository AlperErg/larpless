/**
 * Dev tools → live results (#113): the screen checks, each model's raw answer and the webcam's object detection,
 * from store/debugStore.ts. Developer builds only (config.SHOW_DEV_TOOLS).
 */
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import type { TagColor } from '../../contracts/domain';
import { TEXT_DISTRACTIONS } from '../../core/screenModel';
import { localDistractions } from '../../core/screenLanguage';
import { allSubjects } from '../../core/subjectLibrary';
import { useAppStore } from '../../store/appStore';
import { useDebugStore } from '../../store/debugStore';
import type { DebugScreenEvent, DebugVerdict } from '../../store/debugStore';
import { Button, ProgressBar, Tag, Text } from '../components';
import { colors, fonts, radius, space, tag, themed } from '../theme';

/** Screen events drawn (the store keeps more for __FL). */
const SHOWN_EVENTS = 25;
const TOP_SCORES = 3;

type Names = (id: string) => string;

const pad = (n: number) => String(n).padStart(2, '0');
export function clock(at: number): string {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const ms = (v: number | undefined) => (v === undefined ? '' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);

function verdictLabel(v: DebugVerdict | null, names: Names): string {
  if (!v) return 'No verdict';
  if (v.studying) return v.moduleId ? names(v.moduleId) : 'Studying';
  return v.activity ? `Not study · ${v.activity}` : 'Not study';
}

function verdictColor(v: DebugVerdict | null): TagColor {
  if (!v) return 'gray';
  return v.studying ? 'green' : 'red';
}

/** Highest `n` entries of a score record, labelled. */
export function topScores(rec: Record<string, number> | null, names: Names, n = TOP_SCORES, digits = 2): string {
  if (!rec) return '—';
  const rows = Object.entries(rec)
    .filter(([, v]) => Number.isFinite(v))
    .sort((a, b) => b[1] - a[1])
    .slice(0, n);
  return rows.length ? rows.map(([k, v]) => `${names(k)} ${v.toFixed(digits)}`).join(' · ') : '—';
}

function EventRow({ e, names, textNames }: { e: DebugScreenEvent; names: Names; textNames: Names }) {
  const head = (kind: string, kindColor: TagColor, detail: string) => (
    <View style={styles.rowHead}>
      <Text variant="small" style={styles.time}>
        {clock(e.at)}
      </Text>
      <Tag label={kind} color={kindColor} style={styles.kind} />
      <Tag label={verdictLabel(e.verdict, names)} color={verdictColor(e.verdict)} style={styles.kind} />
      {e.verdict ? <Text variant="small">{pct(e.verdict.confidence)}</Text> : null}
      <Text variant="small" style={styles.detail} numberOfLines={1}>
        {detail}
      </Text>
    </View>
  );

  if (e.kind === 'check') {
    const source = e.verdict?.source ?? 'none';
    const bits = [
      e.appName ?? '',
      e.tookScreenshot ? 'screenshot' : '',
      ms(e.tookMs),
      e.error ? `error: ${e.error}` : '',
      e.unsure ? 'unsure' : '',
      e.fellBehind ? 'fell behind' : '',
      e.gen !== undefined ? `#${e.gen}` : '',
    ].filter(Boolean);
    return (
      <View testID="debug-event-check" style={styles.row}>
        {head(`check · ${source}`, e.error ? 'orange' : 'blue', bits.join(' · '))}
        {e.verdict?.studying && e.verdict.activity ? (
          <Text variant="small" style={styles.sub}>
            {e.verdict.activity}
          </Text>
        ) : null}
      </View>
    );
  }

  if (e.kind === 'vlm') {
    const size = e.width && e.height ? `${e.width}×${e.height}` : '';
    const bits = [e.input === 'title' ? 'title only' : size, ms(e.tookMs), e.verdict ? '' : 'failed or unparseable'].filter(Boolean);
    return (
      <View testID="debug-event-vlm" style={styles.row}>
        {head('Ollama', 'purple', bits.join(' · '))}
        {e.verdict?.studying && e.verdict.activity ? (
          <Text variant="small" style={styles.sub}>
            {e.verdict.activity}
          </Text>
        ) : null}
      </View>
    );
  }

  const t = e.timings;
  const bits = [
    e.error ? `error: ${e.error}` : '',
    ms(e.tookMs),
    t ? `capture ${ms(t.captureMs)}, ocr ${ms(t.ocrMs)}, image ${ms(t.imageMs)}, text ${ms(t.textMs)}` : '',
    e.error ? '' : `${e.ocrChars} chars`,
  ].filter(Boolean);
  return (
    <View testID="debug-event-screenModel" style={styles.row}>
      {head('screen model', 'yellow', bits.join(' · '))}
      {e.error ? null : (
        <>
          <Text variant="small" style={styles.mono}>
            image {topScores(e.image, names)}
          </Text>
          <Text variant="small" style={styles.mono}>
            text {topScores(e.text, textNames)}
          </Text>
          <Text variant="small" style={styles.mono}>
            keywords {topScores(e.keywords && Object.fromEntries(Object.entries(e.keywords).filter(([, v]) => v > 0)), names, TOP_SCORES, 0)}
          </Text>
        </>
      )}
    </View>
  );
}

export function LiveDebug() {
  const events = useDebugStore((s) => s.events);
  const samples = useDebugStore((s) => s.samples);
  const clear = useDebugStore((s) => s.clear);
  const modules = useAppStore((s) => s.modules);
  const mode = useAppStore((s) => s.settings.classifierMode);
  const webcamSetting = useAppStore((s) => s.settings.webcamEnabled);

  const language = useAppStore((s) => s.settings.screenLanguage);

  // Subject ids → names. The image prompts' 'study:<i>'/'distract:<i>' are SigLIP prompts of their own
  // (scripts/embed_bench/prompts.py), so only the text row names its distractions.
  const names = useMemo<Names>(() => {
    const byId = new Map(allSubjects(modules).map((m) => [m.id, m.name]));
    return (id) => byId.get(id) ?? id;
  }, [modules]);
  const textNames = useMemo<Names>(() => {
    const distractions = [...TEXT_DISTRACTIONS, ...localDistractions(language)];
    return (id) => {
      const distract = /^distract:(\d+)$/.exec(id);
      const text = distract ? distractions[Number(distract[1])] : undefined;
      return text ? `distract:${text.split(':')[0]}` : names(id);
    };
  }, [names, language]);

  const latest = samples.length ? samples[samples.length - 1] : null;

  return (
    <View testID="debug-live">
      <View style={styles.titleRow}>
        <Text variant="h3" style={styles.flex}>
          Screen checks
        </Text>
        <Button testID="debug-clear" title="Clear" variant="ghost" onPress={clear} />
      </View>
      <Text variant="small" style={styles.note}>
        Reader: {mode === 'classifier' ? 'on-device classifier' : 'Vision LLM (Ollama)'}. Newest first. A check is what the
        session used (after rules, cache and the subject roll-up); Ollama and screen model rows are the model's raw answer.
      </Text>
      {events.length ? (
        <View style={styles.list}>
          {events.slice(0, SHOWN_EVENTS).map((e) => (
            <EventRow key={e.id} e={e} names={names} textNames={textNames} />
          ))}
        </View>
      ) : (
        <Text variant="small" style={styles.empty}>
          No checks yet. They appear during a real session (a demo session replays saved chunks and checks nothing).
        </Text>
      )}

      <Text variant="h3" style={styles.h}>
        Webcam detection
      </Text>
      {latest ? (
        <View testID="debug-webcam">
          <View style={styles.rowHead}>
            <Text variant="small" style={styles.time}>
              {clock(latest.t)}
            </Text>
            <Tag label={latest.personPresent ? 'Person' : 'No person'} color={latest.personPresent ? 'green' : 'gray'} style={styles.kind} />
            <Tag label={latest.phoneVisible ? 'Phone' : 'No phone'} color={latest.phoneVisible ? 'red' : 'gray'} style={styles.kind} />
            <Text variant="small">phone score {latest.phoneScore.toFixed(2)}</Text>
          </View>
          <ProgressBar value={latest.phoneScore} style={styles.bar} />
          <View style={styles.strip} accessibilityLabel={`Last ${samples.length} webcam samples`}>
            {samples.map((s, i) => (
              <View
                key={i}
                style={[styles.cell, { backgroundColor: s.phoneVisible ? tag.red.text : s.personPresent ? tag.green.text : colors.border }]}
              />
            ))}
          </View>
          <Text variant="small" style={styles.note}>
            Last {samples.length} samples, oldest first: green person, red phone, grey nobody.
          </Text>
        </View>
      ) : (
        <Text variant="small" style={styles.empty}>
          {webcamSetting
            ? 'No samples yet. The webcam runs only during a real session (not a demo).'
            : 'No samples. The webcam is off in Settings.'}
        </Text>
      )}
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  flex: { flex: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', marginBottom: space.xs },
  h: { marginTop: space.xl, marginBottom: space.sm },
  note: { marginBottom: space.md },
  empty: { marginBottom: space.md, color: colors.faint },
  list: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  row: { paddingVertical: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  rowHead: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  time: { fontFamily: fonts.mono, marginRight: space.sm },
  kind: { marginRight: space.sm },
  detail: { flex: 1, marginLeft: space.sm, minWidth: 120 },
  sub: { marginTop: space.xs },
  mono: { fontFamily: fonts.mono, marginTop: space.xs },
  bar: { marginTop: space.sm, maxWidth: 240 },
  strip: { flexDirection: 'row', marginTop: space.sm, marginBottom: space.xs, flexWrap: 'wrap' },
  cell: { width: 8, height: 16, marginRight: 2, borderRadius: radius / 5 },
}));
