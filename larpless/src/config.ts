import type { Settings } from './contracts/domain';

export const config = {
  USE_MOCK_NATIVE: false,          // flip to false at the 4:00 checkpoint
  USE_MOCK_CLASSIFIER: false,      // true → classifier derives the verdict from windowTitle, no Ollama
  CAPTURE: { maxWidth: 1280, jpegQuality: 0.7 }, // fallback when a caller has no power profile; live sessions use the profile
  CLASSIFY_TIMEOUT_MS: 30_000, // ceiling so a slow machine can finish; profiles change cadence, not this
  CACHE_TTL_MS: 120_000,
  /** Ask the model about the window title before taking a screenshot. Only worth it when vision checks are slow (CPU-only Ollama). */
  TITLE_CHECK: false,
  WEBCAM_FPS: 1,
  SHOW_DEV_TOOLS: __DEV__,
  /** Shown before a model download starts; Ollama reports the real size once it begins. */
  MODEL_SIZES: { 'qwen3-vl:2b': '1.9 GB', 'qwen3-vl:4b': '3.3 GB' } as Record<string, string>,
  /**
   * The LarpLess Friends server, used once Friends is turned on unless the user sets their own.
   * `publishableKey` is the project's publishable key (sb_publishable_…, Settings → API Keys). It is public
   * by design (row-level security protects the data), so it can live here. Never a secret key (sb_secret_…):
   * those bypass row-level security, and the app refuses them. Both empty: no hosted server in this build.
   */
  HOSTED_SUPABASE: { url: 'https://eytnhyxsyyvwyfhfzzis.supabase.co', publishableKey: 'sb_publishable_qt115bMdmMkBYayQzVUeTQ_rJaxceBf' },
};

/**
 * Bump when the default vision model changes. A saved copy of the previous default is updated once
 * (`cleanSettings`); a model chosen after that is left alone.
 */
export const MODEL_DEFAULT_REV = 2;

export const DEFAULT_SETTINGS: Settings = {
  model: 'qwen3-vl:2b',
  modelDefaultRev: MODEL_DEFAULT_REV,
  ollamaUrl: 'http://127.0.0.1:11434',
  strictness: 1,
  powerProfile: 'medium',
  classifierMode: 'vlm',
  screenLanguage: 'en',
  demoFast: false,
  webcamEnabled: true,
  nowPlayingEnabled: true,
  soundsEnabled: true,
  defaultSound: 'off',
  volume: 0.5,
  pomodoroDefault: 'off',
  pomodoroCustom: { focusMin: 45, breakMin: 15 }, // = DEFAULT_CUSTOM in core/pomodoro.ts
  pomodoroShowRemaining: true,
  disabledSubjects: [],
  onboarded: false,
  onboardingStep: '',
  appearance: 'system',
  friendsEnabled: false,
  supabaseUrl: '',
  supabaseKey: '',
};
