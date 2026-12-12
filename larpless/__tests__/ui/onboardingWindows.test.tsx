import { act, create } from 'react-test-renderer';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import type { ScreenModelStatus } from '../../src/contracts/native';
import { initialAppState, useAppStore } from '../../src/store/appStore';
import { initialOllamaSetupState, useOllamaStore } from '../../src/store/ollamaStore';
import { initialScreenModelState, useScreenModelStore } from '../../src/store/screenModelStore';
import { initialSessionState, useSessionStore } from '../../src/store/sessionStore';
import { native } from '../../src/native';
import { OnboardingPage, onboardingSteps } from '../../src/ui/pages/OnboardingPage';

// The Windows flow: platform.ts reads Platform.OS at import, so the switch is mocked for this file only.
jest.mock('../../src/ui/platform', () => ({ ...jest.requireActual('../../src/ui/platform'), IS_WINDOWS: true, DEVICE: 'PC' }));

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

/** First element with this testID that has `prop` as a function. */
function byTestID(r: ReactTestRenderer, id: string, prop = 'onPress'): ReactTestInstance {
  const hit = r.root.findAll((n) => n.props.testID === id && typeof n.props[prop] === 'function')[0];
  if (!hit) throw new Error(`no ${id} with ${prop}`);
  return hit;
}
const has = (r: ReactTestRenderer, id: string) => r.root.findAll((n) => n.props.testID === id).length > 0;
const press = async (r: ReactTestRenderer, id: string) => {
  await act(async () => byTestID(r, id).props.onPress());
};

const backup = {
  app: { ...useAppStore.getState() },
  ollama: { ...useOllamaStore.getState() },
  session: { ...useSessionStore.getState() },
  screenModel: { ...useScreenModelStore.getState() },
};

function seed(status: Partial<ScreenModelStatus> = {}) {
  act(() => {
    useScreenModelStore.setState({
      refresh: async () => {},
      status: { supported: true, installed: false, missing: [], loaded: false, ...status },
    });
    useOllamaStore.setState({ prepare: jest.fn(async () => 'launched' as const), refreshHost: jest.fn(async () => {}) });
    useSessionStore.setState({ refreshOllama: async () => {}, ollama: { status: 'down', model: 'qwen3-vl:2b' } });
  });
}

function render(): ReactTestRenderer {
  let r: ReactTestRenderer;
  act(() => {
    r = create(<OnboardingPage />);
  });
  return r!;
}

beforeEach(() => {
  jest.useFakeTimers(); // the 2 s polling and the step fade must not outlive a test
});

afterEach(() => {
  jest.useRealTimers();
  act(() => {
    useAppStore.setState({ ...backup.app, ...initialAppState });
    useOllamaStore.setState({ ...backup.ollama, ...initialOllamaSetupState });
    useSessionStore.setState({ ...backup.session, ...initialSessionState });
    useScreenModelStore.setState({ ...backup.screenModel, ...initialScreenModelState });
  });
});

describe('onboardingSteps', () => {
  it('starts with the computer question and follows the chosen model', () => {
    expect(onboardingSteps('vlm')).toEqual(['pc', 'language', 'subjects', 'modules', 'permissions', 'ollama', 'model']);
    expect(onboardingSteps('classifier')).toEqual(['pc', 'language', 'subjects', 'modules', 'permissions', 'classifier']);
  });
});

describe('onboarding on Windows: Your PC', () => {
  it('asks first, explains both models, and waits for a choice', () => {
    seed();
    const r = render();
    expect(has(r, 'onboarding-pc')).toBe(true);
    const text = textOf(r);
    expect(text).toContain('How powerful is this PC?');
    expect(text).toContain('Uses: On-device classifier');
    expect(text).toContain('Uses: Vision LLM (Ollama)');
    expect(text).toContain('1. Your PC');
    expect(byTestID(r, 'onboarding-next').props.disabled).toBe(true);
    act(() => r.unmount());
  });

  it('the classifier skips both Ollama steps and ends on its download', async () => {
    seed();
    const r = render();
    await press(r, 'onboarding-pc-classifier');
    expect(byTestID(r, 'onboarding-next').props.disabled).toBe(false);
    await press(r, 'onboarding-next');
    expect(useAppStore.getState().settings.classifierMode).toBe('classifier');
    expect(has(r, 'onboarding-language')).toBe(true);
    expect(textOf(r)).toContain('6. Classifier');
    expect(textOf(r)).not.toContain('Ollama');
    await press(r, 'onboarding-next'); // language
    await press(r, 'onboarding-next'); // subjects
    await press(r, 'onboarding-next'); // modules
    await press(r, 'onboarding-next'); // permissions
    expect(has(r, 'onboarding-classifier')).toBe(true);
    expect(has(r, 'onboarding-screen-model-start')).toBe(true);
    expect(byTestID(r, 'onboarding-finish').props.title).toBe('Finish anyway');
    act(() => r.unmount());
  });

  it('the vision LLM keeps the Ollama steps', async () => {
    seed();
    const r = render();
    await press(r, 'onboarding-pc-vlm');
    await press(r, 'onboarding-next');
    expect(useAppStore.getState().settings.classifierMode).toBe('vlm');
    await press(r, 'onboarding-next'); // language
    await press(r, 'onboarding-next'); // subjects
    await press(r, 'onboarding-next'); // modules
    await press(r, 'onboarding-next'); // permissions
    expect(has(r, 'onboarding-ollama')).toBe(true);
    expect(textOf(r)).toContain('7. AI model');
    act(() => r.unmount());
  });

  it('goes back from the language step to the PC question', async () => {
    seed();
    const r = render();
    await press(r, 'onboarding-pc-vlm');
    await press(r, 'onboarding-next');
    const back = r.root.findAll((n) => n.props.title === 'Back' && typeof n.props.onPress === 'function')[0];
    await act(async () => back.props.onPress());
    expect(has(r, 'onboarding-pc')).toBe(true);
    act(() => r.unmount());
  });

  it('recommends the vision LLM for a PC with a dedicated GPU', async () => {
    seed();
    const spy = jest.spyOn(native.appShell, 'hardware').mockResolvedValue({
      memoryBytes: 32 * 2 ** 30,
      appleSilicon: null,
      chip: 'AMD Ryzen 7 7840HS w/ Radeon 780M Graphics',
      gpu: { name: 'NVIDIA GeForce RTX 4070 Laptop GPU', dedicatedBytes: 8 * 2 ** 30 },
    });
    let r: ReactTestRenderer;
    await act(async () => {
      r = create(<OnboardingPage />);
    });
    spy.mockRestore();
    expect(textOf(r!)).toContain('This PC: NVIDIA GeForce RTX 4070 Laptop GPU (8 GB), 32 GB.');
    expect(textOf(r!)).toContain('Recommended for this PC');
    expect(byTestID(r!, 'onboarding-next').props.disabled).toBe(false);
    await press(r!, 'onboarding-next');
    expect(useAppStore.getState().settings.classifierMode).toBe('vlm');
    act(() => r!.unmount());
  });

  it('offers only the vision LLM in a build without the screen model', async () => {
    seed({ supported: false });
    const r = render();
    expect(byTestID(r, 'onboarding-pc-classifier').props.disabled).toBe(true);
    expect(textOf(r)).toContain('Not available in this build');
    act(() => r.unmount());
  });
});

describe('onboarding: screen language and subjects', () => {
  async function toLanguage(): Promise<ReactTestRenderer> {
    seed();
    const r = render();
    await press(r, 'onboarding-pc-classifier');
    await press(r, 'onboarding-next');
    return r;
  }

  it('asks the screen language and saves Español', async () => {
    const r = await toLanguage();
    expect(has(r, 'onboarding-language')).toBe(true);
    expect(textOf(r)).toContain('What language are your screens in?');
    await press(r, 'onboarding-language-es');
    await press(r, 'onboarding-next');
    expect(useAppStore.getState().settings.screenLanguage).toBe('es');
    expect(has(r, 'onboarding-subjects')).toBe(true);
    act(() => r.unmount());
  });

  it('offers Português and saves it', async () => {
    const r = await toLanguage();
    expect(textOf(r)).toContain('Português');
    await press(r, 'onboarding-language-pt');
    await press(r, 'onboarding-next');
    expect(useAppStore.getState().settings.screenLanguage).toBe('pt');
    act(() => r.unmount());
  });

  it('turns off every subject that was not picked, the former core ones included', async () => {
    const r = await toLanguage();
    await press(r, 'onboarding-next'); // language
    expect(byTestID(r, 'onboarding-next').props.title).toBe('Skip: detect every subject');
    await press(r, 'subject-Calculus');
    expect(textOf(r)).toContain('1 picked');
    expect(byTestID(r, 'onboarding-next').props.title).toBe('Continue');
    await press(r, 'subject-Law');
    await press(r, 'subject-Biology');
    expect(textOf(r)).toContain('3 picked');
    await press(r, 'onboarding-next');
    const off = useAppStore.getState().settings.disabledSubjects;
    expect(off).not.toContain('lib_calculus');
    expect(off).not.toContain('lib_law');
    expect(off).not.toContain('lib_biology');
    expect(off).toContain('lib_maths');
    expect(off).toContain('lib_astronomy');
    expect(has(r, 'onboarding-modules')).toBe(true);
    act(() => r.unmount());
  });

  it('keeps every subject on when nothing is picked', async () => {
    const r = await toLanguage();
    act(() => useAppStore.setState({ settings: { ...useAppStore.getState().settings, disabledSubjects: [] } }));
    await press(r, 'onboarding-next'); // language
    await press(r, 'onboarding-next'); // subjects, nothing picked
    expect(useAppStore.getState().settings.disabledSubjects).toEqual([]);
    act(() => r.unmount());
  });

  it('coming back shows the subjects already picked', async () => {
    const r = await toLanguage();
    await press(r, 'onboarding-next'); // language
    for (const name of ['Astronomy', 'Law', 'Design']) await press(r, `subject-${name}`);
    await press(r, 'onboarding-next');
    const back = r.root.findAll((n) => n.props.title === 'Back' && typeof n.props.onPress === 'function')[0];
    await act(async () => back.props.onPress());
    expect(textOf(r)).toContain('3 picked');
    act(() => r.unmount());
  });
});
