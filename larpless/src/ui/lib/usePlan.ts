import { useEffect, useMemo } from 'react';
import { subjectSecondsOnDay } from '../../core/plan';
import { useAppStore } from '../../store/appStore';
import { planRollUp, usePlanStore } from '../../store/planStore';
import { useSessionStore } from '../../store/sessionStore';
import { formatDuration } from './format';
import type { PlanProgress } from '../../core/plan';

/** Load (or move to) today's plan when a page showing it mounts. */
export function usePlanLoad(): void {
  const load = usePlanStore((s) => s.load);
  useEffect(() => {
    load().catch(() => {});
  }, [load]);
}

/**
 * Seconds of subject time today, per subject: saved sessions plus the live one's chunks as they arrive.
 * Subjects that are off count as their general subject.
 */
export function useTodaySeconds(): Record<string, number> {
  const date = usePlanStore((s) => s.date);
  const dayChunks = usePlanStore((s) => s.dayChunks);
  const live = useSessionStore((s) => s.chunks);
  const modules = useAppStore((s) => s.modules);
  const disabled = useAppStore((s) => s.settings.disabledSubjects);
  return useMemo(
    () => subjectSecondsOnDay([...dayChunks, ...live], date, planRollUp()),
    [dayChunks, live, date, modules, disabled], // eslint-disable-line react-hooks/exhaustive-deps
  );
}

/** "2 of 3 done · 1h 20m of 2h 15m" (the time part only when the plan has subject items). */
export function planProgressLine(p: PlanProgress): string {
  const count = `${p.done} of ${p.total} done`;
  return p.targetS > 0 ? `${count} · ${formatDuration(p.doneS)} of ${formatDuration(p.targetS)}` : count;
}
