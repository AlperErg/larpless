/**
 * Settings → Screen language: what changes with the language most screens are in.
 *
 * - OCR reads the screen in that language (`OCR_LANGUAGE`, passed to FLScreenModel as `ocrLanguage`).
 * - Built-in subjects get that language's name and keywords (`localizeModules`), for the screen model's keyword
 *   vote and text embedding and for the vision LLM's module list. Names and ids stay English: they are what
 *   verdicts, saved chunks and the UI use.
 * - The screen model's text "not study" descriptions get that language's versions too (`localDistractions`).
 *
 * Every language uses the same multilingual text model, so adding one is data: a subjectKeywords.<lang>.ts file and
 * a row in LOCAL below (plus the ScreenLanguage type, cleanSettings and onboarding copy).
 *
 * Bench (scripts/embed_bench/bench.py --lang es, mirrored there): on 14 Spanish screens the app went from 7/14
 * (English OCR and keywords) to 13/14. Portuguese has no bench set yet. Pure: no React Native, no stores.
 */
import type { ScreenLanguage, StudyModule } from '../contracts/domain';
import { ENGLISH_COURSE_CODES, SUBJECT_KEYWORDS_ES, TEXT_DISTRACTIONS_ES } from './subjectKeywords.es';
import { SUBJECT_KEYWORDS_PT, TEXT_DISTRACTIONS_PT } from './subjectKeywords.pt';

/** A library subject's name and keywords in one screen language. */
export interface SubjectWords {
  name: string;
  keywords: string[];
}

type LocalLanguage = Exclude<ScreenLanguage, 'en'>;

/** Everything a non-English screen language adds. `english` is the language's English name, for the VLM prompt. */
export const LOCAL: Record<LocalLanguage, { english: string; subjects: Record<string, SubjectWords>; distractions: string[] }> = {
  es: { english: 'Spanish', subjects: SUBJECT_KEYWORDS_ES, distractions: TEXT_DISTRACTIONS_ES },
  pt: { english: 'Portuguese', subjects: SUBJECT_KEYWORDS_PT, distractions: TEXT_DISTRACTIONS_PT },
};

/** BCP-47 tag FLScreenModel hands to Apple Vision / Windows.Media.Ocr. Portuguese reads as Brazilian (Vision has only pt-BR). */
export const OCR_LANGUAGE: Record<ScreenLanguage, string> = { en: 'en-US', es: 'es-ES', pt: 'pt-BR' };

export const SCREEN_LANGUAGES: { value: ScreenLanguage; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Español' },
  { value: 'pt', label: 'Português' },
];

export function isScreenLanguage(value: unknown): value is ScreenLanguage {
  return SCREEN_LANGUAGES.some((l) => l.value === value);
}

/**
 * Library subjects with the language's words first (its name, then its keywords) and the English keywords after,
 * minus the English course codes: Spanish or Portuguese material still shows English jargon and tool names (DNA,
 * Python, PyTorch). The vision LLM's prompt keeps the first PROMPT_KEYWORDS_PER_SUBJECT keywords, so it sees the
 * local ones. User courses are left alone.
 */
export function localizeModules<T extends Pick<StudyModule, 'id' | 'name' | 'keywords'>>(modules: T[], language: ScreenLanguage): T[] {
  if (language === 'en') return modules;
  const subjects = LOCAL[language].subjects;
  return modules.map((m) => {
    const local = m.id.startsWith('lib_') ? subjects[m.name] : undefined;
    return local ? { ...m, keywords: [local.name, ...local.keywords, ...m.keywords.filter((k) => !ENGLISH_COURSE_CODES.has(k))] } : m;
  });
}

/** The language's own text "not study" descriptions, added to the English ones (none for English). */
export function localDistractions(language: ScreenLanguage): string[] {
  return language === 'en' ? [] : LOCAL[language].distractions;
}

/**
 * True when native code reports the OCR languages it can read and none is this screen language (Windows without the
 * language pack: Windows.Media.Ocr falls back to another language and the screen text comes out wrong).
 */
export function ocrLanguageMissing(ocrLanguages: readonly string[] | undefined, language: ScreenLanguage): boolean {
  if (!ocrLanguages) return false;
  return !ocrLanguages.some((tag) => tag.toLowerCase().split('-')[0] === language);
}

/** One line for the vision LLM's system prompt, or null for English. */
export function screenLanguageHint(language: ScreenLanguage | undefined): string | null {
  if (!language || language === 'en') return null;
  const name = LOCAL[language].english;
  return `Most screens are in ${name}: read ${name} text as normal, and use the ${name} keywords to pick the module. Always answer with the module names exactly as listed.`;
}
