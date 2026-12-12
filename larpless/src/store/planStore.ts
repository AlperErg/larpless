/**
 * Today page (#88): the day's plan, persisted through core/db, and the saved chunks its progress comes from.
 * Progress itself is computed in the UI (useTodaySeconds) so the live session's chunks count as they arrive.
 */
import { create } from 'zustand';
import type { Chunk, DayPlan } from '../contracts/domain';
import type { PlanState, PlanStore } from '../contracts/store';
import {
  CARRY_LOOKBACK_DAYS, activeGoalSubjects, addPlanItem, carryOver, dayRange, daysBefore, emptyPlan, movePlanItem,
  planDate, removePlanItem, subjectSecondsOnDay, unfinishedItems, updatePlanItem,
} from '../core/plan';
import { allSubjects, rollUpSubject } from '../core/subjectLibrary';
import { appDb, useAppStore } from './appStore';
import { setGoalSubjectsSource } from './goalSource';
import { useSessionStore } from './sessionStore';

const today = () => planDate(Date.now());

export const initialPlanState: PlanState = {
  loaded: false,
  date: today(),
  plan: emptyPlan(today()),
  dayChunks: [],
  previous: null,
};

/** Saved chunks of every session that overlaps the local day `date`. */
async function chunksForDay(date: string): Promise<Chunk[]> {
  const { start, end } = dayRange(date);
  const sessions = useAppStore.getState().sessions.filter((s) => s.startedAt < end && (s.endedAt ?? Infinity) >= start);
  const lists = await Promise.all(sessions.map((s) => appDb.getChunks(s.id).catch(() => [] as Chunk[])));
  return lists.flat();
}

/** Maps a subject that's off to the one its time counts as (Algorithms → Programming), like the classifier. */
export function planRollUp(): (id: string) => string {
  const { modules, settings } = useAppStore.getState();
  const all = allSubjects(modules);
  return (id) => rollUpSubject(id, all, settings.disabledSubjects);
}

async function findPrevious(date: string): Promise<PlanState['previous']> {
  for (let n = 1; n <= CARRY_LOOKBACK_DAYS; n++) {
    const d = daysBefore(date, n);
    const plan = await appDb.loadPlan(d);
    if (!plan.items.length) continue;
    const seconds = subjectSecondsOnDay(await chunksForDay(d), d, planRollUp());
    const items = unfinishedItems(plan, seconds);
    return items.length ? { date: d, items } : null;
  }
  return null;
}

export const usePlanStore = create<PlanStore>()((set, get) => {
  /** Apply and save a change to today's plan. The UI never waits on storage to update. */
  const change = async (fn: (p: DayPlan) => DayPlan) => {
    if (get().date !== today()) await get().load();
    const plan = fn(get().plan);
    if (plan === get().plan) return;
    set({ plan });
    await appDb.savePlan(plan);
  };

  return {
    ...initialPlanState,

    load: async () => {
      const date = today();
      try {
        const [plan, dayChunks] = await Promise.all([appDb.loadPlan(date), chunksForDay(date)]);
        const previous = plan.carryOverHandled ? null : await findPrevious(date);
        set({ loaded: true, date, plan, dayChunks, previous });
      } catch (e) {
        console.warn('[planStore] load failed:', e instanceof Error ? e.message : String(e));
        set({ loaded: true, date, plan: emptyPlan(date), dayChunks: [], previous: null });
      }
    },

    refreshChunks: async () => {
      const { date } = get();
      const dayChunks = await chunksForDay(date);
      if (get().date === date) set({ dayChunks });
    },

    addItem: (item) => change((p) => addPlanItem(p, item, Date.now())),
    updateItem: (id, patch) => change((p) => updatePlanItem(p, id, patch)),
    removeItem: (id) => change((p) => removePlanItem(p, id)),
    moveItem: (id, by) => change((p) => movePlanItem(p, id, by)),

    carryOver: async () => {
      const prev = get().previous;
      set({ previous: null });
      await change((p) => carryOver(p, prev?.items ?? [], Date.now()));
    },

    dismissCarryOver: async () => {
      set({ previous: null });
      await change((p) => ({ ...p, carryOverHandled: true }));
    },
  };
});

// A saved, relabelled or deleted session changes today's saved chunks.
useAppStore.subscribe((s, prev) => {
  if (s.sessions !== prev.sessions && usePlanStore.getState().loaded) {
    usePlanStore
      .getState()
      .refreshChunks()
      .catch(() => {});
  }
});

// The classifier favours subjects whose goal isn't met yet: today's saved time plus the live session's so far.
setGoalSubjectsSource(() => {
  const s = usePlanStore.getState();
  if (!s.loaded || s.date !== today()) return [];
  return activeGoalSubjects(s.plan, subjectSecondsOnDay([...s.dayChunks, ...useSessionStore.getState().chunks], s.date, planRollUp()));
});

// A session can start without the Today page ever being opened: load the plan so its goals count from the start.
useSessionStore.subscribe((s, prev) => {
  const started = s.status === 'running' && (prev.status === 'idle' || prev.status === 'ended');
  const plan = usePlanStore.getState();
  if (started && (!plan.loaded || plan.date !== today())) {
    plan.load().catch(() => {});
  }
});

// Past midnight, the next recorded chunk moves the plan to the new day.
useSessionStore.subscribe((s, prev) => {
  if (s.chunks !== prev.chunks && usePlanStore.getState().loaded && usePlanStore.getState().date !== today()) {
    usePlanStore
      .getState()
      .load()
      .catch(() => {});
  }
});
