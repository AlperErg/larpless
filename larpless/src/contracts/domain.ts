export type TagColor =
  | 'gray' | 'brown' | 'orange' | 'yellow' | 'green'
  | 'blue' | 'purple' | 'pink' | 'red';

export type SoundId = 'off' | 'white' | 'pink' | 'brown' | 'rain' | 'cafe';

/** `system` follows the display. Dark is the landing site's warm paper on near-black. */
export type Appearance = 'system' | 'light' | 'dark';

export interface StudyModule {
  id: string;          // stable, e.g. "mod_k3j9x"
  name: string;        // unique; also used as the VLM enum value, e.g. "Biology"
  color: TagColor;
  keywords: string[];  // prompt hints, e.g. ["mitosis", "cell", "BIO101"]
}

/** Fixed distraction categories for the VLM and rule fast path. Never free text. */
export const ACTIVITY_CATEGORIES = [
  'Social media',
  'Video',
  // After Video: normalizeActivityCategory matches substrings in this order, so "Music video" stays Video.
  'Music',
  'Gaming',
  'Shopping',
  'News',
  'Chatting',
  'Browsing',
  'Other',
] as const;

export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

export type ChunkKind = 'subject' | 'distracted' | 'away' | 'unknown';
export type DistractionReason = 'phone' | 'screen' | 'rule';
/** 'embed': the on-device screen model (FLScreenModel), before Ollama. */
export type ChunkSource = 'vlm' | 'rule' | 'cache' | 'webcam' | 'none' | 'user' | 'title' | 'embed';

export interface Chunk {
  id: string;
  sessionId: string;
  index: number;                      // 0-based within the session
  startedAt: number;                  // epoch ms
  durationS: number;                  // set by the power profile: 10, 15 or 30
  kind: ChunkKind;
  moduleId: string | null;            // non-null only when kind === 'subject'
  reason: DistractionReason | null;   // non-null only when kind === 'distracted'
  activity: string;                   // short text: "Reading cell division slides", "Instagram"
  confidence: number;                 // 0..1
  source: ChunkSource;
  appName: string | null;             // frontmost app; the window title is NEVER stored
}

/**
 * One line of the day's study plan (Today page, #88). Stored locally only. `text` is typed by the user,
 * never a window title.
 */
export interface PlanItem {
  id: string;                 // "pln_…"
  moduleId: string | null;    // subject; null for a plain to-do ("Finish problem set 3")
  text: string;               // optional note on a subject item, or the whole to-do
  targetS: number;            // target focus time; 0 for a plain to-do
  doneManually: boolean;      // ticked by hand (a subject item also ticks itself once its target is reached)
  order: number;              // 0-based position
}

export interface DayPlan {
  date: string;               // local calendar day, 'yyyy-MM-dd'
  items: PlanItem[];          // sorted by order
  /** The "carry over unfinished items" offer was taken or dismissed for this day. */
  carryOverHandled: boolean;
}

export interface BreakdownEntry {
  key: string;        // moduleId, or 'distracted'
  label: string;      // module name, or 'Distracted'
  color: TagColor;    // module colour; 'red' for distracted
  seconds: number;
  pct: number;        // 0..100 of (subject + distracted) seconds
}

export interface SessionSummary {
  id: string;
  startedAt: number;
  endedAt: number;
  totalS: number;      // running focus-phase time (excludes pauses and breaks)
  focusS: number;      // seconds in 'subject' chunks
  focusPct: number;    // 0..100 = subject / (all - away - unknown)
  breakdown: BreakdownEntry[];
  pomodoros: number;   // completed focus rounds
}

export interface ScreenVerdict {
  studying: boolean;
  moduleId: string | null;
  activity: string;
  confidence: number;
  source: 'vlm' | 'rule' | 'cache' | 'title' | 'embed';
}

export type Strictness = 1 | 2 | 5 | 10;              // minutes until the first notification
export type PowerProfile = 'eco' | 'medium' | 'high';
/**
 * Who reads the screen. 'vlm': the vision language model in Ollama, alone (the screen model is never used).
 * 'classifier': the on-device screen model alone; Ollama is never started or asked.
 */
export type ClassifierMode = 'vlm' | 'classifier';
/** The language most screens are in (Settings -> Screen language): sets the OCR language and adds that language's subject keywords. */
export type ScreenLanguage = 'en' | 'es' | 'pt';
export type PomodoroPreset = '25/5' | '50/10' | 'custom' | 'demo';
/** The user's own Pomodoro lengths, in whole minutes (used by the 'custom' preset). */
export interface PomodoroCustom {
  focusMin: number;
  breakMin: number;
}
export type PomodoroPhase = 'focus' | 'break' | 'longBreak';

export interface PomodoroState {
  enabled: boolean;
  preset: PomodoroPreset;
  phase: PomodoroPhase;
  round: number;              // 1-based current focus round
  roundsBeforeLong: number;   // 4
  phaseEndsAtMs: number;      // epoch ms; never count ticks
  completed: number;          // finished focus rounds
  /** Only for the 'custom' preset: the lengths captured when it started, so a later settings edit can't move a running phase. */
  custom?: PomodoroCustom;
  /** Set only while the session is paused: the phase time left, frozen. Resume moves phaseEndsAtMs and clears it. */
  pausedRemainingMs?: number;
}

export interface Settings {
  model: string;                        // 'qwen3-vl:2b'
  /** Which default model this save has already accepted. Missing means the qwen3-vl:4b default. */
  modelDefaultRev: number;
  ollamaUrl: string;                    // 'http://127.0.0.1:11434'
  strictness: Strictness;
  /** How often the screen is read. A session may step down from this; that step is not saved. */
  powerProfile: PowerProfile;
  /** Ollama's vision LLM or the on-device screen model. Ignored (always 'vlm') where the screen model is unsupported. */
  classifierMode: ClassifierMode;
  /** The language most screens are in: OCR language, subject keywords and the text model's language. */
  screenLanguage: ScreenLanguage;
  demoFast: boolean;                   // shorter alerts; check rate comes from powerProfile
  webcamEnabled: boolean;
  /** System now-playing strip on the floating panel. The track title is never stored. */
  nowPlayingEnabled: boolean;
  soundsEnabled: boolean;               // chimes + notification sound
  defaultSound: SoundId;
  volume: number;                       // 0..1
  pomodoroDefault: PomodoroPreset | 'off';
  /** Study and break lengths for the 'custom' Pomodoro preset. */
  pomodoroCustom: PomodoroCustom;
  /** Default for new sessions: show the Pomodoro phase's time left (text and ring). The panel can flip it per session. */
  pomodoroShowRemaining: boolean;
  /** Ids of subjects (built-in or own courses) the classifier may not pick. New subjects start on. */
  disabledSubjects: string[];
  onboarded: boolean;
  /** The onboarding step to reopen at after a relaunch (Screen Recording needs one). Empty starts at the first. */
  onboardingStep: string;
  appearance: Appearance;
  /** Friends is opt-in: while off, no Supabase client is created and nothing reaches any server. */
  friendsEnabled: boolean;
  /** "Use your own server": a Supabase project URL. Empty (with the key) uses the LarpLess server. */
  supabaseUrl: string;
  /** "Use your own server": that project's publishable key (or a legacy anon key). Empty (with the URL) uses the LarpLess server. */
  supabaseKey: string;
}
