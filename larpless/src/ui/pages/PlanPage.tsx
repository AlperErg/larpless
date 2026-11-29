import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { PlanItem, StudyModule } from '../../contracts/domain';
import { dayRange, MAX_PLAN_ITEMS, MAX_PLAN_TEXT, planItemsProgress, planProgress } from '../../core/plan';
import type { ItemProgress } from '../../core/plan';
import { detectableSubjects } from '../../core/subjectLibrary';
import { useAppStore } from '../../store/appStore';
import { usePlanStore } from '../../store/planStore';
import { useSessionStore } from '../../store/sessionStore';
import { Button, Callout, Icon, MacPressable, ProgressBar, Segmented, Tag, Text } from '../components';
import { TextField } from '../components/TextField';
import type { IconName, SegmentedOption } from '../components';
import { Page } from '../layout/Page';
import { isLive, startSession } from '../lib/actions';
import { formatDay, formatDuration, formatLongDate } from '../lib/format';
import { planProgressLine, usePlanLoad, useTodaySeconds } from '../lib/usePlan';
import { useAllModules } from '../lib/useAllModules';
import { colors, radius, space, themed } from '../theme';

type Kind = 'subject' | 'todo';

const KIND_OPTIONS: SegmentedOption<Kind>[] = [
  { value: 'subject', label: 'Subject' },
  { value: 'todo', label: 'To-do' },
];

const TARGET_MINUTES = [15, 30, 45, 60, 90, 120, 180];
const TARGET_OPTIONS: SegmentedOption<number>[] = TARGET_MINUTES.map((m) => ({
  value: m,
  label: formatDuration(m * 60),
}));

interface Draft {
  kind: Kind;
  moduleId: string | null;
  minutes: number;
  text: string;
}

const EMPTY_DRAFT: Draft = { kind: 'subject', moduleId: null, minutes: 60, text: '' };

function draftOf(item: PlanItem): Draft {
  const minutes = Math.round(item.targetS / 60);
  return { kind: item.moduleId ? 'subject' : 'todo', moduleId: item.moduleId, minutes: minutes || 60, text: item.text };
}

/** Today (#88): the day's study plan. Subject items fill in from recorded focus time and tick themselves off. */
export function PlanPage() {
  usePlanLoad();
  const plan = usePlanStore((s) => s.plan);
  const date = usePlanStore((s) => s.date);
  const previous = usePlanStore((s) => s.previous);
  const store = usePlanStore.getState;
  const seconds = useTodaySeconds();
  const all = useAllModules();
  const disabled = useAppStore((s) => s.settings.disabledSubjects);
  const live = isLive(useSessionStore((s) => s.status));
  const pickable = useMemo(() => detectableSubjects(all, disabled), [all, disabled]);
  const byId = useMemo(() => new Map(all.map((m) => [m.id, m])), [all]);

  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState<string | null>(null);
  const progress = planProgress(plan, seconds);
  const each = planItemsProgress(plan, seconds);
  const full = plan.items.length >= MAX_PLAN_ITEMS && !editing;

  const text = draft.text.trim();
  const valid = draft.kind === 'subject' ? !!draft.moduleId : !!text;
  const reset = () => {
    setDraft(EMPTY_DRAFT);
    setEditing(null);
  };
  const submit = () => {
    if (!valid || full) return;
    const item = draft.kind === 'subject'
      ? { moduleId: draft.moduleId, text, targetS: draft.minutes * 60 }
      : { moduleId: null, text, targetS: 0 };
    (editing ? store().updateItem(editing, item) : store().addItem(item)).catch(warn);
    reset();
  };

  return (
    <Page
      testID="page-plan"
      header={{ icon: 'listTodo', title: 'Today', subtitle: <Text muted>{formatLongDate(dayRange(date).start)}</Text> }}>
      <Text muted style={styles.lead}>
        Plan what you mean to study today. Subject items fill in from the focus time LarpLess records and tick
        themselves off when you reach the target.
      </Text>

      {previous ? (
        <Callout testID="plan-carry" icon="refresh" tone="blue" style={styles.block}>
          <View style={styles.calloutRow}>
            <Text style={styles.flex}>
              {`${previous.items.length} unfinished ${previous.items.length === 1 ? 'item' : 'items'} from ${formatDay(dayRange(previous.date).start)}.`}
            </Text>
            <Button testID="plan-carry-yes" title="Carry over" variant="secondary" onPress={() => store().carryOver().catch(warn)} />
            <Button testID="plan-carry-no" title="Dismiss" onPress={() => store().dismissCarryOver().catch(warn)} />
          </View>
        </Callout>
      ) : null}

      {plan.items.length ? (
        <View style={styles.block}>
          <Text testID="plan-progress" weight="medium">
            {planProgressLine(progress)}
          </Text>
          <ProgressBar
            testID="plan-progress-bar"
            value={progress.targetS > 0 ? progress.doneS / progress.targetS : progress.done / progress.total}
            style={styles.bar}
          />
          <View testID="plan-items" style={styles.items}>
            {plan.items.map((item, i) => (
              <PlanRow
                key={item.id}
                item={item}
                module={item.moduleId ? byId.get(item.moduleId) : undefined}
                progress={each.get(item.id)!}
                first={i === 0}
                last={i === plan.items.length - 1}
                live={live}
                editing={editing === item.id}
                onEdit={() => {
                  setEditing(item.id);
                  setDraft(draftOf(item));
                }}
              />
            ))}
          </View>
        </View>
      ) : (
        <Callout testID="plan-empty" icon="sprout" style={styles.block}>
          <Text>Nothing planned yet. Add a subject and how long you want to spend on it.</Text>
        </Callout>
      )}

      <Text variant="h2" style={styles.h}>
        {editing ? 'Edit item' : 'Add to today'}
      </Text>
      <Segmented
        testID="plan-kind"
        options={KIND_OPTIONS}
        value={draft.kind}
        onChange={(kind) => setDraft((d) => ({ ...d, kind }))}
        style={styles.field}
      />
      {draft.kind === 'subject' ? (
        <>
          <View testID="plan-subjects" style={[styles.chips, styles.field]}>
            {pickable.map((m) => (
              <Tag
                key={m.id}
                testID={`plan-subject-${m.id}`}
                label={m.name}
                color={m.color}
                selected={draft.moduleId === m.id}
                onPress={() => setDraft((d) => ({ ...d, moduleId: d.moduleId === m.id ? null : m.id }))}
              />
            ))}
          </View>
          <Segmented
            testID="plan-target"
            options={TARGET_OPTIONS}
            value={TARGET_MINUTES.includes(draft.minutes) ? draft.minutes : 60}
            onChange={(minutes) => setDraft((d) => ({ ...d, minutes }))}
            color="green"
            style={styles.field}
          />
        </>
      ) : null}
      <TextField
        testID="plan-text"
        value={draft.text}
        maxLength={MAX_PLAN_TEXT}
        placeholder={draft.kind === 'subject' ? 'Note (optional), e.g. chapter 4' : 'e.g. Finish problem set 3'}
        onChangeText={(t: string) => setDraft((d) => ({ ...d, text: t }))}
        onSubmitEditing={submit}
        style={styles.field}
      />
      <View style={styles.actions}>
        <Button
          testID="plan-add"
          title={editing ? 'Save' : 'Add'}
          icon={editing ? 'check' : 'plus'}
          variant="primary"
          disabled={!valid || full}
          onPress={submit}
        />
        {editing ? <Button testID="plan-cancel" title="Cancel" onPress={reset} /> : null}
        {full ? <Text variant="small">{`A day holds up to ${MAX_PLAN_ITEMS} items.`}</Text> : null}
      </View>
    </Page>
  );
}

function PlanRow({
  item,
  module,
  progress: p,
  first,
  last,
  live,
  editing,
  onEdit,
}: {
  item: PlanItem;
  module: StudyModule | undefined;
  progress: ItemProgress;
  first: boolean;
  last: boolean;
  live: boolean;
  editing: boolean;
  onEdit: () => void;
}) {
  const store = usePlanStore.getState;
  const toggle = () => {
    if (!p.autoDone) store().updateItem(item.id, { doneManually: !item.doneManually }).catch(warn);
  };
  return (
    <View testID={`plan-item-${item.id}`} style={[styles.row, editing ? styles.rowEditing : null]}>
      <MacPressable
        testID={`plan-check-${item.id}`}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: p.done, disabled: p.autoDone }}
        tooltip={p.autoDone ? 'Target reached' : p.done ? 'Mark as not done' : 'Mark as done'}
        enableFocusRing={false}
        onPress={toggle}
        style={[styles.check, p.done ? styles.checkOn : null]}>
        {p.done ? <Icon name="check" size={12} color={colors.onAccent} strokeWidth={2.5} /> : null}
      </MacPressable>
      <View style={styles.flex}>
        <View style={styles.titleRow}>
          {item.moduleId ? <Tag label={module?.name ?? 'Removed subject'} color={module?.color ?? 'gray'} /> : null}
          {item.text ? (
            <Text style={[styles.flexText, p.done && !item.moduleId ? styles.doneText : null]} muted={!!item.moduleId} numberOfLines={2}>
              {item.text}
            </Text>
          ) : null}
        </View>
        {item.moduleId ? (
          <View style={styles.progressRow}>
            <ProgressBar value={p.fraction} style={styles.itemBar} />
            <Text variant="small" testID={`plan-time-${item.id}`}>
              {`${formatDuration(p.doneS)} of ${formatDuration(item.targetS)}`}
            </Text>
          </View>
        ) : null}
      </View>
      <View style={styles.rowActions}>
        {item.moduleId && !p.done && !live ? (
          <Button testID={`plan-start-${item.id}`} title="Start" icon="play" variant="secondary" onPress={() => startSession()} />
        ) : null}
        <IconButton testID={`plan-up-${item.id}`} icon="chevronUp" label="Move up" disabled={first} onPress={() => store().moveItem(item.id, -1).catch(warn)} />
        <IconButton testID={`plan-down-${item.id}`} icon="chevronDown" label="Move down" disabled={last} onPress={() => store().moveItem(item.id, 1).catch(warn)} />
        <IconButton testID={`plan-edit-${item.id}`} icon="pencil" label="Edit" onPress={onEdit} />
        <IconButton testID={`plan-delete-${item.id}`} icon="trash" label="Delete" onPress={() => store().removeItem(item.id).catch(warn)} />
      </View>
    </View>
  );
}

function IconButton({
  icon,
  label,
  onPress,
  disabled,
  testID,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  testID?: string;
}) {
  const [hover, setHover] = useState(false);
  return (
    <MacPressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      tooltip={label}
      disabled={disabled}
      enableFocusRing={false}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={[styles.iconButton, hover && !disabled ? styles.iconButtonHover : null, disabled ? styles.disabled : null]}>
      <Icon name={icon} size={15} color={colors.muted} />
    </MacPressable>
  );
}

const warn = (e: unknown) => console.warn('[ui] plan:', e instanceof Error ? e.message : String(e));

const styles = themed(() => StyleSheet.create({
  lead: { marginBottom: space.lg },
  block: { marginBottom: space.xl },
  calloutRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  flex: { flex: 1 },
  flexText: { flexShrink: 1 },
  bar: { marginTop: space.sm },
  items: { marginTop: space.md },
  // No corner radius: with a bottom-only border it curls up at both ends (the separator must stay straight).
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.md,
    paddingVertical: space.sm + 2,
    paddingHorizontal: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowEditing: { backgroundColor: colors.accentSoft },
  // Centred on the first line (the 22 px subject tag or text line), not on the whole row.
  check: {
    width: 18,
    height: 18,
    marginTop: 2,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: colors.faint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 22 },
  doneText: { textDecorationLine: 'line-through', color: colors.faint },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: 6 },
  itemBar: { flex: 1, maxWidth: 240 },
  rowActions: { flexDirection: 'row', alignItems: 'center', alignSelf: 'center', gap: 2 },
  iconButton: { width: 28, height: 28, borderRadius: radius, alignItems: 'center', justifyContent: 'center' },
  iconButtonHover: { backgroundColor: colors.hover },
  disabled: { opacity: 0.3 },
  h: { marginBottom: space.sm },
  field: { marginBottom: space.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
}));
