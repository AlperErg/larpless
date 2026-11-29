import type { Chunk, ChunkKind, DayPlan, PlanItem } from '../../src/contracts/domain';
import { createDb, createMemoryKv, KEYS } from '../../src/core/db';
import {
  addPlanItem, carryOver, cleanPlan, dayRange, daysBefore, emptyPlan, isPlanComplete, itemProgress, MAX_PLAN_ITEMS, planItemsProgress,
  MAX_PLAN_TEXT, movePlanItem, planDate, planProgress, removePlanItem, subjectSecondsOnDay, unfinishedItems,
  updatePlanItem,
} from '../../src/core/plan';
import { allSubjects, librarySubjectId, rollUpSubject } from '../../src/core/subjectLibrary';

/** Local wall-clock time, so the suite holds in any time zone. */
const at = (y: number, mo: number, d: number, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

let n = 0;
function chunk(startedAt: number, kind: ChunkKind, moduleId: string | null, durationS = 30, id = `c${n++}`): Chunk {
  return {
    id,
    sessionId: 's1',
    index: 0,
    startedAt,
    durationS,
    kind,
    moduleId: kind === 'subject' ? moduleId : null,
    reason: kind === 'distracted' ? 'screen' : null,
    activity: '',
    confidence: 1,
    source: 'vlm',
    appName: null,
  };
}

const item = (p: Partial<PlanItem>): PlanItem => ({
  id: `pln_${n++}`,
  moduleId: 'bio',
  text: '',
  targetS: 3600,
  doneManually: false,
  order: 0,
  ...p,
});
const planOf = (items: PlanItem[], date = '2026-11-18'): DayPlan => ({ date, items, carryOverHandled: false });

describe('days', () => {
  it('planDate is the local calendar day', () => {
    expect(planDate(at(2026, 11, 18, 0, 0))).toBe('2026-11-18');
    expect(planDate(at(2026, 11, 18, 23, 59))).toBe('2026-11-18');
  });

  it('a day runs from local midnight to the next, so DST days are 23 h or 25 h where they occur', () => {
    for (const [y, m, d] of [
      [2026, 3, 29], // EU spring forward
      [2026, 10, 25], // EU fall back
      [2026, 3, 8], // US spring forward
      [2026, 11, 1], // US fall back
    ]) {
      const date = planDate(at(y, m, d));
      const { start, end } = dayRange(date);
      expect(start).toBe(new Date(y, m - 1, d).getTime());
      expect(end).toBe(new Date(y, m - 1, d + 1).getTime());
      // A chunk late that evening still belongs to the day.
      expect(subjectSecondsOnDay([chunk(at(y, m, d, 23, 30), 'subject', 'bio')], date)).toEqual({ bio: 30 });
    }
  });

  it('daysBefore crosses months and years', () => {
    expect(daysBefore('2026-03-01', 1)).toBe('2026-02-28');
    expect(daysBefore('2026-01-01', 1)).toBe('2025-12-31');
  });
});

describe('subjectSecondsOnDay', () => {
  const date = '2026-11-18';

  it('counts only subject time on that day', () => {
    const chunks = [
      chunk(at(2026, 11, 18, 9), 'subject', 'bio'),
      chunk(at(2026, 11, 18, 9, 1), 'subject', 'bio', 15),
      chunk(at(2026, 11, 18, 10), 'subject', 'maths'),
      chunk(at(2026, 11, 18, 11), 'distracted', null),
      chunk(at(2026, 11, 18, 11), 'away', null),
      chunk(at(2026, 11, 18, 11), 'unknown', null),
      chunk(at(2026, 11, 17, 23, 59), 'subject', 'bio'), // yesterday
      chunk(at(2026, 11, 19, 0, 0), 'subject', 'bio'), // tomorrow
    ];
    expect(subjectSecondsOnDay(chunks, date)).toEqual({ bio: 45, maths: 30 });
  });

  it('a chunk passed twice (saved and live) counts once, the later copy winning', () => {
    const saved = chunk(at(2026, 11, 18, 9), 'subject', 'bio', 30, 'same');
    const relabelled = { ...saved, moduleId: 'maths' };
    expect(subjectSecondsOnDay([saved, relabelled], date)).toEqual({ maths: 30 });
  });

  it('time on a subject that is off counts towards its general subject', () => {
    const algorithms = librarySubjectId('Algorithms');
    const programming = librarySubjectId('Programming');
    const all = allSubjects([]);
    const rollUp = (id: string) => rollUpSubject(id, all, [algorithms]);
    const seconds = subjectSecondsOnDay([chunk(at(2026, 11, 18, 9), 'subject', algorithms)], date, rollUp);
    expect(seconds).toEqual({ [programming]: 30 });
  });
});

describe('progress', () => {
  it('a subject item fills from its subject time and ticks itself off at the target', () => {
    const it1 = item({ moduleId: 'bio', targetS: 600 });
    expect(itemProgress(it1, 300)).toEqual({ doneS: 300, fraction: 0.5, done: false, autoDone: false });
    expect(itemProgress(it1, 900)).toMatchObject({ doneS: 600, fraction: 1, done: true, autoDone: true });
    expect(itemProgress({ ...it1, doneManually: true }, 0)).toMatchObject({ fraction: 1, done: true, autoDone: false });
  });

  it('a to-do is done only when ticked', () => {
    const todo = item({ moduleId: null, text: 'Problem set 3', targetS: 0 });
    expect(planItemsProgress(planOf([todo]), { bio: 9999 }).get(todo.id)?.done).toBe(false);
    expect(itemProgress({ ...todo, doneManually: true }, 0).done).toBe(true);
  });

  it('items on the same subject fill in plan order; one ticked by hand leaves the time to the rest', () => {
    const first = item({ moduleId: 'maths', targetS: 2700 });
    const second = item({ moduleId: 'maths', targetS: 1800 });
    const each = planItemsProgress(planOf([first, second]), { maths: 3000 });
    expect(each.get(first.id)).toMatchObject({ doneS: 2700, done: true });
    expect(each.get(second.id)).toMatchObject({ doneS: 300, done: false });
    const manual = planItemsProgress(planOf([{ ...first, doneManually: true }, second]), { maths: 3000 });
    expect(manual.get(second.id)).toMatchObject({ doneS: 1800, done: true });
  });

  it('plan totals cap each item at its target and never double count shared time', () => {
    const plan = planOf([
      item({ moduleId: 'bio', targetS: 3600 }),
      item({ moduleId: 'maths', targetS: 2700 }),
      item({ moduleId: 'maths', targetS: 1800, text: 'second block' }),
      item({ moduleId: null, text: 'Email tutor', targetS: 0, doneManually: true }),
    ]);
    const p = planProgress(plan, { bio: 5000, maths: 3000 });
    // bio capped at 1 h; maths 3000 of 4500 shared by two items.
    expect(p).toEqual({ done: 3, total: 4, doneS: 3600 + 3000, targetS: 3600 + 4500 });
    expect(isPlanComplete(plan, { bio: 5000, maths: 3000 })).toBe(false);
    expect(isPlanComplete(plan, { bio: 5000, maths: 4500 })).toBe(true);
    expect(isPlanComplete(planOf([]), {})).toBe(false);
  });
});

describe('editing', () => {
  const now = at(2026, 11, 18, 8);

  it('adds valid items and ignores invalid ones', () => {
    let p = emptyPlan('2026-11-18');
    p = addPlanItem(p, { moduleId: 'bio', text: '  ch 4 ', targetS: 3600 }, now);
    p = addPlanItem(p, { moduleId: null, text: 'Problem set', targetS: 999 }, now);
    expect(p.items.map((i) => [i.moduleId, i.text, i.targetS, i.order])).toEqual([
      ['bio', 'ch 4', 3600, 0],
      [null, 'Problem set', 0, 1],
    ]);
    expect(addPlanItem(p, { moduleId: 'bio', text: '', targetS: 0 }, now)).toBe(p); // subject without a target
    expect(addPlanItem(p, { moduleId: null, text: '   ', targetS: 0 }, now)).toBe(p); // empty to-do
  });

  it('stops at the item limit', () => {
    let p = emptyPlan('2026-11-18');
    for (let i = 0; i < MAX_PLAN_ITEMS + 5; i++) p = addPlanItem(p, { moduleId: null, text: `t${i}`, targetS: 0 }, now + i);
    expect(p.items).toHaveLength(MAX_PLAN_ITEMS);
  });

  it('updates, moves and removes, keeping order contiguous', () => {
    const a = item({ order: 0 });
    const b = item({ order: 1, moduleId: 'maths' });
    const c = item({ order: 2, moduleId: null, text: 'todo', targetS: 0 });
    let p = planOf([a, b, c]);
    p = movePlanItem(p, c.id, -1);
    expect(p.items.map((i) => i.id)).toEqual([a.id, c.id, b.id]);
    expect(movePlanItem(p, a.id, -1)).toBe(p);
    p = updatePlanItem(p, b.id, { targetS: 1800, doneManually: true });
    expect(p.items[2]).toMatchObject({ targetS: 1800, doneManually: true });
    expect(updatePlanItem(p, b.id, { targetS: 0 }).items[2].targetS).toBe(1800); // invalid edit ignored
    p = removePlanItem(p, c.id);
    expect(p.items.map((i) => [i.id, i.order])).toEqual([
      [a.id, 0],
      [b.id, 1],
    ]);
  });
});

describe('carry over', () => {
  it('copies unfinished items as fresh ones, skips ones already planned, and marks the offer handled', () => {
    const yesterday = planOf(
      [
        item({ moduleId: 'bio', targetS: 600 }),
        item({ moduleId: 'maths', targetS: 600 }),
        item({ moduleId: null, text: 'Read paper', targetS: 0 }),
        item({ moduleId: null, text: 'Done thing', targetS: 0, doneManually: true }),
      ],
      '2026-11-17',
    );
    const left = unfinishedItems(yesterday, { bio: 600, maths: 100 });
    expect(left.map((i) => i.moduleId ?? i.text)).toEqual(['maths', 'Read paper']);

    const today = addPlanItem(emptyPlan('2026-11-18'), { moduleId: null, text: 'read PAPER', targetS: 0 }, 1);
    const next = carryOver(today, left, at(2026, 11, 18, 8));
    expect(next.carryOverHandled).toBe(true);
    expect(next.items.map((i) => [i.moduleId, i.text, i.targetS, i.doneManually])).toEqual([
      [null, 'read PAPER', 0, false],
      ['maths', '', 600, false],
    ]);
    expect(new Set(next.items.map((i) => i.id)).size).toBe(2);
    expect(next.items.some((i) => left.some((l) => l.id === i.id))).toBe(false);
  });
});

describe('cleanPlan and db', () => {
  it('keeps known fields only, bounded, and drops junk', () => {
    const raw = {
      date: '2026-11-18',
      windowTitle: 'secret',
      carryOverHandled: true,
      items: [
        { id: 'b', moduleId: 'bio', text: 'x'.repeat(500), targetS: 10 ** 9, doneManually: true, order: 5, title: 'leak' },
        { id: 'a', moduleId: null, text: 'todo', targetS: 99, order: 1 },
        { id: 'a', moduleId: null, text: 'dupe', order: 2 },
        { id: 'c', moduleId: null, text: '' },
        'junk',
        null,
      ],
    };
    const p = cleanPlan(raw, '2026-11-18');
    expect(p).toEqual({
      date: '2026-11-18',
      carryOverHandled: true,
      items: [
        { id: 'a', moduleId: null, text: 'todo', targetS: 0, doneManually: false, order: 0 },
        { id: 'b', moduleId: 'bio', text: 'x'.repeat(MAX_PLAN_TEXT), targetS: 12 * 3600, doneManually: true, order: 1 },
      ],
    });
    expect(cleanPlan('nonsense', '2026-11-18')).toEqual(emptyPlan('2026-11-18'));
  });

  it('saves under fl:plan:<date>, loads it back, and removes an empty plan', async () => {
    const kv = createMemoryKv();
    const db = createDb(kv);
    expect(await db.loadPlan('2026-11-18')).toEqual(emptyPlan('2026-11-18'));
    const plan = addPlanItem(emptyPlan('2026-11-18'), { moduleId: 'bio', text: '', targetS: 3600 }, 1);
    await db.savePlan({ ...plan, items: plan.items.map((i) => ({ ...i, title: 'x' }) as PlanItem) });
    expect(kv.map.has(KEYS.plan('2026-11-18'))).toBe(true);
    expect(kv.map.get(KEYS.plan('2026-11-18'))).not.toContain('title');
    expect(await db.loadPlan('2026-11-18')).toEqual(plan);
    await db.savePlan(emptyPlan('2026-11-18'));
    expect(kv.map.has(KEYS.plan('2026-11-18'))).toBe(false);
  });
});
