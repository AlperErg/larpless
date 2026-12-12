import type { DayPlan, PlanItem, ScreenVerdict, StudyModule } from '../../src/contracts/domain';
import type { ActiveWindow, ScreenModelScores } from '../../src/contracts/native';
import { createClassifier } from '../../src/core/classifier';
import { GOAL_PRIOR, GOAL_SWITCH_BELOW, goalCandidateIds, preferGoalSubject } from '../../src/core/goals';
import { activeGoalSubjects } from '../../src/core/plan';
import { FUSION, fuseScores } from '../../src/core/screenModel';
import type { ScreenModelStep } from '../../src/core/screenModel';
import { allSubjects, candidateSubjects, librarySubjectId, rollUpSubject } from '../../src/core/subjectLibrary';

const id = librarySubjectId;
const mod = (name: string, keywords: string[] = []): StudyModule => ({ id: id(name), name, color: 'blue', keywords });
const CALCULUS = mod('Calculus', ['derivative', 'integral']);
const LINALG = mod('Linear Algebra', ['matrix', 'eigenvalue']);
const PHYSICS = mod('Physics', ['force', 'velocity']);
const HISTORY = mod('History', ['revolution']);
const THESIS: StudyModule = { id: 'mod_thesis', name: 'Thesis', color: 'purple', keywords: ['chapter draft'] };
const MODULES = [CALCULUS, LINALG, PHYSICS, HISTORY, THESIS];

let n = 0;
const item = (p: Partial<PlanItem>): PlanItem => ({ id: `pln_${n++}`, moduleId: CALCULUS.id, text: '', targetS: 3600, doneManually: false, order: 0, ...p });
const planOf = (items: PlanItem[]): DayPlan => ({ date: '2026-12-12', items, carryOverHandled: false });

describe('activeGoalSubjects', () => {
  it('lists subjects whose target is not met yet, in plan order, each once', () => {
    const plan = planOf([
      item({ moduleId: PHYSICS.id, targetS: 1800 }),
      item({ moduleId: CALCULUS.id, targetS: 3600 }),
      item({ moduleId: PHYSICS.id, targetS: 600 }),
      item({ moduleId: null, text: 'Email tutor' }),
    ]);
    expect(activeGoalSubjects(plan, {})).toEqual([PHYSICS.id, CALCULUS.id]);
  });

  it('drops a subject once its target is reached or it is ticked by hand', () => {
    const plan = planOf([
      item({ moduleId: CALCULUS.id, targetS: 3600 }),
      item({ moduleId: HISTORY.id, targetS: 1800, doneManually: true }),
      item({ moduleId: PHYSICS.id, targetS: 1800 }),
    ]);
    expect(activeGoalSubjects(plan, { [CALCULUS.id]: 3600, [PHYSICS.id]: 900 })).toEqual([PHYSICS.id]);
  });

  it('keeps a subject while a later block of it is still open', () => {
    const plan = planOf([item({ moduleId: CALCULUS.id, targetS: 1800 }), item({ moduleId: CALCULUS.id, targetS: 1800 })]);
    expect(activeGoalSubjects(plan, { [CALCULUS.id]: 2000 })).toEqual([CALCULUS.id]);
    expect(activeGoalSubjects(plan, { [CALCULUS.id]: 3600 })).toEqual([]);
  });

  it('is empty without a plan', () => {
    expect(activeGoalSubjects(planOf([]), {})).toEqual([]);
  });
});

describe('goalCandidateIds', () => {
  const all = allSubjects([]);
  const off = [id('Calculus'), id('Probability'), id('Law')];
  const candidates = candidateSubjects(all, off);
  const rollUp = (x: string) => rollUpSubject(x, all, off);

  it('adds the hidden subjects that count towards a goal (Calculus while it is off, under Maths)', () => {
    const ids = goalCandidateIds([id('Maths')], candidates, rollUp);
    expect(ids).toEqual(expect.arrayContaining([id('Maths'), id('Calculus'), id('Probability')]));
    expect(ids).not.toContain(id('Physics'));
    expect(ids).not.toContain(id('Programming'));
  });

  it('leaves out a goal subject that is no longer a candidate, and is empty without goals', () => {
    expect(goalCandidateIds([id('Law')], candidates, rollUp)).toEqual([]);
    expect(goalCandidateIds([], candidates, rollUp)).toEqual([]);
  });
});

/** Shaped like FLScreenModel's answer; only the fields fuseScores reads matter. */
function scores(over: Partial<ScreenModelScores>): ScreenModelScores {
  return {
    appName: 'Edge',
    bundleId: 'msedge.exe',
    windowTitle: 'x',
    isSelf: false,
    width: 1024,
    height: 640,
    capturedAt: 1,
    image: {},
    text: null,
    keywords: null,
    ocrChars: 0,
    timings: { captureMs: 0, ocrMs: 0, imageMs: 0, textMs: 0 },
    ...over,
  };
}

describe("fuseScores with goals ('classifier' mode)", () => {
  const LIB = [CALCULUS, LINALG, PHYSICS];
  // Physics leads Calculus by a little: well within GOAL_PRIOR.
  const close = scores({ image: { [CALCULUS.id]: -2.2, [LINALG.id]: -6, [PHYSICS.id]: -2, 'study:0': -3, 'distract:0': -12 } });
  // Physics leads by a lot.
  const clear = scores({ image: { [CALCULUS.id]: -6, [LINALG.id]: -6, [PHYSICS.id]: -1, 'study:0': -3, 'distract:0': -12 } });

  it('a goal subject wins a close call', () => {
    expect(fuseScores(close, LIB)!.moduleId).toBe(PHYSICS.id);
    expect(fuseScores(close, LIB, FUSION, [CALCULUS.id])).toMatchObject({ studying: true, moduleId: CALCULUS.id });
  });

  it('but not a clear one', () => {
    expect(fuseScores(clear, LIB, FUSION, [CALCULUS.id])!.moduleId).toBe(PHYSICS.id);
  });

  it(`needs at least 1/${GOAL_PRIOR} of the leader's probability`, () => {
    // Image alone: P(subject) = softmax(logits); a log-gap of ln(GOAL_PRIOR) is the tipping point.
    const gap = Math.log(GOAL_PRIOR);
    const at = (d: number) =>
      fuseScores(scores({ image: { [CALCULUS.id]: -2 - d, [PHYSICS.id]: -2, 'study:0': -3, 'distract:0': -12 } }), [CALCULUS, PHYSICS], FUSION, [CALCULUS.id])!.moduleId;
    expect(at(gap - 0.01)).toBe(CALCULUS.id);
    expect(at(gap + 0.01)).toBe(PHYSICS.id);
  });

  it('a goal on the subject that already leads changes nothing but its confidence', () => {
    const plain = fuseScores(clear, LIB)!;
    const boosted = fuseScores(clear, LIB, FUSION, [PHYSICS.id])!;
    expect(boosted.moduleId).toBe(plain.moduleId);
    expect(boosted.confidence).toBeGreaterThanOrEqual(plain.confidence);
  });

  it('never changes a distraction, however many goals there are', () => {
    const feed = scores({ image: { [CALCULUS.id]: -11, [PHYSICS.id]: -12, 'study:0': -11, 'distract:0': -2 }, text: { [CALCULUS.id]: 0.1, 'distract:0': 0.5 }, ocrChars: 400 });
    const plain = fuseScores(feed, LIB)!;
    expect(plain.studying).toBe(false);
    expect(fuseScores(feed, LIB, FUSION, LIB.map((m) => m.id))).toEqual(plain);
  });

  it('property: goals never move the study/not-study decision, nor any "not study" verdict', () => {
    // Deterministic pseudo-random scores, so a failure reproduces.
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const ids = MODULES.map((m) => m.id);
    let studyCalls = 0;
    let distractionCalls = 0;
    for (let i = 0; i < 2000; i++) {
      const image: Record<string, number> = { 'study:0': -14 + rnd() * 12, 'distract:0': -14 + rnd() * 12, 'distract:1': -14 + rnd() * 12 };
      for (const m of MODULES) if (m.id.startsWith('lib_')) image[m.id] = -14 + rnd() * 12;
      const hasText = rnd() < 0.6;
      const text: Record<string, number> | null = hasText ? { 'distract:0': rnd() * 0.8 } : null;
      if (text) for (const m of MODULES) text[m.id] = rnd() * 0.8;
      const keywords = rnd() < 0.4 ? Object.fromEntries(MODULES.map((m) => [m.id, Math.floor(rnd() * 3)])) : null;
      const s = scores({ image, text, keywords, ocrChars: hasText ? 400 : 0 });
      const goals = ids.filter(() => rnd() < 0.5);
      const plain = fuseScores(s, MODULES);
      const boosted = fuseScores(s, MODULES, FUSION, goals);
      if (!plain) {
        expect(boosted).toBeNull();
        continue;
      }
      expect(boosted!.studying).toBe(plain.studying);
      if (plain.studying) studyCalls++;
      else {
        distractionCalls++;
        expect(boosted).toEqual(plain);
      }
    }
    // The generator really does exercise both sides.
    expect(studyCalls).toBeGreaterThan(200);
    expect(distractionCalls).toBeGreaterThan(200);
  });
});

describe('goals and turned-off subjects', () => {
  it('property: goals never change whether a turned-off subject makes a screen a distraction', () => {
    let seed = 11;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    let offCalls = 0;
    for (let i = 0; i < 2000; i++) {
      const image: Record<string, number> = { 'study:0': -8 + rnd() * 6, 'distract:0': -14 + rnd() * 6 };
      for (const m of MODULES) if (m.id.startsWith('lib_')) image[m.id] = -14 + rnd() * 12;
      const text: Record<string, number> = { 'distract:0': rnd() * 0.3 };
      for (const m of MODULES) text[m.id] = rnd() * 0.8;
      const s = scores({ image, text, keywords: null, ocrChars: 400 });
      const off = MODULES.filter(() => rnd() < 0.4);
      const on = MODULES.filter((m) => !off.includes(m));
      if (!on.length) continue;
      const goals = on.map((m) => m.id).filter(() => rnd() < 0.6);
      const plain = fuseScores(s, on, FUSION, [], off);
      const boosted = fuseScores(s, on, FUSION, goals, off);
      if (!plain) {
        expect(boosted).toBeNull();
        continue;
      }
      expect(boosted!.studying).toBe(plain.studying);
      if (!plain.studying) {
        expect(boosted).toEqual(plain);
        if (plain.activity) offCalls++;
      }
    }
    expect(offCalls).toBeGreaterThan(200);
  });
});

describe("preferGoalSubject ('vlm' mode)", () => {
  const study = (moduleId: string, confidence: number): ScreenVerdict => ({ studying: true, moduleId, activity: '', confidence, source: 'vlm' });
  const unsure = GOAL_SWITCH_BELOW - 0.2;

  it('moves an unsure pick to a goal in the same subject area', () => {
    expect(preferGoalSubject(study(LINALG.id, unsure), MODULES, [CALCULUS.id], 'Safari', 'Notes')).toMatchObject({ moduleId: CALCULUS.id, confidence: unsure });
  });

  it('moves an unsure pick to a goal the window title names, own courses included', () => {
    expect(preferGoalSubject(study(HISTORY.id, unsure), MODULES, [THESIS.id], 'Word', 'Thesis - chapter 3.docx')!.moduleId).toBe(THESIS.id);
    expect(preferGoalSubject(study(HISTORY.id, unsure), MODULES, [CALCULUS.id], 'Safari', 'Derivative rules - Khan Academy')!.moduleId).toBe(CALCULUS.id);
  });

  it('needs a whole word or its plural: "integral(s)" names Calculus, "integrality" does not', () => {
    const withTitle = (t: string) => preferGoalSubject(study(HISTORY.id, unsure), MODULES, [CALCULUS.id], null, t)!.moduleId;
    expect(withTitle('integral tricks')).toBe(CALCULUS.id);
    expect(withTitle('Integrals: worked examples')).toBe(CALCULUS.id);
    expect(withTitle('integrality of the empire')).toBe(HISTORY.id);
    expect(withTitle('integralsx')).toBe(HISTORY.id);
  });

  it('a title naming a goal beats a goal in the same area; otherwise plan order decides', () => {
    expect(preferGoalSubject(study(LINALG.id, unsure), MODULES, [CALCULUS.id, THESIS.id], null, 'Thesis outline')!.moduleId).toBe(THESIS.id);
    const mathsGoals = [mod('Statistics').id, CALCULUS.id];
    expect(preferGoalSubject(study(LINALG.id, unsure), [...MODULES, mod('Statistics')], mathsGoals, null, 'Notes')!.moduleId).toBe(mod('Statistics').id);
  });

  it('leaves alone: a sure pick, an unrelated goal, a pick that is already a goal, no goals', () => {
    expect(preferGoalSubject(study(LINALG.id, GOAL_SWITCH_BELOW), MODULES, [CALCULUS.id], null, 'Notes')!.moduleId).toBe(LINALG.id);
    expect(preferGoalSubject(study(PHYSICS.id, unsure), MODULES, [HISTORY.id], null, 'Notes')!.moduleId).toBe(PHYSICS.id);
    expect(preferGoalSubject(study(CALCULUS.id, unsure), MODULES, [LINALG.id, CALCULUS.id], null, 'matrix')!.moduleId).toBe(CALCULUS.id);
    expect(preferGoalSubject(study(LINALG.id, unsure), MODULES, [], null, 'Notes')!.moduleId).toBe(LINALG.id);
  });

  it('never touches "not study", a rule verdict or a missing verdict', () => {
    const feed: ScreenVerdict = { studying: false, moduleId: null, activity: 'Social media', confidence: 0.3, source: 'vlm' };
    expect(preferGoalSubject(feed, MODULES, [CALCULUS.id], 'Safari', 'Calculus memes - Instagram')).toBe(feed);
    const rule: ScreenVerdict = { ...study(LINALG.id, 0.1), source: 'rule' };
    expect(preferGoalSubject(rule, MODULES, [CALCULUS.id], null, 'Notes')).toBe(rule);
    expect(preferGoalSubject(null, MODULES, [CALCULUS.id], null, 'Notes')).toBeNull();
  });
});

describe('the classifier reads the goals on every check', () => {
  const win: ActiveWindow = { appName: 'Safari', bundleId: 'com.apple.Safari', windowTitle: 'Lecture 4', isSelf: false };

  function setup(vlm: ScreenVerdict, goals: () => readonly string[], only = false) {
    const step: ScreenModelStep = {
      ready: jest.fn(async () => true),
      classify: jest.fn(async () => ({ verdict: { ...vlm, source: 'embed' as const }, window: win, ocrChars: 400, tookMs: 1 })),
      unload: jest.fn(async () => {}),
    };
    const c = createClassifier({
      native: { screen: { getActiveWindow: async () => win, capture: async () => ({ ...win, jpegBase64: 'IMG', width: 1, height: 1, capturedAt: 0 }) } },
      ollama: { classify: jest.fn(async () => vlm), warmUp: jest.fn(async () => {}), unload: jest.fn(async () => {}) },
      now: () => 0,
      config: { USE_MOCK_CLASSIFIER: false, CACHE_TTL_MS: 120_000, CAPTURE: { maxWidth: 1024, jpegQuality: 0.6 } },
      screenModel: step,
      screenModelOnly: () => only,
      goalSubjects: goals,
    });
    return { c, step };
  }

  it("'vlm' mode: an unsure pick moves to a related goal", async () => {
    const { c } = setup({ studying: true, moduleId: LINALG.id, activity: '', confidence: 0.5, source: 'vlm' }, () => [CALCULUS.id]);
    expect((await c.classifyCurrent(MODULES)).verdict).toMatchObject({ studying: true, moduleId: CALCULUS.id });
  });

  it("'vlm' mode: a sure distraction stays one, and an unsure one is still judged without the goals", async () => {
    const sure: ScreenVerdict = { studying: false, moduleId: null, activity: 'Social media', confidence: 0.95, source: 'vlm' };
    expect((await setup(sure, () => [CALCULUS.id]).c.classifyCurrent(MODULES)).verdict).toMatchObject({ studying: false, activity: 'Social media' });
    // An unsure "not study" was already guessed as study before goals existed; goals don't change that call.
    const meh: ScreenVerdict = { ...sure, confidence: 0.5 };
    const without = (await setup(meh, () => []).c.classifyCurrent(MODULES)).verdict!;
    const withGoals = (await setup(meh, () => [CALCULUS.id]).c.classifyCurrent(MODULES)).verdict!;
    expect(withGoals.studying).toBe(without.studying);
  });

  it("'classifier' mode: the goals go to the screen model with every check", async () => {
    let goals: string[] = [CALCULUS.id];
    const { c, step } = setup({ studying: true, moduleId: CALCULUS.id, activity: '', confidence: 0.5, source: 'vlm' }, () => goals, true);
    await c.classifyCurrent(MODULES);
    expect(step.classify).toHaveBeenLastCalledWith(MODULES, expect.objectContaining({ goals: [CALCULUS.id] }));
    goals = [];
    c.reset();
    await c.classifyCurrent(MODULES);
    expect(step.classify).toHaveBeenLastCalledWith(MODULES, expect.objectContaining({ goals: [] }));
  });
});
