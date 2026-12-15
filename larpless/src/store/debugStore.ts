/**
 * Live debug feed for developer builds (#113): every screen check, what the model behind it returned, and the
 * webcam's object detection, shown on the Dev tools page. Fed by thin wrappers around the classifier, the Ollama
 * client and the screen model API (set up in sessionStore.ts only when config.SHOW_DEV_TOOLS), so core/ stays
 * untouched and release builds never collect anything.
 *
 * PRIVACY: in memory only, never persisted or logged. Holds labels, scores, timings, sizes and app names (which
 * chunks already store). Never a window title, a screenshot, OCR text or the screen model's window fields.
 */
import { create } from 'zustand';
import type { ScreenVerdict } from '../contracts/domain';
import type { ScreenModelApi, ScreenModelScores, WebcamApi, WebcamSample } from '../contracts/native';
import type { Classifier, ClassifyError } from '../core/classifier';
import type { OllamaClient } from '../core/ollama';
import { fuseScores } from '../core/screenModel';

/** Screen events kept (newest first). */
export const DEBUG_EVENT_LIMIT = 60;
/** Webcam samples kept: a minute at config.WEBCAM_FPS 1. */
export const DEBUG_SAMPLE_LIMIT = 60;

/** A verdict without the parts we don't show. */
export type DebugVerdict = Pick<ScreenVerdict, 'studying' | 'moduleId' | 'activity' | 'confidence' | 'source'>;

/** What the classifier decided for one call (rules, cache, title check or a model), after the subject roll-up. */
export interface DebugCheckEvent {
  kind: 'check';
  id: number;
  at: number;
  verdict: DebugVerdict | null;
  appName: string | null;
  tookScreenshot: boolean;
  tookMs?: number;
  error?: ClassifyError;
  unsure?: boolean;
  fellBehind?: boolean;
  gen?: number;
}

/** Ollama's answer to one request, before guessStudy and the roll-up. */
export interface DebugVlmEvent {
  kind: 'vlm';
  id: number;
  at: number;
  /** 'screen' sends a screenshot; 'title' is the text-only title check (config.TITLE_CHECK). */
  input: 'screen' | 'title';
  tookMs: number;
  /** Null when Ollama failed, timed out or answered with something unparseable (the log says which). */
  verdict: DebugVerdict | null;
  /** Screenshot size; the image itself is never kept. */
  width?: number;
  height?: number;
}

/** The on-device screen model's raw scores and the verdict they fuse into (before isFinalAlone and the roll-up). */
export interface DebugScreenModelEvent {
  kind: 'screenModel';
  id: number;
  at: number;
  tookMs: number;
  /** Null when classify rejected (not installed, model error, capture failed). */
  error: string | null;
  verdict: DebugVerdict | null;
  image: Record<string, number>;
  text: Record<string, number> | null;
  keywords: Record<string, number> | null;
  ocrChars: number;
  timings: ScreenModelScores['timings'] | null;
  width?: number;
  height?: number;
}

export type DebugScreenEvent = DebugCheckEvent | DebugVlmEvent | DebugScreenModelEvent;

/** Event without the fields the store fills in. */
type NewEvent<E> = E extends DebugScreenEvent ? Omit<E, 'id' | 'at'> : never;

export interface DebugState {
  events: DebugScreenEvent[];
  samples: WebcamSample[];
  push(e: NewEvent<DebugScreenEvent>): void;
  pushSample(s: WebcamSample): void;
  clear(): void;
}

let nextId = 1;

export const useDebugStore = create<DebugState>()((set) => ({
  events: [],
  samples: [],
  push: (e) => set((s) => ({ events: [{ ...e, id: nextId++, at: Date.now() } as DebugScreenEvent, ...s.events].slice(0, DEBUG_EVENT_LIMIT) })),
  pushSample: (sample) => set((s) => ({ samples: [...s.samples, sample].slice(-DEBUG_SAMPLE_LIMIT) })),
  clear: () => set({ events: [], samples: [] }),
}));

const push = (e: NewEvent<DebugScreenEvent>) => useDebugStore.getState().push(e);

/** Runs a recording step; a bug in it must never change what the session gets. */
function record(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    console.warn('[debug] recording failed:', e instanceof Error ? e.message : String(e));
  }
}

function pickVerdict(v: ScreenVerdict | null | undefined): DebugVerdict | null {
  if (!v) return null;
  const { studying, moduleId, activity, confidence, source } = v;
  return { studying, moduleId, activity, confidence, source };
}

function errorCode(e: unknown): string {
  const code = (e as { code?: unknown })?.code;
  return typeof code === 'string' ? code : 'error';
}

/** `inner`, reporting each classifyCurrent result as a 'check' event. */
export function tapClassifier<C extends Pick<Classifier, 'classifyCurrent'>>(inner: C): C {
  return {
    ...inner,
    async classifyCurrent(...args: Parameters<Classifier['classifyCurrent']>) {
      const r = await inner.classifyCurrent(...args);
      record(() => push({
        kind: 'check',
        verdict: pickVerdict(r.verdict),
        appName: r.appName,
        tookScreenshot: r.tookScreenshot,
        ...(r.tookMs !== undefined ? { tookMs: r.tookMs } : {}),
        ...(r.error ? { error: r.error } : {}),
        ...(r.unsure ? { unsure: true } : {}),
        ...(r.fellBehind ? { fellBehind: true } : {}),
        ...(r.gen !== undefined ? { gen: r.gen } : {}),
      }));
      return r;
    },
  };
}

/** `inner`, reporting Ollama's raw answers. The snapshot is passed straight through and never kept. */
export function tapOllama<O extends Pick<OllamaClient, 'classify'> & Partial<Pick<OllamaClient, 'classifyTitle'>>>(
  inner: O,
  now: () => number = Date.now,
): O {
  const out: O = {
    ...inner,
    async classify(...args: Parameters<OllamaClient['classify']>) {
      const t0 = now();
      const { width, height } = args[0];
      const v = await inner.classify(...args);
      record(() => push({ kind: 'vlm', input: 'screen', tookMs: Math.max(0, now() - t0), verdict: pickVerdict(v), width, height }));
      return v;
    },
  };
  const title = inner.classifyTitle;
  if (title) {
    out.classifyTitle = async (...args: Parameters<OllamaClient['classifyTitle']>) => {
      const t0 = now();
      const v = await title.apply(inner, args);
      record(() => push({ kind: 'vlm', input: 'title', tookMs: Math.max(0, now() - t0), verdict: pickVerdict(v) }));
      return v;
    };
  }
  return out;
}

/**
 * `api`, reporting each classify's scores (window fields dropped) and the verdict fuseScores makes of them.
 * Only the native call's outcome reaches the caller: recording never turns a result into a rejection.
 */
export function tapScreenModel(api: ScreenModelApi, now: () => number = Date.now): ScreenModelApi {
  return {
    ...api,
    async classify(input) {
      const t0 = now();
      let s: ScreenModelScores;
      try {
        s = await api.classify(input);
      } catch (e) {
        record(() =>
          push({
            kind: 'screenModel',
            tookMs: Math.max(0, now() - t0),
            error: errorCode(e),
            verdict: null,
            image: {},
            text: null,
            keywords: null,
            ocrChars: 0,
            timings: null,
          }),
        );
        throw e;
      }
      record(() => {
        const modules = input.texts.filter((t) => !t.id.startsWith('distract:')).map((t) => ({ id: t.id }));
        push({
          kind: 'screenModel',
          tookMs: Math.max(0, now() - t0),
          error: null,
          verdict: pickVerdict(fuseScores(s, modules)),
          image: s.image,
          text: s.text,
          keywords: s.keywords,
          ocrChars: s.ocrChars,
          timings: s.timings,
          width: s.width,
          height: s.height,
        });
      });
      return s;
    },
  };
}

let unsubWebcam: (() => void) | null = null;

/** Record every webcam sample (only arrives while a session runs the camera). Idempotent. */
export function watchWebcam(webcam: Pick<WebcamApi, 'onSample'>): void {
  if (unsubWebcam) return;
  unsubWebcam = webcam.onSample((s) =>
    record(() =>
      useDebugStore.getState().pushSample({ t: s.t, personPresent: s.personPresent, phoneVisible: s.phoneVisible, phoneScore: s.phoneScore }),
    ),
  );
}
