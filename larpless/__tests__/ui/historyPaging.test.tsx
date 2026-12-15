import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { Animated } from 'react-native';
import type { SessionSummary } from '../../src/contracts/domain';
import { fixtureModules, fixtureSummary } from '../../src/fixtures/data';
import { useAppStore } from '../../src/store/appStore';
import { useNavStore } from '../../src/store/navStore';
import { BreakdownBar } from '../../src/ui/components/BreakdownBar';
import { groupByWeek } from '../../src/ui/lib/derive';
import { HISTORY_PAGE, HistoryPage, pageWeeks } from '../../src/ui/pages/HistoryPage';

const backup = { app: { ...useAppStore.getState() }, nav: { ...useNavStore.getState() } };
const DAY = 86_400_000;

/** `n` sessions, one a day, newest first. */
function sessions(n: number): SessionSummary[] {
  return Array.from({ length: n }, (_, i) => ({
    ...fixtureSummary,
    id: `ses_page_${i}`,
    startedAt: fixtureSummary.startedAt - i * DAY,
    endedAt: fixtureSummary.endedAt - i * DAY,
  }));
}

let r: ReactTestRenderer | null = null;

afterEach(() => {
  act(() => {
    r?.unmount();
    r = null;
    useAppStore.setState(backup.app, true);
    useNavStore.setState(backup.nav, true);
  });
});

describe('pageWeeks', () => {
  it('lists whole weeks, then part of the week the limit falls in', () => {
    const weeks = groupByWeek(sessions(30));
    const paged = pageWeeks(weeks, 10);
    expect(paged.reduce((a, p) => a + p.count, 0)).toBe(10);
    expect(paged.slice(0, -1).every((p) => p.count === p.week.sessions.length)).toBe(true);
    expect(paged.map((p) => p.week)).toEqual(weeks.slice(0, paged.length));
  });

  it('lists everything when the limit covers it', () => {
    const weeks = groupByWeek(sessions(5));
    expect(pageWeeks(weeks, 100).map((p) => p.count)).toEqual(weeks.map((w) => w.sessions.length));
  });
});

describe('History page', () => {
  it('mounts the sessions a page at a time, newest first, with Show more for the rest', async () => {
    const all = sessions(HISTORY_PAGE * 2 + 5);
    act(() => {
      useAppStore.setState({ loaded: true, modules: fixtureModules, sessions: all });
      useNavStore.setState({ route: 'history', params: {} });
    });
    await act(async () => {
      r = create(<HistoryPage />);
    });
    const rows = () =>
      [
        ...new Set(
          r!.root
            .findAll((n) => typeof n.props.testID === 'string' && n.props.testID.startsWith('toggle-ses_page_'))
            .map((n) => n.props.testID as string),
        ),
      ];
    expect(rows()).toEqual(all.slice(0, HISTORY_PAGE).map((s) => `toggle-${s.id}`));
    const more = () => r!.root.findAll((n) => n.props.testID === 'history-more' && typeof n.props.onPress === 'function');
    act(() => more()[0].props.onPress());
    expect(rows()).toHaveLength(HISTORY_PAGE * 2);
    act(() => more()[0].props.onPress());
    expect(rows()).toHaveLength(all.length);
    expect(more()).toHaveLength(0);
  });
});

describe('BreakdownBar animate={false}', () => {
  it('draws the segments at their final widths without starting a spring', async () => {
    const spring = jest.spyOn(Animated, 'spring');
    await act(async () => {
      r = create(<BreakdownBar entries={fixtureSummary.breakdown} animate={false} />);
    });
    expect(spring).not.toHaveBeenCalled();
    const first = fixtureSummary.breakdown.find((e) => e.pct > 0)!;
    const seg = r!.root.findAll((n) => n.props.testID === `segment-${first.key}`)[0];
    const flat = [seg.props.style].flat(Infinity) as Array<Record<string, unknown> | null>;
    expect(flat.find((x) => x && 'width' in x)?.width).toBe(`${first.pct}%`);
    spring.mockRestore();
  });
});
