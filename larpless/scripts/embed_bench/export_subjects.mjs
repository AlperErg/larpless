#!/usr/bin/env node
/**
 * Prints the built-in subject library as JSON ([{ id, name, keywords, group, general, es, pt }]) so bench.py scores
 * against the same subjects as the app, from one source of truth. `group` is the SUBJECT_GROUPS title the subject
 * first appears under (Sciences, Computing, Humanities...), for the bench's per-area report. `general` is the name
 * of the subject this one is labelled as while it's off and that one is on (bench.py --rollup), or null. `es` is the subject's Spanish { name, keywords } from subjectKeywords.es.ts (or null). Node 24 strips
 * the types of the .ts files.
 *
 *   node scripts/embed_bench/export_subjects.mjs                  # the subjects
 *   node scripts/embed_bench/export_subjects.mjs --distractions   # { es, pt: text distractions, courseCodes: ENGLISH_COURSE_CODES }
 */
import { generalSubjectId, LIBRARY_MODULES, SUBJECT_GROUPS } from '../../src/core/subjectLibrary.ts';
import { ENGLISH_COURSE_CODES, SUBJECT_KEYWORDS_ES, TEXT_DISTRACTIONS_ES } from '../../src/core/subjectKeywords.es.ts';
import { SUBJECT_KEYWORDS_PT, TEXT_DISTRACTIONS_PT } from '../../src/core/subjectKeywords.pt.ts';

if (process.argv.includes('--distractions')) {
  process.stdout.write(JSON.stringify({ es: TEXT_DISTRACTIONS_ES, pt: TEXT_DISTRACTIONS_PT, courseCodes: [...ENGLISH_COURSE_CODES] }));
  process.exit(0);
}

const groupOf = new Map();
for (const g of SUBJECT_GROUPS) for (const s of g.presets) if (!groupOf.has(s.name)) groupOf.set(s.name, g.title);

const nameOf = new Map(LIBRARY_MODULES.map((m) => [m.id, m.name]));

process.stdout.write(
  JSON.stringify(
    LIBRARY_MODULES.map(({ id, name, keywords }) => ({
      id,
      name,
      keywords,
      group: groupOf.get(name) ?? '-',
      general: nameOf.get(generalSubjectId(id)) ?? null,
      es: SUBJECT_KEYWORDS_ES[name] ?? null,
      pt: SUBJECT_KEYWORDS_PT[name] ?? null,
    })),
  ),
);
