import { useRef, useState } from 'react';
import { StyleSheet, Text as RNText, View } from 'react-native';
import type { StyleProp, TextInput, TextStyle, ViewStyle } from 'react-native';
import { IS_WINDOWS } from '../platform';
import { colors, fonts, radius, space, themed } from '../theme';
import type { ModuleDraft } from '../lib/modules';
import { blankDraft, nextTagColor } from '../lib/modules';
import { Icon } from './Icon';
import type { IconName } from './Icon';
import { handledKeys, MacPressable, MacTextInput, MacView } from './mac';
import type { MacKeyEvent } from './mac';
import { Tag } from './Tag';

/** Flattens pasted line breaks so names and comma-separated keywords stay single-line values. */
function withoutBreaks(text: string, joiner: ' ' | ', ' = ' '): string {
  return joiner === ', '
    ? text.replace(/,?\s*[\r\n]+\s*/g, ', ')
    : text.replace(/\s*[\r\n]+\s*/g, ' ');
}

const COMMIT_KEYS = handledKeys([{ key: 'Enter' }]);

export interface EditableTableProps {
  rows: ModuleDraft[];
  onChange: (rows: ModuleDraft[]) => void;
  /** Called when a cell loses focus (good moment to persist). */
  onCommit?: () => void;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

/** Notion-style table for modules: Name | Colour | Keywords, hairline grid, "＋ New" row. */
export function EditableTable({ rows, onChange, onCommit, testID, style }: EditableTableProps) {
  const update = (id: string, patch: Partial<ModuleDraft>) =>
    onChange(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const remove = (id: string) => {
    onChange(rows.filter((r) => r.id !== id));
    onCommit?.();
  };
  const add = () => onChange([...rows, blankDraft(rows.map((r) => r.color))]);

  return (
    <View testID={testID} style={[styles.table, style]}>
      <View style={[styles.row, styles.headerRow]}>
        <HeaderCell icon="type" label="Name" style={styles.colName} />
        <HeaderCell icon="palette" label="Colour" style={styles.colColor} />
        <HeaderCell icon="list" label="Keywords" style={styles.colKeywords} last />
      </View>
      {rows.map((r) => (
        <Row
          key={r.id}
          row={r}
          onName={(name) => update(r.id, { name })}
          onKeywords={(keywordsText) => update(r.id, { keywordsText })}
          onCycleColor={() => {
            update(r.id, { color: nextTagColor(r.color) });
            onCommit?.();
          }}
          onRemove={() => remove(r.id)}
          onBlur={onCommit}
        />
      ))}
      <NewRow onPress={add} />
    </View>
  );
}

function HeaderCell({ icon, label, style, last }: { icon: IconName; label: string; style: StyleProp<ViewStyle>; last?: boolean }) {
  return (
    <View style={[styles.cell, styles.headerCell, last ? null : styles.cellDivider, style]}>
      <Icon name={icon} size={13} color={colors.faint} />
      <RNText style={styles.headerText}>{label}</RNText>
    </View>
  );
}

function Row({
  row,
  onName,
  onKeywords,
  onCycleColor,
  onRemove,
  onBlur,
}: {
  row: ModuleDraft;
  onName: (v: string) => void;
  onKeywords: (v: string) => void;
  onCycleColor: () => void;
  onRemove: () => void;
  onBlur?: () => void;
}) {
  const [hover, setHover] = useState(false);
  return (
    <MacView
      testID={`module-row-${row.id}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={[styles.row, hover ? styles.rowHover : null]}>
      <View style={[styles.cell, styles.cellDivider, styles.colName, styles.topCell]}>
        <CellInput
          testID="module-name"
          value={row.name}
          onChangeText={onName}
          onBlur={onBlur}
          placeholder="Untitled"
          style={[styles.input, styles.inputName, styles.flex]}
        />
      </View>
      <MacPressable
        testID="module-color"
        accessibilityRole="button"
        accessibilityLabel={`Colour ${row.color}, click to change`}
        tooltip="Click to change colour"
        enableFocusRing={false}
        onPress={onCycleColor}
        style={[styles.cell, styles.cellDivider, styles.colColor, styles.colorCell]}>
        <Tag label={row.color} color={row.color} />
      </MacPressable>
      <View style={[styles.cell, styles.colKeywords, styles.keywordsCell]}>
        <CellInput
          testID="module-keywords"
          value={row.keywordsText}
          onChangeText={onKeywords}
          onBlur={onBlur}
          lineBreakJoiner=", "
          placeholder="cell, mitosis, BIO101"
          style={[styles.input, styles.flex]}
        />
        <MacPressable
          testID="module-remove"
          accessibilityRole="button"
          accessibilityLabel="Delete row"
          tooltip="Delete"
          enableFocusRing={false}
          onPress={onRemove}
          style={[styles.remove, hover ? null : styles.invisible]}>
          <Icon name="trash" size={14} color={colors.muted} />
        </MacPressable>
      </View>
    </MacView>
  );
}

/** Wraps to the column width and grows the row; Return still commits (no newline). */
function CellInput({
  testID,
  value,
  onChangeText,
  onBlur,
  lineBreakJoiner = ' ',
  placeholder,
  style,
}: {
  testID: string;
  value: string;
  onChangeText: (v: string) => void;
  onBlur?: () => void;
  lineBreakJoiner?: ' ' | ', ';
  placeholder: string;
  style: StyleProp<TextStyle>;
}) {
  const ref = useRef<TextInput>(null);
  const commit = () => {
    ref.current?.blur();
    onBlur?.();
  };
  const onKeyDown = (e: MacKeyEvent) => {
    if (e.nativeEvent.key === 'Enter') commit();
  };
  return (
    <MacTextInput
      ref={ref}
      testID={testID}
      value={value}
      onChangeText={(text) => onChangeText(withoutBreaks(text, lineBreakJoiner))}
      onBlur={onBlur}
      onSubmitEditing={commit}
      onKeyDown={onKeyDown}
      keyDownEvents={COMMIT_KEYS}
      submitKeyEvents={IS_WINDOWS ? COMMIT_KEYS : undefined}
      multiline
      blurOnSubmit
      submitBehavior="blurAndSubmit"
      scrollEnabled={false}
      placeholder={placeholder}
      placeholderTextColor={colors.faint}
      enableFocusRing={false}
      style={style}
    />
  );
}

function NewRow({ onPress }: { onPress: () => void }) {
  const [hover, setHover] = useState(false);
  return (
    <MacPressable
      testID="module-new"
      accessibilityRole="button"
      enableFocusRing={false}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={[styles.newRow, hover ? styles.rowHover : null]}>
      <View style={styles.newInner}>
        <Icon name="plus" size={14} color={colors.faint} />
        <RNText style={styles.newText}>New</RNText>
      </View>
    </MacPressable>
  );
}

const styles = themed(() => StyleSheet.create({
  table: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  row: {
    flexDirection: 'row',
    minHeight: 34,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  headerRow: { minHeight: 32 },
  rowHover: { backgroundColor: colors.hover },
  cell: { justifyContent: 'center', paddingHorizontal: space.sm },
  cellDivider: { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.border },
  colName: { width: 200 },
  colColor: { width: 120 },
  colKeywords: { flex: 1 },
  colorCell: { alignItems: 'flex-start' },
  keywordsCell: { flexDirection: 'row', alignItems: 'flex-start' },
  /** A wrapped row grows down, so its text cells start at the top. */
  topCell: { justifyContent: 'flex-start' },
  headerCell: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  headerText: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 18, color: colors.muted },
  input: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
    paddingVertical: 6,
    paddingHorizontal: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
  },
  inputName: { fontFamily: fonts.medium },
  flex: { flex: 1 },
  // Lined up with the first line of the keywords (6 padding + (20 line − 22) / 2).
  remove: { width: 22, height: 22, marginTop: 5, borderRadius: radius, alignItems: 'center', justifyContent: 'center' },
  invisible: { opacity: 0 },
  newRow: { height: 32, justifyContent: 'center', paddingHorizontal: space.sm },
  newInner: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  newText: { fontFamily: fonts.regular, fontSize: 14, color: colors.faint },
}));
