import { act, create } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import type { ScreenVerdict, StudyModule } from '../../src/contracts/domain';
import type { ScreenModelApi, ScreenModelScores, ScreenSnapshot, WebcamSample } from '../../src/contracts/native';
import type { Classifier, ClassifyResult } from '../../src/core/classifier';
import type { OllamaClient } from '../../src/core/ollama';
import { allSubjects } from '../../src/core/subjectLibrary';
import { DEBUG_EVENT_LIMIT, DEBUG_SAMPLE_LIMIT, tapClassifier, tapOllama, tapScreenModel, useDebugStore, watchWebcam } from '../../src/store/debugStore';
import { DevToolsPage } from '../../src/ui/pages/DevToolsPage';

const TITLE = 'Secret window title';
const BASE64 = 'QUJDREVGR0g=';
const lib = allSubjects([]);
const bio = lib.find((m) => m.name === 'Biology')!;

const studying: ScreenVerdict = { studying: true, moduleId: bio.id, activity: 'Reading slides', confidence: 0.82, source: 'vlm' };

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

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  act(() => useDebugStore.getState().clear());
});

describe('debug taps', () => {
  it('records each classifier result and passes it through unchanged', async () => {
    const result: ClassifyResult = { verdict: studying, tookScreenshot: true, appName: 'Preview', key: '["Preview","x"]', tookMs: 812, gen: 4 };
    const inner: Pick<Classifier, 'classifyCurrent'> = { classifyCurrent: async () => result };
    const tapped = tapClassifier(inner);
    await expect(tapped.classifyCurrent([])).resolves.toBe(result);
    const [e] = useDebugStore.getState().events;
    expect(e).toMatchObject({ kind: 'check', appName: 'Preview', tookScreenshot: true, tookMs: 812, gen: 4, verdict: { moduleId: bio.id } });
    // The window key holds the title: it isn't copied.
    expect(JSON.stringify(e)).not.toContain('"x"');
  });

  it("records Ollama's raw answer and size, never the screenshot or title", async () => {
    let t = 1000;
    const inner: Pick<OllamaClient, 'classify' | 'classifyTitle'> = {
      classify: async () => {
        t += 2500;
        return studying;
      },
      classifyTitle: async () => null,
    };
    const tapped = tapOllama(inner, () => t);
    const snap: ScreenSnapshot = {
      appName: 'Preview',
      bundleId: null,
      windowTitle: TITLE,
      isSelf: false,
      jpegBase64: BASE64,
      width: 1280,
      height: 800,
      capturedAt: 0,
    };
    await expect(tapped.classify(snap, [bio])).resolves.toBe(studying);
    await tapped.classifyTitle('Preview', TITLE, [bio]);
    const [title, screen] = useDebugStore.getState().events;
    expect(screen).toMatchObject({ kind: 'vlm', input: 'screen', tookMs: 2500, width: 1280, height: 800 });
    expect(title).toMatchObject({ kind: 'vlm', input: 'title', verdict: null });
    const dump = JSON.stringify(useDebugStore.getState().events);
    expect(dump).not.toContain(BASE64);
    expect(dump).not.toContain(TITLE);
  });

  it('records screen model scores without the window fields, and the error when classify rejects', async () => {
    const scores: ScreenModelScores = {
      appName: 'Preview',
      bundleId: 'com.apple.Preview',
      windowTitle: TITLE,
      isSelf: false,
      width: 1280,
      height: 800,
      capturedAt: 0,
      image: { [bio.id]: 4, 'study:0': 2, 'distract:0': -3 },
      text: null,
      keywords: null,
      ocrChars: 12,
      timings: { captureMs: 30, ocrMs: 200, imageMs: 90, textMs: 0 },
    };
    let fail = false;
    const api = {
      classify: async () => {
        if (fail) throw Object.assign(new Error('nope'), { code: 'E_MODEL' });
        return scores;
      },
    } as unknown as ScreenModelApi;
    const tapped = tapScreenModel(api);
    const input = { maxWidth: 1280, texts: [{ id: bio.id, text: 'Biology' }, { id: 'distract:0', text: 'feed' }] };
    await expect(tapped.classify(input)).resolves.toBe(scores);
    fail = true;
    await expect(tapped.classify(input)).rejects.toMatchObject({ code: 'E_MODEL' });
    const [bad, good] = useDebugStore.getState().events;
    expect(good).toMatchObject({ kind: 'screenModel', error: null, ocrChars: 12, verdict: { studying: true, moduleId: bio.id, source: 'embed' } });
    expect(bad).toMatchObject({ kind: 'screenModel', error: 'E_MODEL', verdict: null });
    expect(JSON.stringify(good)).not.toContain(TITLE);
    expect(JSON.stringify(good)).not.toContain('com.apple.Preview');
  });

  it('never changes what the session gets when recording fails', async () => {
    const realPush = useDebugStore.getState().push;
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    useDebugStore.setState({
      push: () => {
        throw new Error('boom');
      },
    });
    try {
      const result: ClassifyResult = { verdict: studying, tookScreenshot: false, appName: null, key: null };
      const classifier: Pick<Classifier, 'classifyCurrent'> = { classifyCurrent: async () => result };
      await expect(tapClassifier(classifier).classifyCurrent([])).resolves.toBe(result);

      const scores = { image: {}, text: null, keywords: null, ocrChars: 0 } as unknown as ScreenModelScores;
      const api = { classify: async () => scores } as unknown as ScreenModelApi;
      await expect(tapScreenModel(api).classify({ maxWidth: 1280, texts: [] })).resolves.toBe(scores);
      expect(warn).toHaveBeenCalled();
    } finally {
      useDebugStore.setState({ push: realPush });
      warn.mockRestore();
    }
  });

  it('keeps only the newest events and samples', async () => {
    const inner: Pick<Classifier, 'classifyCurrent'> = {
      classifyCurrent: async () => ({ verdict: null, tookScreenshot: false, appName: null, key: null }),
    };
    const tapped = tapClassifier(inner);
    for (let i = 0; i < DEBUG_EVENT_LIMIT + 5; i++) await tapped.classifyCurrent([] as StudyModule[]);
    expect(useDebugStore.getState().events).toHaveLength(DEBUG_EVENT_LIMIT);

    let emit: (s: WebcamSample) => void = () => {};
    watchWebcam({
      onSample: (cb) => {
        emit = cb;
        return () => {};
      },
    });
    for (let i = 0; i < DEBUG_SAMPLE_LIMIT + 5; i++) emit({ t: i, personPresent: true, phoneVisible: false, phoneScore: 0.1 });
    const { samples } = useDebugStore.getState();
    expect(samples).toHaveLength(DEBUG_SAMPLE_LIMIT);
    expect(samples[samples.length - 1].t).toBe(DEBUG_SAMPLE_LIMIT + 4);
  });
});

describe('Dev tools live results', () => {
  it('shows checks, raw model answers and the webcam', async () => {
    let r: ReactTestRenderer;
    await act(async () => {
      r = create(<DevToolsPage />);
    });
    expect(textOf(r!)).toContain('No checks yet');

    act(() => {
      const { push, pushSample } = useDebugStore.getState();
      push({ kind: 'vlm', input: 'screen', tookMs: 2400, verdict: studying, width: 1280, height: 800 });
      push({ kind: 'check', verdict: { ...studying, confidence: 0.82 }, appName: 'Preview', tookScreenshot: true, tookMs: 2450 });
      pushSample({ t: Date.now(), personPresent: true, phoneVisible: true, phoneScore: 0.86 });
    });
    const text = textOf(r!);
    expect(text).toContain('check · vlm');
    expect(text).toContain('Ollama');
    expect(text).toContain('Biology');
    expect(text).toContain('82%');
    expect(text).toContain('1280×800');
    expect(text).toContain('phone score 0.86');
    expect(r!.root.findAll((n) => n.props.testID === 'debug-event-check' && typeof n.type === 'string').length).toBeGreaterThan(0);

    act(() => useDebugStore.getState().clear());
    expect(textOf(r!)).toContain('No checks yet');
    act(() => r!.unmount());
  });
});
