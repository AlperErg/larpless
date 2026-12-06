/**
 * Onboarding (D5): Your PC → Language → Your subjects → Your courses → Permissions → Ollama → AI model → Home.
 * Full-window (no sidebar). Steps 3 and 4 install, open and fill Ollama without the terminal.
 *
 * It starts with "Your PC" / "Your Mac", which picks the screen reader (`classifierMode`): the vision LLM keeps
 * the Ollama steps; the on-device classifier replaces them with its own download.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Animated, Easing, Linking, StyleSheet, View } from 'react-native';
import { config } from '../../config';
import type { ClassifierMode, ScreenLanguage, TagColor } from '../../contracts/domain';
import type { PermissionKind, PermissionStatus } from '../../contracts/native';
import { recommendClassifierMode } from '../../core/hardware';
import type { Recommendation } from '../../core/hardware';
import { isLocalUrl } from '../../core/ollamaHost';
import { native } from '../../native';
import { useAppStore } from '../../store/appStore';
import { useNavStore } from '../../store/navStore';
import { useOllamaStore } from '../../store/ollamaStore';
import { SCREEN_MODEL_BYTES } from '../../core/screenModel';
import { useScreenModelStore } from '../../store/screenModelStore';
import { useSessionStore } from '../../store/sessionStore';
import { Button, Callout, CodeBlock, EditableTable, Icon, MacPressable, ModelDownload, Muted, ScreenModelDownload, SubjectLibrary, PageHeader, Strong, Tag, Text } from '../components';
import type { IconName } from '../components';
import { PageBody, PageScroll } from '../layout/Page';
import { formatBytes } from '../lib/format';
import { CLASSIFIER_OPTIONS } from '../lib/labels';
import { courseNameProblem, draftsFromModules, modulesFromDrafts } from '../lib/modules';
import type { ModuleDraft } from '../lib/modules';
import { colors, motion, radius, space, tag, themed } from '../theme';
import { ANIMATE, DEVICE, IS_WINDOWS, MotionView, OLLAMA_DOWNLOAD_URL } from '../platform';
import { SCREEN_LANGUAGES } from '../../core/screenLanguage';
import { CORE_SUBJECT_NAMES, isCoreSubject, LIBRARY_MODULES } from '../../core/subjectLibrary';

export type OnboardingStep = 'pc' | 'language' | 'subjects' | 'modules' | 'permissions' | 'ollama' | 'model' | 'classifier';

const STEP_LABEL: Record<OnboardingStep, string> = {
  pc: `Your ${DEVICE}`,
  language: 'Language',
  subjects: 'Your subjects',
  modules: 'Your courses',
  permissions: 'Permissions',
  ollama: 'Ollama',
  model: 'AI model',
  classifier: 'Classifier',
};

/** The steps for the chosen screen reader. */
export function onboardingSteps(mode: ClassifierMode): OnboardingStep[] {
  return ['pc', 'language', 'subjects', 'modules', 'permissions', ...(mode === 'classifier' ? (['classifier'] as const) : (['ollama', 'model'] as const))];
}

export function OnboardingPage() {
  const mode = useAppStore((s) => s.settings.classifierMode);
  const steps = onboardingSteps(mode);
  // Reopen at the saved step: granting Screen Recording relaunches the app mid-onboarding.
  const [step, setStep] = useState(() => Math.max(0, steps.indexOf(useAppStore.getState().settings.onboardingStep as OnboardingStep)));
  const current = steps[Math.min(step, steps.length - 1)];
  useEffect(() => {
    if (useAppStore.getState().settings.onboardingStep === current) return;
    useAppStore
      .getState()
      .updateSettings({ onboardingStep: current })
      .catch(() => {});
  }, [current]);
  const next = () => setStep((i) => i + 1);
  const back = () => setStep((i) => Math.max(0, i - 1));
  // The PC step was answered (here, or before a relaunch past it): going back shows that pick, not the
  // hardware recommendation, so Continue doesn't silently switch the mode.
  const [pcAnswered, setPcAnswered] = useState(() => {
    const saved = useAppStore.getState().settings.onboardingStep;
    return saved !== '' && saved !== 'pc';
  });
  const fade = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!ANIMATE) return undefined;
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: motion.base, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
    return () => fade.stopAnimation();
  }, [step, fade]);
  const translateY = useMemo(() => fade.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }), [fade]);

  const finish = () => {
    useAppStore
      .getState()
      .updateSettings({ onboarded: true, onboardingStep: '' })
      .catch(() => {});
    useNavStore.getState().go('home');
  };

  return (
    <PageScroll
      testID="page-onboarding"
      header={<PageHeader icon="hand" title="Welcome to LarpLess" subtitle={<Text muted>{`Strava for studying. Everything is analysed on this ${DEVICE}.`}</Text>} />}>
      <PageBody>
        <Progress steps={steps} current={current} />
        <MotionView style={ANIMATE ? { opacity: fade, transform: [{ translateY }] } : undefined}>
          {current === 'pc' ? (
            <PcStep
              answered={pcAnswered}
              onNext={() => {
                setPcAnswered(true);
                next();
              }}
            />
          ) : null}
          {current === 'language' ? <LanguageStep onBack={back} onNext={next} /> : null}
          {current === 'subjects' ? <SubjectsStep onBack={back} onNext={next} /> : null}
          {current === 'modules' ? <ModulesStep onBack={back} onNext={next} /> : null}
          {current === 'permissions' ? <PermissionsStep onBack={back} onNext={next} /> : null}
          {current === 'ollama' ? <OllamaStep onBack={back} onNext={next} /> : null}
          {current === 'model' ? <ModelStep onBack={back} onFinish={finish} /> : null}
          {current === 'classifier' ? <ClassifierStep onBack={back} onFinish={finish} /> : null}
        </MotionView>
        {config.SHOW_DEV_TOOLS ? (
          <View style={styles.devRow}>
            <Button testID="onboarding-skip" title="Skip onboarding (dev)" variant="ghost" onPress={finish} />
            <Button title="Dev tools" variant="ghost" onPress={() => useNavStore.getState().go('dev')} />
          </View>
        ) : null}
      </PageBody>
    </PageScroll>
  );
}

function Progress({ steps, current }: { steps: OnboardingStep[]; current: OnboardingStep }) {
  const at = steps.indexOf(current);
  return (
    <View testID="onboarding-progress" style={styles.progress}>
      {steps.map((id, i) => (
        <View key={id} style={styles.progressItem}>
          <View style={[styles.progressBar, { backgroundColor: i <= at ? colors.accent : colors.border }]} />
          <Text variant="small" weight={i === at ? 'semibold' : 'regular'} color={i === at ? colors.text : colors.muted}>
            {`${i + 1}. ${STEP_LABEL[id]}`}
          </Text>
        </View>
      ))}
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Your PC / Your Mac (which model reads the screen)                   */
/* ------------------------------------------------------------------ */

const MODE_LABEL = Object.fromEntries(CLASSIFIER_OPTIONS.map((o) => [o.value, o.label])) as Record<ClassifierMode, string>;

/** `answered`: the user already confirmed this step, so their saved mode is selected instead of the recommendation. */
function PcStep({ answered, onNext }: { answered: boolean; onNext: () => void }) {
  const saved = useAppStore((s) => s.settings.classifierMode);
  const model = useAppStore((s) => s.settings.model);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const refresh = useScreenModelStore((s) => s.refresh);
  // A build without FLScreenModel reports unsupported: only the vision LLM can work there.
  const unsupported = useScreenModelStore((s) => s.status?.supported === false);
  const [choice, setChoice] = useState<ClassifierMode | null>(() => (answered ? saved : null));
  // Read this computer's memory and chip (GPU on Windows) to preselect a card; the user can still pick the other.
  const [hint, setHint] = useState<Recommendation | null>(null);
  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);
  useEffect(() => {
    let alive = true;
    native.appShell
      .hardware()
      .then(
        (hw) => recommendClassifierMode(hw, IS_WINDOWS),
        () => recommendClassifierMode(null, IS_WINDOWS),
      )
      .then((r) => {
        if (alive) setHint(r);
      });
    return () => {
      alive = false;
    };
  }, []);
  // Without hardware info there's no preselection: "if you're not sure" stays on the classifier.
  const recommended = hint?.summary ? (hint.mode === 'classifier' && unsupported ? 'vlm' : hint.mode) : null;
  const picked = choice ?? recommended;
  const badgeFor = (mode: ClassifierMode) =>
    recommended ? (recommended === mode ? `Recommended for this ${DEVICE}` : undefined) : mode === 'classifier' ? 'Recommended if you’re not sure' : undefined;
  const size = config.MODEL_SIZES[model];

  return (
    <View testID="onboarding-pc">
      <Text variant="h2" style={styles.h}>
        {`How powerful is this ${DEVICE}?`}
      </Text>
      <Text muted style={styles.lead}>
        {`LarpLess reads your screen with one of two AI models. Both run entirely on this ${DEVICE}, and nothing is sent anywhere. Pick the one that fits your hardware; you can switch any time in Settings → Local AI.`}
      </Text>
      {recommended && hint?.summary ? (
        <Text testID="onboarding-pc-hardware" variant="small" muted style={styles.lead}>
          {`This ${DEVICE}: ${hint.summary}.`}
        </Text>
      ) : null}
      <ChoiceCard
        testID="onboarding-pc-classifier"
        icon="zap"
        title={IS_WINDOWS ? 'An everyday laptop or PC' : 'An Intel or base M1–M3 Mac, or one with 8 GB'}
        model={MODE_LABEL.classifier}
        badge={badgeFor('classifier')}
        selected={picked === 'classifier'}
        disabled={unsupported}
        onPress={() => setChoice('classifier')}>
        {unsupported
          ? 'Not available in this build of LarpLess.'
          : `A small classifier built into LarpLess. It recognises the subject from what’s on screen in under a second, on any ${DEVICE}, with no other app to install. One download of about ${formatBytes(SCREEN_MODEL_BYTES)}. Screens it isn’t sure about count as unknown.`}
      </ChoiceCard>
      <ChoiceCard
        testID="onboarding-pc-vlm"
        icon="bot"
        title={IS_WINDOWS ? 'A powerful PC with a graphics card' : 'An M4 or newer, or a Pro, Max or Ultra chip, with 16 GB or more'}
        model={MODE_LABEL.vlm}
        badge={badgeFor('vlm')}
        selected={picked === 'vlm'}
        onPress={() => setChoice('vlm')}>
        {`A vision language model looks at each screenshot and understands it the way a person would, so it copes best with unusual screens. It runs in Ollama, a free app, and the model is ${
          size ? `a ${size} download` : 'a one-time download'
        }. ${
          IS_WINDOWS
            ? 'A check takes a few seconds with a dedicated GPU or a recent fast integrated one; without one it can take 30 s or more and use several GB of memory.'
            : 'A check takes a few seconds on Apple silicon; on an M1 Mac it can take around 20 seconds. It also requires at least 16 GB of memory.'
        }`}
      </ChoiceCard>
      <View style={styles.actions}>
        <Button
          testID="onboarding-next"
          title="Continue"
          variant="primary"
          disabled={!picked}
          onPress={() => {
            if (!picked) return;
            if (picked !== saved) updateSettings({ classifierMode: picked }).catch(() => {});
            onNext();
          }}
        />
      </View>
    </View>
  );
}

function ChoiceCard({
  testID,
  icon,
  title,
  model,
  badge,
  selected,
  disabled,
  onPress,
  children,
}: {
  testID: string;
  icon: IconName;
  title: string;
  model?: string;
  badge?: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
  children: string;
}) {
  return (
    <MacPressable
      testID={testID}
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.permRow, styles.choice, selected && styles.choiceSelected, disabled && styles.choiceDisabled]}>
      <View style={styles.permMain}>
        <View style={styles.permIcon}>
          <Icon name={icon} size={18} color={selected ? colors.accent : colors.text} />
        </View>
        <View style={styles.flex}>
          <View style={styles.permTitleRow}>
            <Text weight="semibold">{title}</Text>
            {badge && !disabled ? <Tag label={badge} color="green" style={styles.gapLeftSm} /> : null}
          </View>
          {model ? (
            <Text variant="small" weight="medium" style={styles.choiceModel}>
              {`Uses: ${model}`}
            </Text>
          ) : null}
          <Text variant="small">{children}</Text>
        </View>
        <Icon name={selected ? 'check' : 'circle'} size={16} color={selected ? colors.accent : colors.faint} />
      </View>
    </MacPressable>
  );
}

/* ------------------------------------------------------------------ */
/* 1. Modules                                                          */
/* ------------------------------------------------------------------ */

function ModulesStep({ onBack, onNext }: { onBack?: () => void; onNext: () => void }) {
  const stored = useAppStore((s) => s.modules);
  const saveModules = useAppStore((s) => s.saveModules);
  const [drafts, setDrafts] = useState<ModuleDraft[]>(() => draftsFromModules(stored));
  const mods = modulesFromDrafts(drafts);
  const problem = courseNameProblem(drafts);

  return (
    <View testID="onboarding-modules">
      <Text variant="h2" style={styles.h}>
        Your own courses (optional)
      </Text>
      <Text muted style={styles.lead}>
        For sharper labels, add your own courses with words only they use: course codes, topics, lecturer names.
      </Text>
      <EditableTable rows={drafts} onChange={setDrafts} />
      {problem ? (
        <Text testID="onboarding-name-problem" variant="small" color={tag.red.text} style={styles.warn}>
          {problem}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {onBack ? <Button title="Back" variant="ghost" onPress={onBack} /> : null}
        <Button
          testID="onboarding-next"
          title={mods.length ? 'Continue' : 'Skip for now'}
          variant="primary"
          onPress={() => {
            if (mods.length || stored.length) saveModules(mods).catch(() => {});
            onNext();
          }}
          style={onBack ? styles.gapLeft : undefined}
        />
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Screen language                                                     */
/* ------------------------------------------------------------------ */

/** The system locale's language when it's one LarpLess reads, else English. */
export function localeScreenLanguage(): ScreenLanguage {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase();
    const lang = locale.split(/[-_]/)[0];
    return lang === 'es' || lang === 'pt' ? lang : 'en';
  } catch {
    return 'en';
  }
}

const LANGUAGE_COPY: Record<ScreenLanguage, string> = {
  en: 'Reads English text on screen, with English subject keywords.',
  es: 'Lee el texto de la pantalla en español, con palabras clave en español (y los términos en inglés que suelen aparecer en clase).',
  pt: 'Lê o texto da tela em português, com palavras-chave em português (e os termos em inglês que costumam aparecer nas aulas).',
};

function LanguageStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const saved = useAppStore((s) => s.settings.screenLanguage);
  const updateSettings = useAppStore((s) => s.updateSettings);
  // Preselect the system language until the user has picked something other than the default.
  const [picked, setPicked] = useState<ScreenLanguage>(() => (saved === 'en' ? localeScreenLanguage() : saved));
  return (
    <View testID="onboarding-language">
      <Text variant="h2" style={styles.h}>
        What language are your screens in?
      </Text>
      <Text muted style={styles.lead}>
        LarpLess reads the text on your screen to tell subjects apart. Pick the language most of your study material is
        in; you can change it any time in Settings → Local AI.
      </Text>
      {SCREEN_LANGUAGES.map((l) => (
        <ChoiceCard
          key={l.value}
          testID={`onboarding-language-${l.value}`}
          icon="languages"
          title={l.label}
          selected={picked === l.value}
          onPress={() => setPicked(l.value)}>
          {LANGUAGE_COPY[l.value]}
        </ChoiceCard>
      ))}
      <View style={styles.actions}>
        <Button title="Back" variant="ghost" onPress={onBack} />
        <Button
          testID="onboarding-next"
          title="Continue"
          variant="primary"
          onPress={() => {
            if (picked !== saved) updateSettings({ screenLanguage: picked }).catch(() => {});
            onNext();
          }}
          style={styles.gapLeft}
        />
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* Your subjects                                                       */
/* ------------------------------------------------------------------ */

/**
 * "Which subjects do you study?": tap any number of library subjects. Core subjects are always on; every other
 * subject left unpicked is turned off (`disabledSubjects`), so the classifier compares fewer candidates (a Maths or
 * Computing subject that's off still counts as Maths or Programming). Picking none keeps everything on.
 */
function SubjectsStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const disabled = useAppStore((s) => s.settings.disabledSubjects);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const optional = useMemo(() => LIBRARY_MODULES.filter((m) => !isCoreSubject(m.id)).map((m) => m.id), []);
  // Coming back (or after a relaunch): what's on now, unless that's everything (nothing picked yet).
  const [picked, setPicked] = useState<Set<string>>(() =>
    disabled.length ? new Set(optional.filter((id) => !disabled.includes(id))) : new Set(),
  );
  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const off = optional.filter((id) => !picked.has(id));
  return (
    <View testID="onboarding-subjects">
      <Text variant="h2" style={styles.h}>
        Which subjects do you study?
      </Text>
      <Text muted style={styles.lead}>
        Pick as many as you like. LarpLess then only chooses between these and the outlined core subjects, which makes
        its labels more accurate. You can change them any time on the Subjects page.
      </Text>
      <Text variant="small" testID="onboarding-subjects-count" style={styles.presets}>
        {picked.size ? `${picked.size} picked, plus ${CORE_SUBJECT_NAMES.length} core subjects` : 'Nothing picked yet: every subject stays on'}
      </Text>
      <SubjectLibrary testID="onboarding-library" disabled={off} onToggle={toggle} />
      <View style={styles.actions}>
        <Button title="Back" variant="ghost" onPress={onBack} />
        <Button
          testID="onboarding-next"
          title={picked.size ? 'Continue' : 'Skip: detect every subject'}
          variant="primary"
          onPress={() => {
            updateSettings({ disabledSubjects: picked.size ? off : [] }).catch(() => {});
            onNext();
          }}
          style={styles.gapLeft}
        />
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* 2. Permissions                                                      */
/* ------------------------------------------------------------------ */

type NotifStatus = 'granted' | 'denied' | 'notDetermined';

const STATUS_TAG: Record<PermissionStatus, { label: string; color: TagColor }> = {
  granted: { label: 'Allowed', color: 'green' },
  denied: { label: 'Denied', color: 'red' },
  notDetermined: { label: 'Not asked', color: 'gray' },
};

function PermissionsStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const [perm, setPerm] = useState<Record<PermissionKind, PermissionStatus> | null>(null);
  const [notif, setNotif] = useState<NotifStatus | null>(null);
  const [screenRequested, setScreenRequested] = useState(false);

  // Poll every 2 s while this step is open (grants happen in System Settings).
  useEffect(() => {
    let alive = true;
    const poll = () => {
      native.permissions
        .status()
        .then((s) => {
          if (alive) setPerm(s);
        })
        .catch(() => {});
      native.notifications
        .status()
        .then((s) => {
          if (alive) setNotif(s);
        })
        .catch(() => {});
    };
    poll();
    const id = setInterval(poll, 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const request = (kind: PermissionKind) => {
    if (kind === 'screen') setScreenRequested(true);
    native.permissions
      .request(kind)
      .then((s) => setPerm((p) => (p ? { ...p, [kind]: s } : p)))
      .catch(() => {});
  };

  return (
    <View testID="onboarding-permissions">
      <Text variant="h2" style={styles.h}>
        Let LarpLess see what you see
      </Text>
      <Text muted style={styles.lead}>
        Frames stay in memory and are never saved. During breaks and while you're away, nothing is captured.
      </Text>

      {IS_WINDOWS ? null : (
      <PermRow
        id="screen"
        icon="monitor"
        title="Screen Recording"
        body="Reads the frontmost window to tell study from distraction."
        status={perm?.screen ?? null}
        onAllow={() => request('screen')}
        onSettings={() => native.permissions.openSettings('screen').catch(() => {})}
        extra={
          perm?.screen !== 'granted' || screenRequested ? (
            <View style={styles.relaunch}>
              <Text variant="small" style={styles.flex}>
                macOS only applies Screen Recording after LarpLess relaunches.
              </Text>
              <Button testID="relaunch" title="Relaunch" variant="secondary" onPress={() => native.permissions.relaunch().catch(() => {})} />
            </View>
          ) : null
        }
      />
      )}
      <PermRow
        id="camera"
        icon="camera"
        title="Camera"
        body="Notices when you step away or pick up your phone. Optional."
        status={perm?.camera ?? null}
        onAllow={() => request('camera')}
        onSettings={() => native.permissions.openSettings('camera').catch(() => {})}
      />
      <PermRow
        id="notifications"
        icon="bell"
        title="Notifications"
        body="A gentle nudge when you drift off for a minute or more."
        status={notif}
        // Windows has no consent prompt (toasts are on unless turned off in Settings), so Allow opens Settings there.
        onAllow={() =>
          IS_WINDOWS
            ? native.notifications.openSettings().catch(() => {})
            : native.notifications
                .requestPermission()
                .then(setNotif)
                .catch(() => {})
        }
        // Once denied, macOS won't ask again: it can only be changed in System Settings.
        onSettings={!IS_WINDOWS && notif === 'denied' ? () => native.notifications.openSettings().catch(() => {}) : undefined}
      />

      <View style={styles.actions}>
        <Button title="Back" variant="ghost" onPress={onBack} />
        <Button testID="onboarding-next" title="Continue" variant="primary" onPress={onNext} style={styles.gapLeft} />
      </View>
    </View>
  );
}

function PermRow({
  id,
  icon,
  title,
  body,
  status,
  onAllow,
  onSettings,
  extra,
}: {
  id: string;
  icon: IconName;
  title: string;
  body: string;
  status: PermissionStatus | null;
  onAllow: () => void;
  onSettings?: () => void;
  extra?: ReactNode;
}) {
  const t = status ? STATUS_TAG[status] : { label: 'Checking…', color: 'gray' as TagColor };
  return (
    <View testID={`perm-${id}`} style={styles.permRow}>
      <View style={styles.permMain}>
        <View style={styles.permIcon}>
          <Icon name={icon} size={18} color={colors.text} />
        </View>
        <View style={styles.flex}>
          <View style={styles.permTitleRow}>
            <Text weight="semibold">{title}</Text>
            <Tag testID={`perm-${id}-status`} label={t.label} color={t.color} style={styles.gapLeftSm} />
          </View>
          <Text variant="small">{body}</Text>
        </View>
        {status !== 'granted' ? (
          <View style={styles.permButtons}>
            <Button title="Allow" variant="secondary" onPress={onAllow} />
            {onSettings ? <Button title="Open Settings" variant="ghost" onPress={onSettings} style={styles.gapLeftSm} /> : null}
          </View>
        ) : null}
      </View>
      {extra}
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* 3. Ollama                                                           */
/* ------------------------------------------------------------------ */

/** Poll Ollama's host info and health every 2 s while a step is open: installs and launches happen outside. */
function useOllamaPolling() {
  const refreshHost = useOllamaStore((s) => s.refreshHost);
  const refreshOllama = useSessionStore((s) => s.refreshOllama);
  useEffect(() => {
    const poll = () => {
      refreshHost().catch(() => {});
      refreshOllama().catch(() => {});
    };
    poll();
    const id = setInterval(poll, 2000);
    return () => clearInterval(id);
  }, [refreshHost, refreshOllama]);
}

function OllamaStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  useOllamaPolling();
  const host = useOllamaStore((s) => s.host);
  const starting = useOllamaStore((s) => s.starting);
  const prepared = useOllamaStore((s) => s.prepared);
  const prepare = useOllamaStore((s) => s.prepare);
  const status = useSessionStore((s) => s.ollama.status);
  const url = useAppStore((s) => s.settings.ollamaUrl);

  const local = isLocalUrl(url);
  const running = status === 'ok' || status === 'modelMissing';
  const installed = running || !!host?.appInstalled || !!host?.cliInstalled;
  const open = () => {
    prepare({ launch: true }).catch(() => {});
  };

  let t: { label: string; color: TagColor };
  let body: string;
  if (running) {
    t = { label: 'Running', color: 'green' };
    body = local ? `Running on this ${DEVICE}.` : `Running at ${url}.`;
  } else if (starting) {
    t = { label: 'Starting…', color: 'blue' };
    body = 'Opening Ollama in the background.';
  } else if (local ? !host : status === 'unknown') {
    t = { label: 'Checking…', color: 'gray' };
    body = 'Looking for Ollama.';
  } else if (!local) {
    t = { label: 'Not reachable', color: 'red' };
    body = `Nothing answers at ${url}. Check the address in Settings.`;
  } else if (installed) {
    t = { label: 'Not running', color: 'orange' };
    body = host?.appInstalled ? 'Installed. LarpLess opens it in the background.' : 'Installed. Start it in Terminal:';
  } else {
    t = { label: 'Not installed', color: 'gray' };
    body = IS_WINDOWS
      ? 'Free, and needs no account. Install Ollama, then come back; this page notices when it’s there.'
      : 'Free, and needs no account. Open the downloaded Ollama.dmg and drag Ollama into Applications; this page notices when it’s there.';
  }

  return (
    <View testID="onboarding-ollama">
      <Text variant="h2" style={styles.h}>
        Install Ollama
      </Text>
      <Text muted style={styles.lead}>
        {`LarpLess reads your screen with a vision model that runs in Ollama, a free app for local AI. Nothing leaves your ${DEVICE}.`}
      </Text>

      <View testID="ollama-host" style={styles.permRow}>
        <View style={styles.permMain}>
          <View style={styles.permIcon}>
            <Icon name="bot" size={18} color={colors.text} />
          </View>
          <View style={styles.flex}>
            <View style={styles.permTitleRow}>
              <Text weight="semibold">Ollama</Text>
              <Tag testID="ollama-host-status" label={t.label} color={t.color} style={styles.gapLeftSm} />
            </View>
            <Text variant="small">{body}</Text>
          </View>
          {local && !running && !starting && !installed && host ? (
            <Button
              testID="ollama-download"
              title="Download Ollama"
              icon="download"
              variant="secondary"
              onPress={() => {
                Linking.openURL(OLLAMA_DOWNLOAD_URL).catch(() => {});
              }}
              style={styles.gapLeft}
            />
          ) : null}
          {local && !running && !starting && host?.appInstalled ? (
            <Button testID="ollama-open" title="Open Ollama" variant="secondary" onPress={open} style={styles.gapLeft} />
          ) : null}
        </View>
        {local && !running && !starting && installed && !host?.appInstalled ? (
          <CodeBlock code="LLAMA_ARG_CACHE_RAM=0 ollama serve" style={styles.permExtra} />
        ) : null}
        {prepared === 'failed' && !running && !starting ? (
          <Text testID="ollama-open-failed" variant="small" color={tag.red.text} style={styles.permExtra}>
            Ollama didn’t start. Try opening it from Applications.
          </Text>
        ) : null}
        {running && local ? <MemoryNote /> : null}
      </View>

      <View style={styles.actions}>
        <Button title="Back" variant="ghost" onPress={onBack} />
        <Button testID="onboarding-next" title="Continue" variant="primary" onPress={onNext} style={styles.gapLeft} />
      </View>
    </View>
  );
}

/** Whether Ollama runs with llama.cpp's 8 GB prompt cache, and the fix when it does. */
function MemoryNote() {
  const host = useOllamaStore((s) => s.host);
  const starting = useOllamaStore((s) => s.starting);
  const prepare = useOllamaStore((s) => s.prepare);
  if (host?.promptCache === 'off') {
    return (
      <View testID="ollama-memory" style={[styles.permExtra, styles.memoryOn]}>
        <Icon name="check" size={14} color={colors.muted} />
        <Text variant="small">Memory saver on: Ollama runs without its 8 GB prompt cache.</Text>
      </View>
    );
  }
  if (host?.promptCache !== 'default') return null;
  if (host.server !== 'app') {
    return (
      <View testID="ollama-memory" style={styles.permExtra}>
        <Text variant="small">
          Ollama keeps up to 8 GB of RAM in a prompt cache LarpLess never reuses. To turn it off, start Ollama with:
        </Text>
        <CodeBlock code="LLAMA_ARG_CACHE_RAM=0 ollama serve" style={styles.codeGap} />
      </View>
    );
  }
  return (
    <View testID="ollama-memory" style={[styles.relaunch, styles.permExtra]}>
      <Text variant="small" style={styles.flex}>
        Ollama keeps up to 8 GB of RAM in a prompt cache LarpLess never reuses. LarpLess restarts it without one
        when no model is loaded.
      </Text>
      <Button
        testID="ollama-restart"
        title={starting ? 'Restarting…' : 'Restart now'}
        variant="secondary"
        disabled={starting}
        onPress={() => {
          prepare({ launch: true, force: true }).catch(() => {});
        }}
      />
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* 4. AI model                                                         */
/* ------------------------------------------------------------------ */

function ModelStep({ onBack, onFinish }: { onBack: () => void; onFinish: () => void }) {
  useOllamaPolling();
  const ollama = useSessionStore((s) => s.ollama);
  const model = useAppStore((s) => s.settings.model);
  const pulling = useOllamaStore((s) => s.pull.status === 'pulling');

  const ok = ollama.status === 'ok';
  const name = ollama.model || model;
  const size = config.MODEL_SIZES[name];
  return (
    <View testID="onboarding-model">
      <Text variant="h2" style={styles.h}>
        Download the AI model
      </Text>
      <Text muted style={styles.lead}>
        {`${name} looks at your screen to tell study from distraction. It’s a one-time download${
          size ? ` of about ${size}` : ''
        }, and it runs entirely on this ${DEVICE}.`}
      </Text>
      {ok ? (
        <Callout testID="ollama-ready" icon="check" tone="green">
          <Text>
            <Strong>{name}</Strong> is ready. Everything stays on this {DEVICE}.
          </Text>
        </Callout>
      ) : ollama.status === 'modelMissing' || pulling ? (
        <ModelDownload testID="ollama-pull" />
      ) : ollama.status === 'down' ? (
        <Callout testID="ollama-down" icon="alert" tone="red">
          <Text>Ollama isn’t running, so the model can’t download yet. Go back a step to start it.</Text>
        </Callout>
      ) : (
        <Text variant="small">Checking Ollama…</Text>
      )}
      {!ok ? (
        <Text variant="small" style={styles.later}>
          <Muted>You can finish now and download it later from Settings; demo mode works offline.</Muted>
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button title="Back" variant="ghost" onPress={onBack} />
        <Button testID="onboarding-finish" title={ok ? 'Finish' : 'Finish anyway'} variant="primary" onPress={onFinish} style={styles.gapLeft} />
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/* The on-device classifier (instead of Ollama + AI model)             */
/* ------------------------------------------------------------------ */

function ClassifierStep({ onBack, onFinish }: { onBack: () => void; onFinish: () => void }) {
  const installed = useScreenModelStore((s) => s.status?.installed === true);
  return (
    <View testID="onboarding-classifier">
      <Text variant="h2" style={styles.h}>
        Download the on-device classifier
      </Text>
      <Text muted style={styles.lead}>
        {`It looks at your screen to tell study from distraction and which subject it is. It’s a one-time download of about ${formatBytes(
          SCREEN_MODEL_BYTES,
        )}, and it runs entirely on this ${DEVICE}.`}
      </Text>
      <ScreenModelDownload testID="onboarding-screen-model" />
      {!installed ? (
        <Text variant="small" style={styles.later}>
          <Muted>
            You can finish now and download it later from Settings → Local AI; until then screen checks count as unknown.
            Demo mode works without it.
          </Muted>
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button title="Back" variant="ghost" onPress={onBack} />
        <Button
          testID="onboarding-finish"
          title={installed ? 'Finish' : 'Finish anyway'}
          variant="primary"
          onPress={onFinish}
          style={styles.gapLeft}
        />
      </View>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  presets: { marginTop: space.lg },
  choice: { borderWidth: 1 },
  choiceSelected: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  choiceDisabled: { opacity: 0.5 },
  choiceModel: { color: colors.muted, marginBottom: 2 },
  progress: { flexDirection: 'row', marginBottom: space.xl },
  progressItem: { flex: 1, marginRight: space.sm },
  progressBar: { height: 3, borderRadius: 2, marginBottom: space.xs + 2 },
  h: { marginBottom: space.xs },
  lead: { marginBottom: space.lg },
  warn: { marginTop: space.sm },
  actions: { flexDirection: 'row', alignItems: 'center', marginTop: space.xl },
  later: { marginTop: space.lg },
  gapLeft: { marginLeft: space.md },
  gapLeftSm: { marginLeft: space.sm },
  flex: { flex: 1 },
  devRow: { flexDirection: 'row', marginTop: space.xxxl, opacity: 0.7 },
  permRow: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radius,
    padding: space.md,
    marginBottom: space.sm,
  },
  permMain: { flexDirection: 'row', alignItems: 'center' },
  permIcon: { width: 28, marginRight: space.md, alignItems: 'center' },
  permTitleRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 2 },
  permButtons: { flexDirection: 'row', marginLeft: space.md },
  relaunch: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: space.sm,
    paddingTop: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  permExtra: { marginTop: space.sm },
  memoryOn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  codeGap: { marginTop: space.xs },
  stepLabel: { marginTop: space.lg, marginBottom: space.xs },
}));
