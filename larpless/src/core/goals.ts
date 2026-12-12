/**
 * Today's goals (#88 plan items with a target that isn't met yet) make their subjects more likely to be chosen.
 * They only ever change which subject a study verdict names, never whether the screen is study: a distraction is
 * judged exactly as it is without a plan.
 *
 * - 'classifier' mode: fuseScores weights a goal subject's probability by GOAL_PRIOR after the study gate, so a
 *   goal wins a close call between subjects (it needs at least 1 / GOAL_PRIOR of the leader's probability).
 * - 'vlm' mode: the prompt is left alone (one call decides study and subject together, so a hint there could
 *   tip screens into "study"). preferGoalSubject() moves an unsure study verdict to a goal subject that is
 *   related: the window title names it, or it's in the same subject area as the model's pick.
 *
 * Pure: no React Native, no stores.
 */
import type { ScreenVerdict, StudyModule } from '../contracts/domain';
import { subjectGroupOf } from './subjectLibrary';

/** How much a goal subject's probability is weighted in the on-device model's subject choice. Not benched yet. */
export const GOAL_PRIOR = 1.5;

/** The VLM's confidence (in the subject it chose) below which a related goal subject takes over. */
export const GOAL_SWITCH_BELOW = 0.7;

/** Shortest keyword that counts as the title naming a goal (shorter ones are too often parts of other words). */
const MIN_TITLE_KEYWORD = 4;

/**
 * The candidates whose verdict would count towards a goal: the goal subjects themselves and hidden subjects that
 * roll up to one (Calculus while it's off, under a Maths goal). Candidate order.
 */
export function goalCandidateIds(
  goals: readonly string[],
  candidates: readonly Pick<StudyModule, 'id'>[],
  rollUp: (id: string) => string,
): string[] {
  if (!goals.length) return [];
  const wanted = new Set(goals);
  return candidates.filter((m) => wanted.has(m.id) || wanted.has(rollUp(m.id))).map((m) => m.id);
}

const isWordChar = (c: string | undefined) => !!c && /[a-z0-9]/i.test(c);

/** `needle` appears in `hay` as a whole word, or its plural with "s" (both already lower case). */
function hasWord(hay: string, needle: string): boolean {
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
    const end = i + needle.length;
    const after = hay[end] === 's' ? end + 1 : end;
    if (!isWordChar(hay[i - 1]) && (!isWordChar(hay[end]) || !isWordChar(hay[after]))) return true;
  }
  return false;
}

function namedIn(hay: string, m: Pick<StudyModule, 'name' | 'keywords'>): boolean {
  return [m.name, ...m.keywords].some((k) => {
    const kw = k.trim().toLowerCase();
    return kw.length >= MIN_TITLE_KEYWORD && hasWord(hay, kw);
  });
}

/**
 * The VLM path's goal preference. A study verdict the model is unsure about (confidence < GOAL_SWITCH_BELOW) that
 * names a subject without an open goal moves to the first goal subject (plan order) the window title names, else
 * to the first one in the same subject area. Everything else, "not study" above all, comes back unchanged.
 */
export function preferGoalSubject(
  verdict: ScreenVerdict | null,
  modules: readonly StudyModule[],
  goalIds: readonly string[],
  appName: string | null,
  windowTitle: string | null,
): ScreenVerdict | null {
  if (!verdict || !verdict.studying || verdict.moduleId === null || verdict.source === 'rule') return verdict;
  if (!goalIds.length || goalIds.includes(verdict.moduleId) || verdict.confidence >= GOAL_SWITCH_BELOW) return verdict;
  const goals = goalIds
    .map((id) => modules.find((m) => m.id === id))
    .filter((m): m is StudyModule => m !== undefined);
  if (!goals.length) return verdict;
  const hay = `${appName ?? ''} ${windowTitle ?? ''}`.toLowerCase();
  const area = subjectGroupOf(verdict.moduleId);
  const pick = goals.find((g) => namedIn(hay, g)) ?? (area ? goals.find((g) => subjectGroupOf(g.id) === area) : undefined);
  return pick ? { ...verdict, moduleId: pick.id } : verdict;
}
