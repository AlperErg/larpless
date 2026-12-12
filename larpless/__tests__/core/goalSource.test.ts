import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Chunk, DayPlan } from '../../src/contracts/domain';
import { planDate } from '../../src/core/plan';
import { librarySubjectId } from '../../src/core/subjectLibrary';
import { useAppStore } from '../../src/store/appStore';
import { todaysGoalSubjects } from '../../src/store/goalSource';
import { initialPlanState, usePlanStore } from '../../src/store/planStore';
import { initialSessionState, useSessionStore } from '../../src/store/sessionStore';

const CALCULUS = librarySubjectId('Calculus');
const HISTORY = librarySubjectId('History');
const today = () => planDate(Date.now());

function chunk(id: string, moduleId: string, durationS: number): Chunk {
  return {
    id,
    sessionId: 'ses_1',
    index: 0,
    startedAt: Date.now() - 60_000,
    durationS,
    kind: 'subject',
    moduleId,
    reason: null,
    activity: '',
    confidence: 1,
    source: 'vlm',
    appName: null,
  };
}

const plan = (): DayPlan => ({
  date: today(),
  carryOverHandled: true,
  items: [
    { id: 'p1', moduleId: CALCULUS, text: '', targetS: 3600, doneManually: false, order: 0 },
    { id: 'p2', moduleId: HISTORY, text: '', targetS: 1800, doneManually: false, order: 1 },
  ],
});

const planBackup = { ...usePlanStore.getState() };
const sessionBackup = { ...useSessionStore.getState() };

beforeEach(async () => {
  await AsyncStorage.clear();
  usePlanStore.setState({ ...planBackup, ...initialPlanState, date: today() });
  useSessionStore.setState({ ...sessionBackup, ...initialSessionState });
  useAppStore.setState({ modules: [], settings: { ...useAppStore.getState().settings, disabledSubjects: [] } });
});

describe("today's goals, as the classifier sees them", () => {
  it('are the plan subjects whose target is not met, counting saved and live time', () => {
    usePlanStore.setState({ loaded: true, plan: plan(), dayChunks: [chunk('a', HISTORY, 1200)] });
    expect(todaysGoalSubjects()).toEqual([CALCULUS, HISTORY]);
    // The live session's time counts as it arrives.
    useSessionStore.setState({ chunks: [chunk('b', HISTORY, 600)] });
    expect(todaysGoalSubjects()).toEqual([CALCULUS]);
  });

  it('are none until the plan has loaded, or once the plan is for another day', () => {
    usePlanStore.setState({ loaded: false, plan: plan() });
    expect(todaysGoalSubjects()).toEqual([]);
    usePlanStore.setState({ loaded: true, plan: plan(), date: '2020-01-01' });
    expect(todaysGoalSubjects()).toEqual([]);
  });

  it('count a subject that is off as its general subject, like the Today page', () => {
    const maths = librarySubjectId('Maths');
    useAppStore.setState({ settings: { ...useAppStore.getState().settings, disabledSubjects: [CALCULUS] } });
    usePlanStore.setState({
      loaded: true,
      plan: { ...plan(), items: [{ id: 'p1', moduleId: maths, text: '', targetS: 1800, doneManually: false, order: 0 }] },
      dayChunks: [chunk('a', CALCULUS, 1800)],
    });
    expect(todaysGoalSubjects()).toEqual([]);
  });

  it('starting a session loads the plan, so goals count without opening the Today page', () => {
    const load = jest.fn(async () => {});
    usePlanStore.setState({ loaded: false, load });
    useSessionStore.setState({ status: 'running' });
    expect(load).toHaveBeenCalledTimes(1);
    // Resuming from a pause isn't a new start.
    useSessionStore.setState({ status: 'paused' });
    useSessionStore.setState({ status: 'running' });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a plan already loaded for today is not loaded again at session start', () => {
    const load = jest.fn(async () => {});
    usePlanStore.setState({ loaded: true, plan: plan(), load });
    useSessionStore.setState({ status: 'running' });
    expect(load).not.toHaveBeenCalled();
  });
});
