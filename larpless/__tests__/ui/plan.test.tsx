import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, create } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import App from '../../src/App';
import type { Chunk } from '../../src/contracts/domain';
import { addPlanItem, daysBefore, emptyPlan, planDate } from '../../src/core/plan';
import { librarySubjectId } from '../../src/core/subjectLibrary';
import { fixtureModules } from '../../src/fixtures/data';
import { appDb, initialAppState, useAppStore } from '../../src/store/appStore';
import { useNavStore } from '../../src/store/navStore';
import { initialPlanState, usePlanStore } from '../../src/store/planStore';
import { initialSessionState, useSessionStore } from '../../src/store/sessionStore';

function textOf(r: ReactTestRenderer): string {
  const out: string[] = [];
  const walk = (n: unknown): void => {
    if (n == null) return;
    if (typeof n === 'string') out.push(n);
    else if (Array.isArray(n)) n.forEach(walk);
    else if (typeof n === 'object' && 'children' in (n as object)) walk((n as { children: unknown }).children);
  };
  walk(r.toJSON());
  return out.join('');
}

function byTestID(r: ReactTestRenderer, id: string, prop = 'onPress'): ReactTestInstance {
  const hits = r.root.findAll((n) => n.props.testID === id && typeof n.props[prop] === 'function');
  if (!hits.length) throw new Error(`no ${id} with ${prop}`);
  return hits[0];
}

const press = (r: ReactTestRenderer, id: string) =>
  act(async () => {
    byTestID(r, id).props.onPress();
  });

const has = (r: ReactTestRenderer, id: string) => r.root.findAll((n) => n.props.testID === id).length > 0;

const BIO = librarySubjectId('Biology');

function liveChunk(i: number, kind: Chunk['kind'], moduleId: string | null, durationS = 600): Chunk {
  return {
    id: `live_${i}`,
    sessionId: 'ses_live',
    index: i,
    startedAt: Date.now() - (10 - i) * 1000,
    durationS,
    kind,
    moduleId,
    reason: kind === 'distracted' ? 'screen' : null,
    activity: '',
    confidence: 1,
    source: 'vlm',
    appName: null,
  };
}

async function mountAt(route: 'plan' | 'home'): Promise<ReactTestRenderer> {
  let r: ReactTestRenderer;
  await act(async () => {
    r = create(<App />);
  });
  await act(async () => useNavStore.getState().go(route));
  return r!;
}

const sessionBackup = { ...useSessionStore.getState() };

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

beforeEach(async () => {
  await AsyncStorage.clear();
  act(() => usePlanStore.setState({ ...initialPlanState, date: planDate(Date.now()), plan: emptyPlan(planDate(Date.now())) }));
});

afterEach(() => {
  act(() => {
    useSessionStore.setState({ ...sessionBackup, ...initialSessionState });
    useAppStore.setState({ ...initialAppState });
    useNavStore.setState({ route: 'home', params: {}, paletteOpen: false });
  });
});

describe('Today page', () => {
  it('sits in the sidebar between Modules and History', async () => {
    const r = await mountAt('home');
    const nav = r.root
      .findAll((n) => typeof n.props.testID === 'string' && n.props.testID.startsWith('nav-') && typeof n.props.onPress === 'function')
      .map((n) => n.props.testID as string);
    const ids = nav.filter((id, i) => nav.indexOf(id) === i);
    expect(ids.indexOf('nav-plan')).toBe(ids.indexOf('nav-modules') + 1);
    expect(ids.indexOf('nav-history')).toBe(ids.indexOf('nav-plan') + 1);
    await press(r, 'nav-plan');
    expect(useNavStore.getState().route).toBe('plan');
    expect(has(r, 'page-plan')).toBe(true);
    act(() => r.unmount());
  });

  it('adds a subject and a to-do, fills from live focus time, saves, and ticks', async () => {
    const r = await mountAt('plan');
    expect(has(r, 'plan-empty')).toBe(true);

    await press(r, `plan-subject-${BIO}`);
    await act(async () => byTestID(r, 'plan-target', 'onChange').props.onChange(30));
    await press(r, 'plan-add');

    await act(async () => byTestID(r, 'plan-kind', 'onChange').props.onChange('todo'));
    await act(async () => byTestID(r, 'plan-text', 'onChangeText').props.onChangeText('Finish problem set 3'));
    await press(r, 'plan-add');

    const { items } = usePlanStore.getState().plan;
    expect(items.map((i) => [i.moduleId, i.text, i.targetS])).toEqual([
      [BIO, '', 1800],
      [null, 'Finish problem set 3', 0],
    ]);
    expect(textOf(r)).toContain('0 of 2 done · 0s of 30m');
    // Persisted under today's key.
    expect((await appDb.loadPlan(planDate(Date.now()))).items).toHaveLength(2);

    // Live chunks: 20 min of Biology; distracted time doesn't count.
    await act(async () =>
      useSessionStore.setState({ chunks: [liveChunk(0, 'subject', BIO), liveChunk(1, 'distracted', null), liveChunk(2, 'subject', BIO)] }),
    );
    expect(textOf(r)).toContain('0 of 2 done · 20m of 30m');
    await act(async () => useSessionStore.setState({ chunks: [0, 1, 2].map((i) => liveChunk(i, 'subject', BIO)) }));
    expect(textOf(r)).toContain('1 of 2 done · 30m of 30m');

    await press(r, `plan-check-${items[1].id}`);
    expect(textOf(r)).toContain('2 of 2 done');
    expect(usePlanStore.getState().plan.items[1].doneManually).toBe(true);
    act(() => r.unmount());
  });

  it('edits, reorders and deletes', async () => {
    const date = planDate(Date.now());
    let plan = addPlanItem(emptyPlan(date), { moduleId: BIO, text: 'ch 4', targetS: 3600 }, 1);
    plan = addPlanItem(plan, { moduleId: null, text: 'Email tutor', targetS: 0 }, 2);
    await appDb.savePlan(plan);
    const r = await mountAt('plan');
    const [a, b] = plan.items;

    await press(r, `plan-down-${a.id}`);
    expect(usePlanStore.getState().plan.items.map((i) => i.id)).toEqual([b.id, a.id]);

    await press(r, `plan-edit-${a.id}`);
    await act(async () => byTestID(r, 'plan-target', 'onChange').props.onChange(90));
    await press(r, 'plan-add');
    expect(usePlanStore.getState().plan.items[1]).toMatchObject({ id: a.id, targetS: 5400, text: 'ch 4' });

    await press(r, `plan-delete-${b.id}`);
    expect(usePlanStore.getState().plan.items.map((i) => i.id)).toEqual([a.id]);
    act(() => r.unmount());
  });

  it('offers to carry over yesterday’s unfinished items once', async () => {
    const today = planDate(Date.now());
    let old = addPlanItem(emptyPlan(daysBefore(today, 1)), { moduleId: BIO, text: '', targetS: 1800 }, 1);
    old = addPlanItem(old, { moduleId: null, text: 'Done already', targetS: 0 }, 2);
    old = { ...old, items: old.items.map((i) => (i.moduleId ? i : { ...i, doneManually: true })) };
    await appDb.savePlan(old);

    const r = await mountAt('plan');
    expect(textOf(r)).toContain('1 unfinished item from Yesterday');
    await press(r, 'plan-carry-yes');
    expect(has(r, 'plan-carry')).toBe(false);
    expect(usePlanStore.getState().plan.items.map((i) => [i.moduleId, i.targetS])).toEqual([[BIO, 1800]]);

    // Handled: reloading doesn't offer it again.
    await act(async () => usePlanStore.getState().load());
    expect(usePlanStore.getState().previous).toBeNull();
    act(() => r.unmount());
  });

  it('Home shows today’s progress, or a way to plan', async () => {
    act(() => useAppStore.setState({ modules: fixtureModules }));
    const r = await mountAt('home');
    expect(has(r, 'home-plan-today')).toBe(true);
    await press(r, 'home-plan-today');
    expect(useNavStore.getState().route).toBe('plan');

    await act(async () => usePlanStore.getState().addItem({ moduleId: BIO, text: '', targetS: 3600 }));
    await act(async () => useNavStore.getState().go('home'));
    expect(textOf(r)).toContain('0 of 1 done · 0s of 1h');
    act(() => r.unmount());
  });
});
