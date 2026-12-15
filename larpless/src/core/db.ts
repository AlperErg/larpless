/**
 * Persistence over an injected key-value store (AsyncStorage in the app, a Map in tests).
 * Keys: CONTRACTS.md §8. Labels only: never images, never window titles.
 */
import { supabaseKeyProblem } from './friendsServer';
import { DEFAULT_SETTINGS, MODEL_DEFAULT_REV } from '../config';
import { isLocalUrl } from './ollama';
import { isPowerProfile } from './powerProfile';
import { cleanCustom } from './pomodoro';
import { isScreenLanguage } from './screenLanguage';
import { isCoreSubject } from './subjectLibrary';
import { cleanPlan } from './plan';
import type { Chunk, DayPlan, SessionSummary, Settings, StudyModule } from '../contracts/domain';

export interface KeyValue {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export const KEYS = {
  modules: 'fl:modules',
  settings: 'fl:settings',
  sessions: 'fl:sessions',
  chunks: (sessionId: string) => `fl:chunks:${sessionId}`,
  /** Today page (#88): one plan per local day, 'yyyy-MM-dd'. */
  plan: (date: string) => `fl:plan:${date}`,
} as const;

export interface Db {
  loadModules(): Promise<StudyModule[]>;
  saveModules(m: StudyModule[]): Promise<void>;
  loadSettings(): Promise<Settings>;
  saveSettings(s: Settings): Promise<void>;
  /** Newest first. */
  listSessions(): Promise<SessionSummary[]>;
  /** Insert or replace by id; keeps the list newest first. */
  saveSession(s: SessionSummary): Promise<void>;
  /** Remove a session summary and its chunks. */
  deleteSession(sessionId: string): Promise<void>;
  /** Append (or replace by id) one chunk of a session. */
  appendChunk(c: Chunk): Promise<void>;
  getChunks(sessionId: string): Promise<Chunk[]>;
  /** Replace a stored chunk (matched by id). Returns false when it isn't stored. */
  updateChunk(c: Chunk): Promise<boolean>;
  /** Replace several stored chunks (matched by id) with one write per session. Returns how many were stored. */
  updateChunks(cs: Chunk[]): Promise<number>;
  /** The plan for a local day ('yyyy-MM-dd'); an empty plan when none is saved. */
  loadPlan(date: string): Promise<DayPlan>;
  /** Save a day's plan (cleaned: known fields only). An empty, unhandled plan removes the key. */
  savePlan(plan: DayPlan): Promise<void>;
}

/** In-memory KeyValue (tests, fallback). */
export function createMemoryKv(map: Map<string, string> = new Map()): KeyValue & { map: Map<string, string> } {
  return {
    map,
    getItem: async (k) => map.get(k) ?? null,
    setItem: async (k, v) => {
      map.set(k, v);
    },
    removeItem: async (k) => {
      map.delete(k);
    },
  };
}

/** Known settings only. A stuffed-in track title must not survive a load, a save, or the in-memory store. */
export function cleanSettings(raw: unknown): Settings {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    if (src[key] !== undefined) (out as unknown as Record<string, unknown>)[key] = src[key];
  }
  if (!isPowerProfile(out.powerProfile)) out.powerProfile = DEFAULT_SETTINGS.powerProfile;
  // Older saves: 'embed' was the screen model alone; 'hybrid' (screen model, then Ollama) is gone.
  if ((out.classifierMode as string) === 'embed') out.classifierMode = 'classifier';
  if (out.classifierMode !== 'vlm' && out.classifierMode !== 'classifier') out.classifierMode = DEFAULT_SETTINGS.classifierMode;
  // Rev 1 shipped qwen3-vl:4b. Move a saved copy of that default forward once; a later explicit choice stays.
  const savedRev = typeof src.modelDefaultRev === 'number' ? src.modelDefaultRev : 1;
  if (savedRev < MODEL_DEFAULT_REV && out.model === 'qwen3-vl:4b') out.model = DEFAULT_SETTINGS.model;
  out.modelDefaultRev = MODEL_DEFAULT_REV;
  // Core subjects are always on: an older save may have one turned off.
  out.disabledSubjects = Array.isArray(out.disabledSubjects)
    ? Array.from(new Set(out.disabledSubjects.filter((id): id is string => typeof id === 'string' && !isCoreSubject(id))))
    : [];
  if (!['off', '25/5', '50/10', 'custom', 'demo'].includes(out.pomodoroDefault)) out.pomodoroDefault = DEFAULT_SETTINGS.pomodoroDefault;
  out.pomodoroCustom = cleanCustom(out.pomodoroCustom);
  if (typeof out.pomodoroShowRemaining !== 'boolean') out.pomodoroShowRemaining = DEFAULT_SETTINGS.pomodoroShowRemaining;
  if (!isScreenLanguage(out.screenLanguage)) out.screenLanguage = DEFAULT_SETTINGS.screenLanguage;
  if (out.appearance !== 'system' && out.appearance !== 'light' && out.appearance !== 'dark') {
    out.appearance = DEFAULT_SETTINGS.appearance;
  }
  // Screenshots go to this URL, so only this machine is allowed.
  if (typeof out.ollamaUrl !== 'string' || !isLocalUrl(out.ollamaUrl)) out.ollamaUrl = DEFAULT_SETTINGS.ollamaUrl;
  out.ollamaUrl = out.ollamaUrl.trim();
  if (typeof out.onboardingStep !== 'string') out.onboardingStep = '';
  out.supabaseUrl = typeof out.supabaseUrl === 'string' ? out.supabaseUrl.trim() : '';
  // Saved as supabaseAnonKey before Supabase's publishable keys; a legacy anon key still works until it's retired.
  const savedKey = src.supabaseKey !== undefined ? src.supabaseKey : src.supabaseAnonKey;
  out.supabaseKey = typeof savedKey === 'string' ? savedKey.trim() : '';
  // A secret key bypasses row-level security; never keep one.
  if (supabaseKeyProblem(out.supabaseKey)) out.supabaseKey = '';
  // Saves from before the opt-in: someone who had entered their own server keeps Friends on.
  out.friendsEnabled = typeof src.friendsEnabled === 'boolean' ? src.friendsEnabled : !!(out.supabaseUrl && out.supabaseKey);
  return out;
}

/** Only the Chunk fields, so nothing else (e.g. a stray window title) is ever persisted. */
function cleanChunk(c: Chunk): Chunk {
  return {
    id: c.id,
    sessionId: c.sessionId,
    index: c.index,
    startedAt: c.startedAt,
    durationS: c.durationS,
    kind: c.kind,
    moduleId: c.moduleId,
    reason: c.reason,
    activity: c.activity,
    confidence: c.confidence,
    source: c.source,
    appName: c.appName,
  };
}

export function createDb(kv: KeyValue): Db {
  // Serialise read-modify-write operations so concurrent appends don't lose chunks.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };

  async function readJson<T>(key: string, fallback: T): Promise<T> {
    try {
      const raw = await kv.getItem(key);
      if (raw == null) return fallback;
      const v = JSON.parse(raw) as unknown;
      return (v ?? fallback) as T;
    } catch {
      return fallback;
    }
  }
  const writeJson = (key: string, v: unknown) => kv.setItem(key, JSON.stringify(v));
  const readArray = async <T>(key: string): Promise<T[]> => {
    const v = await readJson<unknown>(key, []);
    return Array.isArray(v) ? (v as T[]) : [];
  };
  const updateChunks = (cs: Chunk[]): Promise<number> =>
    serial(async () => {
      let stored = 0;
      for (const sessionId of new Set(cs.map((c) => c.sessionId))) {
        const key = KEYS.chunks(sessionId);
        const list = await readArray<Chunk>(key);
        const byId = new Map(cs.filter((c) => c.sessionId === sessionId).map((c) => [c.id, c]));
        let changed = 0;
        const next = list.map((x) => {
          const c = byId.get(x.id);
          if (!c) return x;
          changed += 1;
          return cleanChunk(c);
        });
        if (changed) await writeJson(key, next);
        stored += changed;
      }
      return stored;
    });

  return {
    loadModules: () => readArray<StudyModule>(KEYS.modules),
    saveModules: (m) => serial(() => writeJson(KEYS.modules, m)),

    async loadSettings() {
      return cleanSettings(await readJson<unknown>(KEYS.settings, {}));
    },
    saveSettings: (s) => serial(() => writeJson(KEYS.settings, cleanSettings(s))),

    listSessions: () => readArray<SessionSummary>(KEYS.sessions),
    saveSession: (s) =>
      serial(async () => {
        const list = (await readArray<SessionSummary>(KEYS.sessions)).filter((x) => x.id !== s.id);
        list.push(s);
        list.sort((a, b) => b.startedAt - a.startedAt);
        await writeJson(KEYS.sessions, list);
      }),
    deleteSession: (sessionId) =>
      serial(async () => {
        const list = (await readArray<SessionSummary>(KEYS.sessions)).filter((x) => x.id !== sessionId);
        await writeJson(KEYS.sessions, list);
        await kv.removeItem(KEYS.chunks(sessionId));
      }),

    appendChunk: (c) =>
      serial(async () => {
        const key = KEYS.chunks(c.sessionId);
        const list = (await readArray<Chunk>(key)).filter((x) => x.id !== c.id);
        list.push(cleanChunk(c));
        list.sort((a, b) => a.index - b.index);
        await writeJson(key, list);
      }),
    getChunks: (sessionId) => readArray<Chunk>(KEYS.chunks(sessionId)),
    updateChunk: async (c) => (await updateChunks([c])) > 0,
    updateChunks,

    async loadPlan(date) {
      return cleanPlan(await readJson<unknown>(KEYS.plan(date), {}), date);
    },
    savePlan: (plan) =>
      serial(async () => {
        const clean = cleanPlan(plan, plan.date);
        if (!clean.items.length && !clean.carryOverHandled) await kv.removeItem(KEYS.plan(clean.date));
        else await writeJson(KEYS.plan(clean.date), clean);
      }),
  };
}
