import { create } from 'zustand';
import { config, DEFAULT_SETTINGS } from '../config';
import type { SessionStore, SessionStoreState } from '../contracts/store';
import { createClassifier, relabelVerdicts } from '../core/classifier';
import { createOllama } from '../core/ollama';
import { effectiveProfile } from '../core/powerProfile';
import { createScreenModelStep } from '../core/screenModel';
import { createSessionController } from '../core/sessionController';
import type { SessionController } from '../core/sessionController';
import { fixtureChunks } from '../fixtures/data';
import { native } from '../native';
import { appDb, upsertSessionSummary, useAppStore } from './appStore';
import { todaysGoalSubjects } from './goalSource';
import { useOllamaStore } from './ollamaStore';
import { localizeModules } from '../core/screenLanguage';
import { goalCandidateIds } from '../core/goals';
import { allSubjects, candidateSubjects, offSubjects, rollUpSubject } from '../core/subjectLibrary';

export const initialSessionState: SessionStoreState = {
  status: 'idle',
  pausedForSleep: false,
  session: null,
  timer: { baseS: 0, runningSinceMs: null },
  chunks: [],
  current: null,
  webcam: { enabled: DEFAULT_SETTINGS.webcamEnabled, personPresent: true, phoneVisible: false },
  missingPermissions: [],
  privacy: { framesAnalysed: 0, checksWithoutScreenshot: 0, framesStored: 0 },
  pomodoro: null,
  pomodoroCountdown: DEFAULT_SETTINGS.pomodoroShowRemaining,
  alert: { level: 0, distractedSinceMs: null },
  sound: { id: DEFAULT_SETTINGS.defaultSound, volume: DEFAULT_SETTINGS.volume },
  ollama: { status: 'unknown', model: DEFAULT_SETTINGS.model },
  lastSummary: null,
};

const settings = () => useAppStore.getState().settings;

/**
 * The 'classifier' mode is in effect: the on-device screen model alone, no Ollama. Both platforms have the
 * screen model (FLScreenModel); a build without it reports `supported: false`, and Settings only offers the mode
 * once the model is installed.
 */
export function isClassifierMode(s = settings()): boolean {
  return s.classifierMode === 'classifier';
}

let controller: SessionController | null = null;

/** The session controller behind the store actions (created on first use). */
export function getSessionController(): SessionController {
  if (!controller) {
    const ollama = createOllama({
      baseUrl: () => settings().ollamaUrl,
      model: () => settings().model,
      timeoutMs: config.CLASSIFY_TIMEOUT_MS,
      language: () => settings().screenLanguage,
    });
    // A subject that's off but has a general subject stays a hidden candidate; its time is labelled as the general one.
    const classifier = relabelVerdicts(
      createClassifier({
        native,
        ollama,
        now: Date.now,
        config,
        getPower: () => effectiveProfile(settings().powerProfile),
        screenModel: createScreenModelStep({ api: native.screenModel, now: Date.now, language: () => settings().screenLanguage }),
        screenModelOnly: () => isClassifierMode(),
        // Today's open goals tip close subject calls towards them (never the study/distraction call).
        goalSubjects: () => {
          const { modules, settings: s } = useAppStore.getState();
          const all = allSubjects(modules);
          const rollUp = (id: string) => rollUpSubject(id, all, s.disabledSubjects);
          return goalCandidateIds(todaysGoalSubjects(), candidateSubjects(all, s.disabledSubjects), rollUp);
        },
        // Subjects turned off are still compared: a screen that matches one best counts as distracted.
        offSubjects: () => {
          const { modules, settings: s } = useAppStore.getState();
          return localizeModules(offSubjects(allSubjects(modules), s.disabledSubjects), s.screenLanguage);
        },
      }),
      (id) => {
        const { modules, settings: s } = useAppStore.getState();
        return rollUpSubject(id, allSubjects(modules), s.disabledSubjects);
      },
    );
    controller = createSessionController({
      native,
      db: appDb,
      store: useSessionStore,
      getModules: () => allSubjects(useAppStore.getState().modules),
      getDetectModules: () => {
        const { modules, settings: s } = useAppStore.getState();
        // Settings → Screen language: built-in subjects also carry that language's name and keywords.
        return localizeModules(candidateSubjects(allSubjects(modules), s.disabledSubjects), s.screenLanguage);
      },
      getSettings: settings,
      classifier,
      ollama,
      now: Date.now,
      config,
      // 'classifier' mode never opens Ollama.
      prepareOllama: () => (isClassifierMode() ? Promise.resolve() : useOllamaStore.getState().prepare({ launch: true })),
      onSessionSaved: upsertSessionSummary,
      demoChunks: fixtureChunks,
    });
  }
  return controller;
}

export const useSessionStore = create<SessionStore>()(() => ({
  ...initialSessionState,
  start: (opts) => getSessionController().start(opts),
  pause: () => getSessionController().pause(),
  resume: () => getSessionController().resume(),
  end: () => getSessionController().end(),
  relabelChunk: (chunkId, patch) => getSessionController().relabelChunk(chunkId, patch),
  setSound: (id) => getSessionController().setSound(id),
  setVolume: (v) => getSessionController().setVolume(v),
  togglePomodoro: () => getSessionController().togglePomodoro(),
  skipPomodoroPhase: () => getSessionController().skipPomodoroPhase(),
  togglePomodoroCountdown: () => getSessionController().togglePomodoroCountdown(),
  refreshOllama: () => getSessionController().refreshOllama(),
}));

// The classifier reads the mode on every check; switching it mid-session must also open/warm Ollama (or free
// the model no longer used), which start() only did for the mode the session began with.
useAppStore.subscribe((s, prev) => {
  if (controller && isClassifierMode(s.settings) !== isClassifierMode(prev.settings)) controller.readerChanged();
});

// A finished launch, restart or download changes what the health check reports (sidebar, settings).
useOllamaStore.subscribe((s, prev) => {
  const started = prev.starting && !s.starting;
  const pulled = prev.pull.status === 'pulling' && s.pull.status !== 'pulling';
  if (started || pulled) {
    useSessionStore
      .getState()
      .refreshOllama()
      .catch(() => {});
  }
});
