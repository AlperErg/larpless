import AsyncStorage from '@react-native-async-storage/async-storage';
import { Linking } from 'react-native';
import { act, create } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import type { StudyModule } from '../../src/contracts/domain';
import { initialAppState, useAppStore } from '../../src/store/appStore';
import { CORE_SUBJECT_NAMES, isCoreSubject, LIBRARY_MODULES, librarySubjectId } from '../../src/core/subjectLibrary';
import { nextTagColor, toggleSubject } from '../../src/ui/lib/modules';
import { GUIDE_KEYWORDS_URL } from '../../src/ui/lib/links';
import { ModulesPage } from '../../src/ui/pages/ModulesPage';

const DEBOUNCE_MS = 600;

// Own courses only: names of built-in subjects (like the Biology/Maths fixtures) are refused by the page.
const courses: StudyModule[] = [
  { id: 'mod_thesis', name: 'Thesis', color: 'purple', keywords: ['draft', 'chapter'] },
  { id: 'mod_compilers', name: 'Compilers', color: 'blue', keywords: ['parser', 'CS420'] },
  { id: 'mod_optics', name: 'Quantum Optics', color: 'pink', keywords: ['laser'] },
];

function render(): ReactTestRenderer {
  let r: ReactTestRenderer;
  act(() => {
    r = create(<ModulesPage />);
  });
  return r!;
}

function textOf(node: ReactTestInstance | ReactTestRenderer): string {
  const out: string[] = [];
  const walk = (n: unknown): void => {
    if (n == null) return;
    if (typeof n === 'string') out.push(n);
    else if (Array.isArray(n)) n.forEach(walk);
    else if (typeof n === 'object' && 'children' in (n as object)) walk((n as { children: unknown }).children);
  };
  walk('toJSON' in node ? node.toJSON() : node);
  return out.join('');
}

/** One instance per table row, in order (the composite and its host view share the testID). */
function rows(r: ReactTestRenderer): ReactTestInstance[] {
  const seen = new Set<string>();
  return r.root.findAll((n) => {
    const id = n.props.testID;
    if (typeof id !== 'string' || !id.startsWith('module-row-') || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function control(row: ReactTestInstance, id: string, prop: string): (...a: unknown[]) => void {
  const hits = row.findAll((n) => n.props.testID === id && typeof n.props[prop] === 'function');
  const hit = hits[hits.length - 1];
  if (!hit) throw new Error(`no ${id} with ${prop}`);
  return hit.props[prop];
}

/** Types into a row's name or keywords cell (re-queried every time: handlers close over the latest rows). */
function typeIn(r: ReactTestRenderer, rowIndex: number, cell: 'name' | 'keywords', text: string) {
  act(() => control(rows(r)[rowIndex], `module-${cell}`, 'onChangeText')(text));
}

async function blur(r: ReactTestRenderer, rowIndex: number) {
  await act(async () => control(rows(r)[rowIndex], 'module-name', 'onBlur')());
}

async function press(r: ReactTestRenderer, id: string, rowIndex?: number) {
  const scope = rowIndex == null ? r.root : rows(r)[rowIndex];
  await act(async () => control(scope, id, 'onPress')());
}

/** Advance the debounce and let the AsyncStorage write settle. */
async function wait(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

const modules = () => useAppStore.getState().modules;
const names = () => modules().map((m) => m.name);
const stored = async (): Promise<StudyModule[] | null> => JSON.parse((await AsyncStorage.getItem('fl:modules')) ?? 'null');
const moduleWrites = () => (AsyncStorage.setItem as jest.Mock).mock.calls.filter((c) => c[0] === 'fl:modules').length;
const saveState = (r: ReactTestRenderer) => {
  const hit = r.root.findAll((n) => n.props.testID === 'modules-save-state')[0];
  return hit ? textOf(hit).trim() : null;
};
const problem = (r: ReactTestRenderer) => {
  const hit = r.root.findAll((n) => n.props.testID === 'modules-name-problem')[0];
  return hit ? textOf(hit) : null;
};

const actionsBackup = { ...useAppStore.getState() };

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

beforeEach(async () => {
  jest.useFakeTimers();
  await AsyncStorage.clear();
  (AsyncStorage.setItem as jest.Mock).mockClear();
});

afterEach(() => {
  jest.useRealTimers();
  act(() => useAppStore.setState({ ...actionsBackup, ...initialAppState }));
});

describe('Modules page', () => {
  it('adding a course: Saving… while you type, one save after you pause, then Saved', async () => {
    const r = render();
    expect(rows(r)).toHaveLength(0);

    await press(r, 'module-new');
    expect(rows(r)).toHaveLength(1);
    await wait(DEBOUNCE_MS);
    expect(moduleWrites()).toBe(0); // a blank row is not a course yet

    typeIn(r, 0, 'name', 'L');
    await wait(DEBOUNCE_MS / 2);
    typeIn(r, 0, 'name', 'Signal Processing');
    await wait(DEBOUNCE_MS / 2);
    typeIn(r, 0, 'keywords', 'matrix, eigen , ');
    expect(saveState(r)).toBe('Saving…');
    expect(moduleWrites()).toBe(0);

    await wait(DEBOUNCE_MS);
    expect(moduleWrites()).toBe(1);
    expect(modules()).toEqual([{ id: expect.any(String), name: 'Signal Processing', color: expect.any(String), keywords: ['matrix', 'eigen'] }]);
    expect(['gray', 'red']).not.toContain(modules()[0].color); // those mean away / distracted
    expect(await stored()).toEqual(modules());
    expect(saveState(r)).toBe('Saved');
    act(() => r.unmount());
  });

  it('long names and keywords wrap, Return saves, and pasted line breaks are flattened (#95)', async () => {
    const r = render();
    await press(r, 'module-new');
    for (const cell of ['module-name', 'module-keywords']) {
      const inputs = rows(r)[0].findAll((n) => n.props.testID === cell && typeof n.props.onChangeText === 'function');
      const input = inputs[inputs.length - 1];
      expect(input.props.multiline).toBe(true);
      expect(input.props.submitBehavior).toBe('blurAndSubmit');
    }
    typeIn(r, 0, 'name', 'Signal\nProcessing');
    typeIn(r, 0, 'keywords', 'matrix\r\neigen');
    await act(async () => control(rows(r)[0], 'module-keywords', 'onSubmitEditing')());
    expect(moduleWrites()).toBe(1);
    expect(modules()).toEqual([{ id: expect.any(String), name: 'Signal Processing', color: expect.any(String), keywords: ['matrix', 'eigen'] }]);
    act(() => r.unmount());
  });

  it('leaving a cell saves straight away', async () => {
    const r = render();
    await press(r, 'module-new');
    typeIn(r, 0, 'name', 'Thesis');
    await blur(r, 0);
    expect(names()).toEqual(['Thesis']);
    expect(await stored()).toEqual(modules());

    await wait(DEBOUNCE_MS);
    expect(moduleWrites()).toBe(1); // the pending debounce finds nothing new to save
    act(() => r.unmount());
  });

  it('your own save does not wipe a blank row you are about to fill in', async () => {
    const r = render();
    await press(r, 'module-new');
    typeIn(r, 0, 'name', 'Thesis');
    await press(r, 'module-new');
    await wait(DEBOUNCE_MS);
    expect(names()).toEqual(['Thesis']);
    expect(rows(r)).toHaveLength(2);
    act(() => r.unmount());
  });

  it('clicking a colour cycles it and saves at once', async () => {
    act(() => useAppStore.setState({ modules: courses }));
    const r = render();
    const before = courses[0].color;
    await press(r, 'module-color', 0);
    expect(modules()[0].color).toBe(nextTagColor(before));
    expect((await stored())?.[0].color).toBe(nextTagColor(before));
    act(() => r.unmount());
  });

  it('deleting a row saves at once', async () => {
    act(() => useAppStore.setState({ modules: courses }));
    const r = render();
    await press(r, 'module-remove', 0);
    expect(names()).toEqual(courses.slice(1).map((m) => m.name));
    expect(rows(r)).toHaveLength(courses.length - 1);
    expect((await stored())?.map((m) => m.name)).toEqual(names());
    act(() => r.unmount());
  });

  it('a built-in subject name is flagged and not saved as a course', async () => {
    const r = render();
    await press(r, 'module-new');
    typeIn(r, 0, 'name', 'biology');
    expect(problem(r)).toContain('Biology is already built in');
    await wait(DEBOUNCE_MS);
    expect(modules()).toEqual([]);

    typeIn(r, 0, 'name', 'Biology 101');
    expect(problem(r)).toBeNull();
    await wait(DEBOUNCE_MS);
    expect(names()).toEqual(['Biology 101']);
    act(() => r.unmount());
  });

  it('duplicate names are flagged; only the first one is saved', async () => {
    const r = render();
    await press(r, 'module-new');
    await press(r, 'module-new');
    typeIn(r, 0, 'name', 'Thesis');
    typeIn(r, 1, 'name', ' thesis ');
    expect(problem(r)).toBe('Names must be unique: thesis');
    await wait(DEBOUNCE_MS);
    expect(names()).toEqual(['Thesis']);
    act(() => r.unmount());
  });

  it('leaving the page saves edits that were still waiting for the pause', async () => {
    const r = render();
    await press(r, 'module-new');
    typeIn(r, 0, 'name', 'Compilers');
    expect(moduleWrites()).toBe(0);
    await act(async () => r.unmount());
    expect(names()).toEqual(['Compilers']);
    expect((await stored())?.map((m) => m.name)).toEqual(['Compilers']);
  });

  it('modules changed elsewhere (load, fixtures) replace the table', () => {
    const r = render();
    act(() => useAppStore.setState({ modules: courses }));
    expect(rows(r)).toHaveLength(courses.length);
    expect(control(rows(r)[0], 'module-name', 'onChangeText')).toBeDefined();
    const shownNames = rows(r).map((row) => row.findAll((n) => n.props.testID === 'module-name' && n.props.value != null)[0].props.value);
    expect(shownNames).toEqual(courses.map((m) => m.name));
    act(() => r.unmount());
  });

  it('a failed save is logged and does not claim Saved', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    const r = render();
    await press(r, 'module-new');
    typeIn(r, 0, 'name', 'Thesis');
    await blur(r, 0);
    expect(warn).toHaveBeenCalledWith('[ui] saveModules failed:', 'disk full');
    expect(saveState(r)).toBe('');
    warn.mockRestore();
    act(() => r.unmount());
  });
});

describe('Keyword advice', () => {
  it('says keywords should be specific and links to the guide section', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    try {
      const r = render();
      const tip = r.root.findAll((n) => n.props.testID === 'modules-keyword-tip')[0];
      expect(textOf(tip)).toMatch(/only this course uses/);
      await press(r, 'modules-keyword-guide');
      expect(openURL).toHaveBeenCalledWith(GUIDE_KEYWORDS_URL);
      act(() => r.unmount());
    } finally {
      openURL.mockRestore();
    }
  });
});

describe('Choosing which subjects are detected', () => {
  const disabled = () => useAppStore.getState().settings.disabledSubjects;
  const storedSettings = async () => JSON.parse((await AsyncStorage.getItem('fl:settings')) ?? 'null');
  const count = (r: ReactTestRenderer) => textOf(r.root.findAll((n) => n.props.testID === 'modules-detect-count')[0]);
  const allOnButton = (r: ReactTestRenderer) => r.root.findAll((n) => n.props.testID === 'modules-all-on');

  it('clicking a subject turns it off and saves; clicking again turns it back on', async () => {
    const r = render();
    const total = LIBRARY_MODULES.length;
    expect(count(r)).toBe(`${total} of ${total} on`);
    expect(allOnButton(r)).toHaveLength(0);

    await press(r, 'subject-Astronomy');
    expect(disabled()).toEqual([librarySubjectId('Astronomy')]);
    expect((await storedSettings()).disabledSubjects).toEqual([librarySubjectId('Astronomy')]);
    expect(count(r)).toBe(`${total - 1} of ${total} on`);

    await press(r, 'subject-Astronomy');
    expect(disabled()).toEqual([]);
    act(() => r.unmount());
  });

  it('core subjects are not switches and stay on (#35)', async () => {
    const r = render();
    const switches = (name: string) =>
      r.root.findAll((n) => n.props.testID === `subject-${name}` && typeof n.props.onPress === 'function');
    for (const name of CORE_SUBJECT_NAMES) expect(switches(name)).toHaveLength(0);
    expect(switches('Astronomy').length).toBeGreaterThan(0);

    // Everything that can be turned off is off: the seven core subjects still count as on.
    const everything = LIBRARY_MODULES.map((m) => m.id);
    act(() => useAppStore.setState({ settings: { ...useAppStore.getState().settings, disabledSubjects: everything } }));
    expect(count(r)).toBe(`${CORE_SUBJECT_NAMES.length} of ${LIBRARY_MODULES.length} on`);
    act(() => r.unmount());
  });

  it('own courses are listed and can be turned off too', async () => {
    act(() => useAppStore.setState({ modules: courses }));
    const r = render();
    await press(r, 'subject-Thesis');
    expect(disabled()).toEqual(['mod_thesis']);
    act(() => r.unmount());
  });

  it('Turn all on resets', async () => {
    const optional = LIBRARY_MODULES.filter((m) => !isCoreSubject(m.id)).map((m) => m.id);
    act(() => useAppStore.setState({ settings: { ...useAppStore.getState().settings, disabledSubjects: optional } }));
    const r = render();
    expect(count(r)).toBe(`${CORE_SUBJECT_NAMES.length} of ${LIBRARY_MODULES.length} on`);

    await press(r, 'modules-all-on');
    expect(disabled()).toEqual([]);
    expect(allOnButton(r)).toHaveLength(0);
    act(() => r.unmount());
  });

  it('toggleSubject drops ids of subjects that no longer exist', () => {
    expect(toggleSubject(['mod_gone', 'a'], 'b', ['a', 'b', 'c'])).toEqual(['a', 'b']);
    expect(toggleSubject(['a', 'b'], 'b', ['a', 'b', 'c'])).toEqual(['a']);
    expect(toggleSubject(['a', 'b'], 'c', ['a', 'b', 'c'])).toBeNull();
  });

  it('toggleSubject never turns a core subject off, and drops one an older save turned off', () => {
    const bio = librarySubjectId('Biology');
    expect(toggleSubject(['a'], bio, ['a', 'b', bio])).toEqual(['a']);
    expect(toggleSubject(['a', bio], 'b', ['a', 'b', 'c', bio])).toEqual(['a', 'b']);
  });
});
