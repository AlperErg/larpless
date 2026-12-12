/**
 * Today's study plan (#88): pure helpers for the Today page. A plan is a short list of subjects with a
 * target time (plus plain to-dos); progress comes from the 'subject' chunks LarpLess already records.
 * No React Native, no storage: time and ids are passed in.
 */
import { addDays, format, isValid, parse, startOfDay } from 'date-fns';
import type { Chunk, DayPlan, PlanItem } from '../contracts/domain';
import { newId } from './ids';

/** Longest note or to-do kept. */
export const MAX_PLAN_TEXT = 200;
/** Most items in one day's plan. */
export const MAX_PLAN_ITEMS = 50;
/** Longest target for one item. */
export const MAX_TARGET_S = 12 * 3600;
/** How far back the carry-over offer looks for an earlier plan (covers a weekend or a few days off). */
export const CARRY_LOOKBACK_DAYS = 7;

/** Local calendar day of `at`, as stored: 'yyyy-MM-dd'. */
export function planDate(at: number | Date): string {
  return format(at, 'yyyy-MM-dd');
}

/** [start, end) of a plan's local day, in epoch ms. Local midnights, so a 23 h or 25 h DST day is right. */
export function dayRange(date: string): { start: number; end: number } {
  const d = parse(date, 'yyyy-MM-dd', new Date(0));
  const start = startOfDay(isValid(d) ? d : new Date(0));
  return { start: start.getTime(), end: addDays(start, 1).getTime() };
}

/** The day before `date` ('yyyy-MM-dd'), `n` days back. */
export function daysBefore(date: string, n: number): string {
  return planDate(addDays(dayRange(date).start, -n));
}

export function emptyPlan(date: string): DayPlan {
  return { date, items: [], carryOverHandled: false };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Only the PlanItem fields, bounded; null when it isn't an item. */
export function cleanPlanItem(raw: unknown): PlanItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  const moduleId = typeof r.moduleId === 'string' && r.moduleId ? r.moduleId : null;
  const text = typeof r.text === 'string' ? r.text.trim().slice(0, MAX_PLAN_TEXT) : '';
  const target = typeof r.targetS === 'number' && Number.isFinite(r.targetS) ? Math.round(r.targetS) : 0;
  const targetS = moduleId ? Math.max(0, Math.min(MAX_TARGET_S, target)) : 0;
  // A subject item needs a target, a to-do needs text.
  if (moduleId ? targetS <= 0 : !text) return null;
  return {
    id: r.id,
    moduleId,
    text,
    targetS,
    doneManually: r.doneManually === true,
    order: typeof r.order === 'number' && Number.isFinite(r.order) ? r.order : 0,
  };
}

/** A stored plan, cleaned: known fields only, items sorted and renumbered. Anything unreadable is an empty plan. */
export function cleanPlan(raw: unknown, date: string): DayPlan {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const seen = new Set<string>();
  const items = (Array.isArray(src.items) ? src.items : [])
    .map(cleanPlanItem)
    .filter((i): i is PlanItem => {
      if (!i || seen.has(i.id)) return false;
      seen.add(i.id);
      return true;
    })
    .sort((a, b) => a.order - b.order)
    .slice(0, MAX_PLAN_ITEMS)
    .map((i, order) => ({ ...i, order }));
  return {
    date: typeof src.date === 'string' && DATE_RE.test(src.date) ? src.date : date,
    items,
    carryOverHandled: src.carryOverHandled === true,
  };
}

/**
 * Seconds of 'subject' time per subject within the day of `date`, keyed by moduleId. `rollUp` maps a subject
 * that's off to the subject its time counts as (core/subjectLibrary rollUpSubject). away/unknown/distracted
 * never count. Chunks are deduplicated by id, so a live session's chunks may be passed twice.
 */
export function subjectSecondsOnDay(
  chunks: readonly Chunk[],
  date: string,
  rollUp: (moduleId: string) => string = (id) => id,
): Record<string, number> {
  const { start, end } = dayRange(date);
  const out: Record<string, number> = {};
  // Later copies win: callers pass stored chunks first, then the live (possibly relabelled) ones.
  const byId = new Map<string, Chunk>();
  for (const c of chunks) byId.set(c.id, c);
  for (const c of byId.values()) {
    if (c.kind !== 'subject' || !c.moduleId) continue;
    if (c.startedAt < start || c.startedAt >= end) continue;
    const key = rollUp(c.moduleId);
    out[key] = (out[key] ?? 0) + Math.max(0, c.durationS);
  }
  return out;
}

export interface ItemProgress {
  /** Seconds counted towards the item (subject items; 0 for to-dos). */
  doneS: number;
  /** 0..1 */
  fraction: number;
  /** Ticked by hand, or a subject item whose target is reached. */
  done: boolean;
  /** Done because the target was reached (the checkbox can't untick it). */
  autoDone: boolean;
}

/** One item's progress given the seconds allotted to it (see planItemsProgress). */
export function itemProgress(item: PlanItem, allottedS: number): ItemProgress {
  if (!item.moduleId) {
    return { doneS: 0, fraction: item.doneManually ? 1 : 0, done: item.doneManually, autoDone: false };
  }
  const doneS = Math.max(0, Math.min(allottedS, item.targetS));
  const autoDone = item.targetS > 0 && doneS >= item.targetS;
  const fraction = item.targetS > 0 ? doneS / item.targetS : 0;
  return { doneS, fraction: item.doneManually ? 1 : fraction, done: autoDone || item.doneManually, autoDone };
}

/**
 * Progress of every item, by id. A subject's time fills its items in plan order: the first takes up to its
 * target and the rest flows to the next, so two Maths blocks don't both tick off on the first one's time.
 * An item ticked by hand is skipped and leaves the time to the others.
 */
export function planItemsProgress(plan: DayPlan, seconds: Readonly<Record<string, number>>): Map<string, ItemProgress> {
  const left = new Map(Object.entries(seconds));
  const out = new Map<string, ItemProgress>();
  for (const item of plan.items) {
    let allotted = 0;
    if (item.moduleId && !item.doneManually) {
      const pool = left.get(item.moduleId) ?? 0;
      allotted = Math.min(pool, item.targetS);
      left.set(item.moduleId, pool - allotted);
    }
    out.set(item.id, itemProgress(item, allotted));
  }
  return out;
}

export interface PlanProgress {
  done: number;
  total: number;
  /** Planned subject time reached, each item capped at its target (an item ticked by hand counts in full). */
  doneS: number;
  /** Planned subject time. */
  targetS: number;
}

export function planProgress(plan: DayPlan, seconds: Readonly<Record<string, number>>): PlanProgress {
  const each = planItemsProgress(plan, seconds);
  let done = 0;
  let doneS = 0;
  let targetS = 0;
  for (const item of plan.items) {
    const p = each.get(item.id)!;
    if (p.done) done++;
    if (!item.moduleId) continue;
    targetS += item.targetS;
    doneS += item.doneManually ? item.targetS : p.doneS;
  }
  return { done, total: plan.items.length, doneS, targetS };
}

/**
 * Subjects with a goal still open today: a subject item that isn't ticked by hand and hasn't reached its target,
 * in plan order, each subject once. The classifier leans towards these (core/goals.ts).
 */
export function activeGoalSubjects(plan: DayPlan, seconds: Readonly<Record<string, number>>): string[] {
  const each = planItemsProgress(plan, seconds);
  const out: string[] = [];
  for (const item of plan.items) {
    if (item.moduleId && !each.get(item.id)?.done && !out.includes(item.moduleId)) out.push(item.moduleId);
  }
  return out;
}

/** Every item done (an empty plan isn't complete). */
export function isPlanComplete(plan: DayPlan, seconds: Readonly<Record<string, number>>): boolean {
  const p = planProgress(plan, seconds);
  return p.total > 0 && p.done === p.total;
}

export interface NewPlanItem {
  moduleId: string | null;
  text: string;
  targetS: number;
}

/** Append an item. Returns the plan unchanged when the item is invalid or the plan is full. */
export function addPlanItem(plan: DayPlan, item: NewPlanItem, now: number): DayPlan {
  if (plan.items.length >= MAX_PLAN_ITEMS) return plan;
  const clean = cleanPlanItem({ ...item, id: newId('pln', now), doneManually: false, order: plan.items.length });
  return clean ? { ...plan, items: [...plan.items, clean] } : plan;
}

/** Edit one item (subject, text, target, tick). Invalid edits leave it as it was. */
export function updatePlanItem(plan: DayPlan, id: string, patch: Partial<Omit<PlanItem, 'id' | 'order'>>): DayPlan {
  return {
    ...plan,
    items: plan.items.map((i) => (i.id === id ? cleanPlanItem({ ...i, ...patch }) ?? i : i)),
  };
}

export function removePlanItem(plan: DayPlan, id: string): DayPlan {
  return { ...plan, items: plan.items.filter((i) => i.id !== id).map((i, order) => ({ ...i, order })) };
}

/** Move an item one place up (-1) or down (+1). */
export function movePlanItem(plan: DayPlan, id: string, by: -1 | 1): DayPlan {
  const from = plan.items.findIndex((i) => i.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= plan.items.length) return plan;
  const items = [...plan.items];
  [items[from], items[to]] = [items[to], items[from]];
  return { ...plan, items: items.map((i, order) => ({ ...i, order })) };
}

/** Items of an earlier plan that weren't done that day. */
export function unfinishedItems(plan: DayPlan, seconds: Readonly<Record<string, number>>): PlanItem[] {
  const each = planItemsProgress(plan, seconds);
  return plan.items.filter((i) => !each.get(i.id)?.done);
}

/**
 * Copy `items` onto the end of `today` as new, unticked items (same subject, text and target) and mark the
 * offer handled. Items already on today's plan (same subject and text) aren't added twice.
 */
export function carryOver(today: DayPlan, items: readonly PlanItem[], now: number): DayPlan {
  const key = (i: { moduleId: string | null; text: string }) => `${i.moduleId ?? ''}\u0000${i.text.toLowerCase()}`;
  const have = new Set(today.items.map(key));
  let next: DayPlan = { ...today, carryOverHandled: true };
  items.forEach((i, n) => {
    if (have.has(key(i))) return;
    have.add(key(i));
    next = addPlanItem(next, { moduleId: i.moduleId, text: i.text, targetS: i.targetS }, now + n);
  });
  return next;
}
