import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import type { Chunk } from '../../src/contracts/domain';
import { fixtureChunks, fixtureModules, fixtureStates } from '../../src/fixtures/data';
import { useAppStore } from '../../src/store/appStore';
import { useNavStore } from '../../src/store/navStore';
import { useSessionStore } from '../../src/store/sessionStore';
import { groupChunkRuns, TIMELINE_PAGE } from '../../src/ui/lib/timeline';
import { SummaryPage } from '../../src/ui/pages/SummaryPage';

const backup = { app: { ...useAppStore.getState() }, session: { ...useSessionStore.getState() }, nav: { ...useNavStore.getState() } };

afterEach(() => {
  act(() => {
    useAppStore.setState(backup.app, true);
    useSessionStore.setState(backup.session, true);
    useNavStore.setState(backup.nav, true);
  });
});

describe('groupChunkRuns', () => {
  it('merges consecutive checks with the same label, activity and app', () => {
    const runs = groupChunkRuns(fixtureChunks, fixtureModules);
    expect(runs.map((r) => r.chunks.length)).toEqual([12, 4, 4, 1, 13, 2, 12]);
    expect(runs[1]).toMatchObject({ id: 'chk_fixture_12', startedAt: fixtureChunks[12].startedAt, totalS: 4 * fixtureChunks[12].durationS });
    expect(runs.flatMap((r) => r.chunks)).toEqual(fixtureChunks);
  });

  it('splits a run where the label, activity or app changes', () => {
    const [a] = fixtureChunks;
    const chunks: Chunk[] = [
      a,
      { ...a, id: 'b', source: 'cache', confidence: 0.5 },
      { ...a, id: 'c', appName: 'Safari' },
      { ...a, id: 'd', appName: 'Safari', activity: 'Something else' },
      { ...a, id: 'e', appName: 'Safari', activity: 'Something else', kind: 'distracted', moduleId: null, reason: 'screen' },
    ];
    expect(groupChunkRuns(chunks, fixtureModules).map((r) => r.chunks.map((c) => c.id))).toEqual([[a.id, 'b'], ['c'], ['d'], ['e']]);
  });
});

describe('Summary timeline', () => {
  it('mounts a long session a page of rows at a time', async () => {
    // Two hours of 10 s checks that alternate, so no two neighbours merge.
    const base = fixtureChunks[0];
    const chunks: Chunk[] = Array.from({ length: 720 }, (_, i) => ({
      ...base,
      id: `long_${i}`,
      index: i,
      startedAt: base.startedAt + i * 10_000,
      durationS: 10,
      activity: i % 2 ? 'Reading slides' : 'Writing notes',
    }));
    act(() => {
      useAppStore.setState({ loaded: true, modules: fixtureModules, sessions: [] });
      useSessionStore.setState({ ...fixtureStates.summary, chunks });
      useNavStore.setState({ route: 'summary', params: {} });
    });
    let r: ReactTestRenderer;
    await act(async () => {
      r = create(<SummaryPage />);
    });
    const rows = () =>
      new Set(
        r.root
          .findAll((n) => typeof n.props.testID === 'string' && n.props.testID.startsWith('toggle-long_'))
          .map((n) => n.props.testID as string),
      );
    expect(rows().size).toBe(TIMELINE_PAGE);
    const more = () => r.root.findAll((n) => n.props.testID === 'summary-timeline-more' && typeof n.props.onPress === 'function');
    act(() => more()[0].props.onPress());
    expect(rows().size).toBe(TIMELINE_PAGE * 2);
    act(() => r.unmount());
  });
});
