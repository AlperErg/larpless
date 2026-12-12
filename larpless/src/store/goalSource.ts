/**
 * Today's open goal subjects (core/plan.ts activeGoalSubjects), for the classifier. planStore registers the real
 * source when it loads; sessionStore only reads it, so the two stores don't import each other. None until then.
 */
let source: () => readonly string[] = () => [];

export function setGoalSubjectsSource(fn: () => readonly string[]): void {
  source = fn;
}

/** Never throws: a broken plan must not stop a check. */
export function todaysGoalSubjects(): readonly string[] {
  try {
    return source();
  } catch {
    return [];
  }
}
