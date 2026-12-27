# Issue 105: on-device continual learning prototype

First prototype of on-device continual learning for the screen classifier. This is the settled plan for the first pass: app UI plus a bench replay. Bench slices will keep growing; this pass reports curves and does not retune shipped `FUSION` / `APP_PARAMS`.

- **Date:** 2026-12-27
- **Branch:** `feat/issue-105-continual-learning` from GitHub `main`
- **Issue:** [#105](https://github.com/AlperErg/larpless/issues/105) (on-device continual learning)

This is a first prototype with app UI, not the finished product.

## Settled design

- On-device `'classifier'` mode only. VLM, demo, Away, and older History relabels still edit stats and do not teach.
- A correction saves that chunk's SigLIP image embedding and MiniLM text embedding plus the new label. Screenshots and OCR text are never stored. Vectors stay in native code and never enter JS, logs, Friends, or Supabase.
- Keep embeddings in native memory for the just-finished session. Write them to disk only when Summary relabel actually changes the label to a subject or Distracted. Drop the uncorrected cache when the next session starts, or on Reset learning.
- Bind each chunk to the embeddings from the classify that produced its recorded verdict.
- At classify time, if the nearest saved example is above a cosine threshold, boost that subject in `fuseScores`, or push the gate toward not-study for a Distracted match. Weak matches leave the current verdict alone.
- Image examples always match. Text examples match only when OCR has at least 40 characters.
- Custom courses have no SigLIP prompt today, so they need these saved image examples. No library-subject borrow in this pass.
- Hygiene: skip near-duplicates, cap each subject/Distracted at 40, tag examples with the current model ids and drop mismatches on load.
- UI: Summary teaching note, Learned page (label, time, session, Delete, Reset learning), entry from Summary and Settings → Local AI. No new sidebar item. No onboarding rewrite.
- Windows native store is real. Mac gets matching method stubs so `larpless/__tests__/native/contract.test.ts` stays green.
- Update `PRIVACY.md` in the implementation change: only model values are stored, custom subjects need those SigLIP screen values, nothing leaves the PC. Also update the privacy invariants in `AGENTS.md` so they match.

## Architecture

Native `classify` still returns scores only. It also keeps the image and text vectors for the current session, keyed so JS can later say "this chunk used that classify" and "save this chunk as subject X". JS may receive match metadata (nearest label, cosine, counts), never the vectors.

Suggested new contract methods on `FLScreenModel` (names can be adjusted to the existing style): bind the last classify to a chunk id, save a correction, list example metadata, delete one example, reset learning, drop the session cache. Mac stubs implement the same selectors.

Store the bank under the app data folder next to `Models`, not inside AsyncStorage. `privacy.framesStored` stays `0`: screenshots are still discarded.

Starter cosine threshold and boost weight are conservative constants, frozen for the app. The bench prints the same replay at a few nearby thresholds and does not write a winner back into the app.

## App wiring

- Contract first: `larpless/src/contracts/native.ts`, then facade, mock, Windows `FLScreenModel.h`, Mac `.m`/Swift stubs.
- `larpless/src/core/screenModel.ts`: apply the example boost after the current fusion, still mirroring the bench.
- Session loop: after a chunk's recorded verdict, bind that classify's embeddings to the chunk id. On `relabelChunk`, if the label changed to subject or Distracted and the cache still has that chunk, save the example.
- Summary: keep existing chips; teaching happens only on a real label change for the session that just ended. Short copy: only model values are stored, custom subjects need those SigLIP screen values, nothing leaves the PC.
- New Learned route, linked from Summary and Settings → Local AI. Rows show label, time saved, and session. Delete one, or Reset learning.
- Deleting a custom course drops that course's examples.

## Bench

Add a sequential replay to `larpless/scripts/embed_bench/bench.py`:

- Walk one slice in filename order.
- Classify with the current example bank.
- On a miss, add that screen's image and text embeddings under the true label, then continue.
- Report accuracy vs number of corrections, plus nearby-threshold curves.
- Score slices separately: root 54, `win_eval`, `win_eval_web`, `win_eval_own`. Holdout, Spanish, and the frozen Windows files stay measure-only. Do not mix slices into one training pool. Do not add holdout images as examples.
- Bench output still never prints vectors, OCR text, or titles.

This pass is report-only. Shipped fusion stays frozen even if a curve looks better.

## Tests and docs

- Jest: fusion boost, save-on-label-change, no teach on Away/History/VLM, mock native bank, Learned page, contract methods on Mac stubs and Windows.
- Update privacy tests/docs that currently say embeddings are always discarded.
- `PRIVACY.md` and `AGENTS.md` privacy invariants.
- Keep `parity.mjs` in mind: app fusion and bench fusion must stay aligned, including the new example channel.

## Out of this prototype

- Live Session-page teaching
- Real Mac keep/save/match
- Recency weights, cross-label collision dropping, k-means
- Custom courses borrowing a library subject's image score
- Onboarding/mascot copy
- Retuning `FUSION` from these curves
- Friends sync of any learned data

## Verification

- `npm test`, `npm run typecheck`, `npm run lint` from `larpless/`
- Bench sequential replay on each local slice, scores recorded without committing images
- Windows Debug build: classifier session, Summary correction, Learned page list/delete/reset, next session uses the saved example
- Confirm vectors never appear in JS, `__FL`, or logs
