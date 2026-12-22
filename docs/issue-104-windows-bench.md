# Issue 104: Windows screen-classifier bench

Frozen Windows scores for the on-device screen model, plus what to run next. Images stay in gitignored `larpless/bench/`. This file holds scores, slice counts, and the follow-up plan only.

- **Date:** 2026-12-22
- **Machine:** Windows
- **OCR:** Windows (`en-US`; Spanish slice `es-ES`)
- **Capture size:** width 1024, JPEG quality 60 (`bench.py` Medium defaults)
- **Models:** SigLIP 2 + int8 multilingual MiniLM, shipped `APP_PARAMS` / `FUSION`
- **Issue:** [#104](https://github.com/AlperErg/larpless/issues/104) (extend the benchmark)

Headline numbers are the **app** path (shipped params). Study vs not-study is the gate. Subject top-1 is on study screens only. **Each slice is scored and reported on its own.**

## No retune

`FUSION`, `APP_PARAMS`, keywords, and prompts were left as shipped. Images were not added, removed, or renamed after freeze. Comparing subject configs on a frozen set is allowed. These numbers are not a reason to change shipped defaults.

Overfitting check on the original 54: leave-one-out minus grouped is 1 image. The honest figure on that set remains **~87–89%**. App 50/54 is the in-sample edge of params already picked on this set. The 11-image holdout and the 14-image Spanish set were re-scored only.

`bench.py --subjects-n-off` was added so the N-on sweep can also score the app case where the true subject may be off (core subjects stay on; Maths/Computing specifics roll up). That flag reports scores. It does not change shipped fusion.

## Reference slices (re-score)

| Slice | n | Study screens | Not-study | Study vs not-study (app) | Subject top-1 (study) | Overall top-1 (app) |
| --- | ---: | ---: | ---: | --- | --- | --- |
| `bench/` root | 54 | 30 | 24 | 54/54 (study 30/30, not-study 24/24) | 26/30 (87%) | 50/54 (93%) |
| `bench/holdout/` | 11 | 7 | 4 | 11/11 (study 7/7, not-study 4/4) | 5/7 (71%) | 9/11 (82%) |
| `bench/es/` (`--lang es`) | 14 | 11 | 3 | 13/14 (study 10/11, not-study 3/3) | 10/11 (91%) | 13/14 (93%) |

### Old 54: app / leave-one-out / grouped

| Fit | Top-1 | Study/not |
| --- | --- | --- |
| App params | 50/54 (93%) | 54/54 |
| Fused leave-one-out | 48/54 (89%) | 54/54 |
| Grouped (whole sources held out) | 47/54 (87%) | 54/54 |

Holdout app 9/11 matches the shipped multilingual holdout log. Spanish app 13/14; the remaining miss is Law called not study.

## New Windows slices (all 46 subjects on)

| Slice | n | Study | Not-study | Study vs not-study (app) | Subject top-1 (study) | Overall top-1 (app) |
| --- | ---: | ---: | ---: | --- | --- | --- |
| `bench/win_eval/` | 173 | 173 | 0 | 171/173 (study 171/173; no distractions) | 27/173 (16%) | 27/173 (16%) |
| `bench/win_eval_web/` | 62 | 51 | 11 | 57/62 (study 47/51, not-study 10/11) | 39/51 (76%) | 49/62 (79%) |
| `bench/win_eval_own/` | 29 | 17 | 12 | 27/29 (study 15/17, not-study 12/12) | 10/17 (59%) | 22/29 (76%) |

Fused leave-one-out / grouped (not the headline): win_eval 27/173 and 24/173; web 51/62 and 51/62; own 21/29 and 21/29.

### win_eval miss pattern (app, all 46 on)

Top misses: Computer Architecture → Programming (23), Digital Logic → Programming (18), Mechanical Engineering → Machine Learning (17), Economics → Programming (14).

By kind: plot 0/17, stats 4/49, eda 5/55, cad 18/52.

By area: Maths 4/41, Computing 5/55, Engineering 18/52, Social sciences & business 0/25. Almost no app confidence reached 0.2 (0/173 sure). Two study screens were called not study.

### win_eval_web miss pattern (app, all 46 on)

Top misses: Business → Information Management, Calculus → Maths, Programming → Web Development, Cybersecurity → Not study.

By kind: social 0/1, textbook 17/24, docs 11/15, lecture 4/5, interactive 5/5, wiki 3/3, shop 2/2, news 3/3, game 1/1, video 3/3.

By area (study): Sciences 8/10, Maths 6/7, Computing 6/9, Engineering 0/2, Humanities 6/8, Social sciences & business 7/9, Health & medicine 3/3, Arts & design 3/3. Not-study 10/11 (one news front page called study).

### win_eval_own miss pattern (app, all 46 on)

Top misses: Programming → Not study (2), Programming → Operating Systems, Programming → Web Development, Computer Architecture → Information Management.

By kind: lecture 0/1, docs 2/4, pdf 3/5, chat 2/3, ide 3/4, slides 1/1, wiki 1/1; distractions game/shop/news/social/video all right.

By area (study): Maths 2/2, Computing 7/14, Humanities 1/1. Not-study 12/12.

## Slice descriptions

`larpless/bench/` is gitignored. Own screens, the original 54, holdout, and Spanish set stay on this PC.

### `win_eval` (173)

Public ScreenSpot-Pro Windows tool screens, sampled every k-th file from the sorted list (`scripts/embed_bench/sample_screenspotpro.mjs`). High-DPI. No distractions. Five subjects:

| Subject | Screens |
| --- | ---: |
| Mechanical Engineering | 52 |
| Statistics | 41 |
| Computer Architecture | 30 |
| Digital Logic | 25 |
| Economics | 25 |

Many of these tool screens have little or no OCR text.

### `win_eval_web` (62)

Full-desktop Chrome captures at 1920×1200, including the Windows taskbar (`scripts/embed_bench/capture_web.ps1`, overlays dismissed by `dismiss_overlays.mjs`). 51 study pages covering 43 of 46 library subjects, plus 11 distractions. Computer Architecture, Digital Logic, and Mechanical Engineering were left to `win_eval`. Wikipedia is 3 of 62 pages. Sidecar kinds: textbook 24, docs 15, lecture 5, interactive 5, wiki 3, video 3, news 3, shop 2, social 1, game 1.

Study subject counts (one or two pages each): biology 1, chemistry 2, physics 2, astronomy 2, earth science 1, environmental science 1, neuroscience 1, maths 1, calculus 1, linear algebra 1, statistics 1, probability 2, discrete maths 1, programming 2, algorithms 1, data science 1, machine learning 1, web development 1, databases 1, operating systems 1, cybersecurity 1, electrical engineering 1, signals & systems 1, history 2, philosophy 1, literature 1, languages 2, linguistics 2, economics 1, psychology 1, sociology 1, political science 1, law 1, accounting 1, finance 1, information management 1, business 1, anatomy 1, medicine 1, pharmacology 1, art history 1, music theory 1, design 1.

Two capture caveats: the physics YouTube page is a search results page, and the pharmacology page is a MedlinePlus index.

### `win_eval_own` (29)

Personal Windows captures: 17 study, 12 distractions. Filenames stay private. Subject counts:

| Label | Screens |
| --- | ---: |
| Programming | 7 |
| Algorithms | 3 |
| Computer Architecture | 2 |
| Digital Logic | 2 |
| Discrete Maths | 2 |
| Literature | 1 |
| Not study | 12 |

Every study label here is either a core subject or a Maths/Computing specific that can roll up, so `--subjects-n-off` left uncovered at 0.

## Subject-config matrix

Study vs not-study stayed unchanged across configs on each slice (win_eval 171/173, web 57/62, own 27/29). Subject top-1 is what moved.

`--subjects-n` keeps the true subject on. `--subjects-n-off` keeps the 8 core subjects on and may turn the true subject off (app roll-up). N &lt; 8 is scored as the 8 core subjects. `--rollup` core-only numbers below are the **hidden** (app) path. CS+STEM is a 22-name tick list that includes the core subjects.

Study vs distraction did not move with subject config. Subject top-1 rose as N fell when the true subject stayed on. On the public tool slice, top-1 stayed low unless Computing/Maths specifics could roll up to Programming/Maths.

### win_eval (173 study, 0 distractions)

Default all 46 on: subject top-1 **27/173 (16%)**, study/not 171/173.

**`--rollup` (hidden / app path)**

| Scenario | Hidden top-1 | Drop path | Left out |
| --- | --- | --- | ---: |
| Maths specifics off | 32/173 (18%) | 25/173 (14%) | 0 |
| Computing specifics off | 72/173 (42%) | 69/173 (40%) | 0 |
| Only the 8 core subjects on | 63/121 (52%) | 72/121 (60%) | 52 (Mechanical Engineering) |

**`--subjects-n` (true subject kept on)**

| N | Random top-1 | Hard top-1 |
| ---: | --- | --- |
| 3 | 113.5/173 (66%) | 94/173 (54%) |
| 5 | 89.8/173 (52%) | 75/173 (43%) |
| 8 | 72.1/173 (42%) | 58/173 (34%) |
| 15 | 51.9/173 (30%) | 34/173 (20%) |
| 46 | 27.0/173 (16%) | 27/173 (16%) |

**`--subjects-n --subjects-n-off`**

| N | Top-1 (covered) | Uncovered | True subject off |
| ---: | --- | --- | --- |
| 3 | 62.0/121.0 (51%) | 52.0/173 | 148.0/173 |
| 5 | 62.0/121.0 (51%) | 52.0/173 | 148.0/173 |
| 8 | 62.0/121.0 (51%) | 52.0/173 | 148.0/173 |
| 15 | 59.2/121.0 (49%) | 52.0/173 | 148.0/173 |
| 46 | 52.0/121.0 (43%) | 52.0/173 | 148.0/173 |

**CS+STEM tick list:** overall/subject top-1 **9/173 (5%)**, study/not 171/173. Mechanical Engineering is off with no general subject, so those 52 CAD screens cannot land on a ticked label (Engineering 0/52). Maths 4/41, Computing 5/55, Economics 0/25. By kind: cad 0/52, plot 0/17, stats 4/49, eda 5/55.

### win_eval_web (51 study, 11 distractions)

Default all 46 on: subject top-1 **39/51 (76%)**, study/not 57/62, overall 49/62.

**`--rollup` (hidden / app path)**

| Scenario | Hidden top-1 | Drop path | Left out |
| --- | --- | --- | ---: |
| Maths specifics off | 40/51 (78%) | 37/51 (73%) | 0 |
| Computing specifics off | 41/51 (80%) | 34/51 (67%) | 0 |
| Only the 8 core subjects on | 22/25 (88%) | 22/25 (88%) | 26 |

**`--subjects-n` (true subject kept on)**

| N | Random top-1 | Hard top-1 |
| ---: | --- | --- |
| 3 | 46.4/51 (91%) | 43/51 (84%) |
| 5 | 45.6/51 (90%) | 43/51 (84%) |
| 8 | 45.2/51 (89%) | 42/51 (82%) |
| 15 | 43.9/51 (86%) | 40/51 (78%) |
| 46 | 39.0/51 (76%) | 39/51 (76%) |

**`--subjects-n --subjects-n-off`**

| N | Top-1 (covered) | Uncovered | True subject off |
| ---: | --- | --- | --- |
| 3 | 22.0/25.0 (88%) | 26.0/51 | 39.0/51 |
| 5 | 22.0/25.0 (88%) | 26.0/51 | 39.0/51 |
| 8 | 22.0/25.0 (88%) | 26.0/51 | 39.0/51 |
| 15 | 22.2/25.0 (89%) | 26.0/51 | 39.0/51 |
| 46 | 21.0/25.0 (84%) | 26.0/51 | 39.0/51 |

**CS+STEM tick list:** overall 30/62 (48%), study/not 57/62, subject top-1 **20/51 (39%)**. Not-study stayed 10/11. Areas off the tick list collapsed (Health 0/3, Arts 0/3, Humanities 2/8, Social sciences 1/9).

### win_eval_own (17 study, 12 distractions)

Default all 46 on: subject top-1 **10/17 (59%)**, study/not 27/29, overall 22/29.

**`--rollup` (hidden / app path)**

| Scenario | Hidden top-1 | Drop path | Left out |
| --- | --- | --- | ---: |
| Maths specifics off | 10/17 (59%) | 10/17 (59%) | 0 |
| Computing specifics off | 13/17 (76%) | 9/17 (53%) | 0 |
| Only the 8 core subjects on | 14/17 (82%) | 14/17 (82%) | 0 |

**`--subjects-n` (true subject kept on)**

| N | Random top-1 | Hard top-1 |
| ---: | --- | --- |
| 3 | 14.4/17 (85%) | 13/17 (76%) |
| 5 | 14.4/17 (85%) | 13/17 (76%) |
| 8 | 13.7/17 (81%) | 13/17 (76%) |
| 15 | 12.7/17 (75%) | 12/17 (71%) |
| 46 | 10.0/17 (59%) | 10/17 (59%) |

**`--subjects-n --subjects-n-off`**

| N | Top-1 | Uncovered | True subject off |
| ---: | --- | --- | --- |
| 3 | 14.0/17.0 (82%) | 0.0/17 | 9.0/17 |
| 5 | 14.0/17.0 (82%) | 0.0/17 | 9.0/17 |
| 8 | 14.0/17.0 (82%) | 0.0/17 | 9.0/17 |
| 15 | 13.3/17.0 (79%) | 0.0/17 | 9.0/17 |
| 46 | 10.0/17.0 (59%) | 0.0/17 | 9.0/17 |

**CS+STEM tick list:** overall 23/29 (79%), study/not 27/29, subject top-1 **11/17 (65%)**. Computing 8/14. Literature stays on because it is core.

## Caveats

- `win_eval` has no distractions and only five subjects. Many tool screens have little or no OCR text. High-DPI ScreenSpot-Pro only.
- Holdout (11), Spanish (14), and own (29) are small; `bench.py` prints that numbers under 50 images are noisy.
- Windows OCR scores will not match a later Mac Vision or Ollama run on the same files.
- Local `larpless/bench/RESULTS.md` and `bench/.score_logs/` stay gitignored.

## What next

1. **Mac Ollama on the same frozen files.** Score the VLM path (`qwen3-vl:2b`) on `win_eval`, `win_eval_web`, and `win_eval_own` without changing labels or adding images. A Mac Vision OCR run of the on-device model on the same files is the matching screen-model check.
2. **Gap analysis.** Compare Windows on-device scores with the Mac Ollama (and Mac Vision) scores, slice by slice. Use that to see where the on-device model fails relative to the VLM, including the public tool slice and the subject-config matrix.
3. **Extend the bench.** After the gap is written down, add screens for missing subjects, distractions on the tool slice, and more real study pages. Keep holdout, Spanish, and these frozen Windows slices untuned.
4. **Continual learning last.** Fine-tuning, on-device continual learning, few-shot classification, and re-fitting fusion weights wait until the bench is larger and the gap analysis is done. Issue 104's later note about per-component weights and core-vs-specific rewards belongs in that last step.

## Upload plan

- **This public repo / issue:** scores and next steps only (this file). No bench images, no window titles, no personal captures.
- **Private repo, later:** `win_eval` and `win_eval_web` images, sidecars, and URL manifests, so the frozen files can be re-scored on a Mac.
- **Own screens:** stay private even if that private repo might be shared. Do not upload `win_eval_own` or Desktop captures with the public ScreenSpot-Pro or web slices.
- Capture helpers that are safe to share live under `larpless/scripts/embed_bench/`. The own-screen importer stays local: it names a personal Desktop folder and personal capture files.
