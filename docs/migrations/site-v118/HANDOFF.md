# Re.route Site v118 synchronization — Part 1 handoff

## Scope and authoritative references

Part 1 imports the complete frozen application into `prototype-v0/` on one branch and one draft PR. It does not merge into `main`, publish a Site version, or change the deployed Site. Later bounded follow-ups are recorded below. Configured CI now passes; migration-specific validation and detailed documentation reconciliation remain open.

| Reference | Exact value |
| --- | --- |
| GitHub repository | `Victorpolm/bike-train-planner` |
| Destination branch | `sync/site-v118` |
| PR target | `main` |
| Draft PR | [#3](https://github.com/Victorpolm/bike-train-planner/pull/3) |
| Application import commit | `b125e3c79487f84969d34f2f7187622913d6ff5e` |
| Fresh GitHub base | `07926e5e0f244893545f4aaa144cd4056e309eed` |
| Site project | `appgprj_6a9bdfc1819481918c7085729f869ca9` |
| Frozen Site version | `118` |
| Frozen source commit | `ba9ea85a651d0ddfbf0983073eba5d27e1dfdeca` |
| Pre-backport GitHub application baseline | `12a74c2f25e7e2908c82cc3c3bd3ad07202fbd0d` |

The Sites API confirmed that version 118 refers to the frozen source commit above. The import uses its Git source tree, not the compiled deployment archive. A newer Site version must not silently replace this source.

GitHub confirmed the application commit on `sync/site-v118` and draft PR #3 targeting `main`. Its application-commit tree is `26ffc9db21676eea913d5b9d2c4c4fa655b04a15`, matching the prepared import tree. The subsequent handoff/manifest commit belongs to the same branch and PR.

No previous v118 migration directory, branch, PR, or synchronization commit was found at intake. The inspected repository contained earlier narrow feature backports, including cycling preferences and explicit bicycle stop actions. Those are not evidence of a previous complete v118 import.

The repository is the durable source of truth. Read root `AGENTS.md`, `README.md`, `docs/PROJECT_STATE.md`, and `docs/DECISIONS.md`; their descriptions were deliberately left unchanged in Part 1. The 1 December cleanup below supplies concise current summaries while retaining the earlier wording in Git.

## Imported application and mappings

`manifest.json` is the exact per-file inventory: source/base commits, mappings, hashes, import decisions, intentional differences, preservation artifacts, verification results, and deferred work. Use it instead of inferring completeness from directory names or the PR summary.

| Source content | Destination / treatment |
| --- | --- |
| Application `src/`, including tests and fixtures | `prototype-v0/src/` |
| Server code and required runtime indexes | `prototype-v0/server/` |
| Public assets and runtime source registers | `prototype-v0/public/` |
| Application scripts | `prototype-v0/scripts/` |
| Dependency manifest/lockfile and build configuration | Corresponding paths under `prototype-v0/` |
| Existing GitHub application README | Retained at `prototype-v0/README.md` |
| Site project prose and benchmark material | Excluded from the application import; inventoried for later review |

The final application contains **511 files**. It includes **508 source application files**: **499 exact copies**, **3 explicitly merged files**, **2 formatting-only differences**, and **4 unused-export cleanup differences** after the bounded follow-ups below. The remaining three files are the retained GitHub README, the retained GitHub-only routing regression file, and one new focused preservation regression file.

Relative to the fresh GitHub base, application changes comprise **123 added files, 153 modified files, and no deletions**. Existing destination-only files were reviewed and retained. Installation directories, caches, credentials, and build output are not application deliverables.

The excluded-source inventory contains **731 files**: 510 under `project-documentation/`, 219 under `benchmarks/`, and two root prose files. Their per-file hashes and decisions are recorded in the manifest. Do not copy `project-documentation/github-update/` wholesale over authoritative GitHub documentation.

## Intentional preservation differences

Three imported runtime files contain narrow merges of GitHub-only bicycle-custody behavior into v118:

- `prototype-v0/src/App.tsx`: retain the saved parked-bicycle starting state, confirmed-stage availability checks, and explicit action callbacks. Confirming a different bicycle location retains the existing parked-bicycle record. The callback requires the preserved `haversineKm` import.
- `prototype-v0/src/JourneyNavigation.tsx`: record the explicit park/collect action at its chosen point before advancing navigation.
- `prototype-v0/src/bicycleContinuity.ts`: evaluate resume eligibility after confirmed action stages, retain a separate parked-bicycle record, and avoid inserting a legacy Site pickup again into the remaining journey.

`prototype-v0/src/bicycleActionRouting.test.ts` is retained unchanged from GitHub. `prototype-v0/src/bicycleNavigationContinuity.test.ts` adds three focused checks for the preservation merge: a passenger prefix toward another bicycle, resumption after collection while retaining the other parked record, and Site legacy-pickup resumption without duplicate collection.

At the end of Part 1, root data, workflows, instructions, tools, scripts, and existing documentation remained unchanged. Subsequent tooling and documentation changes are recorded separately; the cleanup below changes only documentation and two redundant repository inputs. In particular, retain `data/transfers/2026-20261125.json`, `2027-20261125.json`, and `index.json`; these are the latest GitHub refresh at the imported base and serve the application's remote transfer lookup.

## Preserved GitHub work for review

`github-preserved/` contains a README, **17 conservative test/script snapshots**, and `application-backports.patch` (**351,636 bytes**). These preserve the baseline versions for review without changing the active v118 test expectations to older product wording.

The patch is the complete application delta from `12a74c2f25e7e2908c82cc3c3bd3ad07202fbd0d` to `07926e5e0f244893545f4aaa144cd4056e309eed`. It covers 63 paths: 55 shared but different from v118, seven already identical, and one GitHub-only. It is an archival comparison, not a patch to apply blindly on top of the import.

Among the snapshots, 31 GitHub test titles are absent from the corresponding v118 files. Different titles do not establish missing semantic coverage. Some older assertions encode superseded UI or model choices; other assertions, especially navigation callbacks and custody confirmation, remain useful. Part 2 must classify and selectively carry forward the relevant coverage.

The conservative snapshot of `check-quality-presentation.mjs` includes a signed-route toggle block already present verbatim in v118. Its inclusion is preservation evidence, not a claim of missing behavior.

## Verification performed in Part 1

| Check | Result and scope |
| --- | --- |
| Source provenance | Sites API version/commit match confirmed; frozen Git source inspected |
| Dependency installation | `npm ci --no-audit --no-fund` passed; 104 packages installed |
| Runtime versions | Node `24.22.3`; npm `11.19.1` |
| Initial exact-import build | Passed |
| Preservation-merge build | Initially failed on the omitted `haversineKm` import; that import was restored |
| Final `npm run build` | Passed TypeScript, frontend, Worker, and existing prebuild checks |
| Focused preservation regression | All three new navigation-continuity tests passed |
| Initial credential-literal pattern scan | 293 files scanned before the preservation merge; no credential literals found |
| Final inventory / pre-push checks | Recorded in `manifest.json`; verify the committed inventory as below |
| Automatic PR CI on the application commit | Failed at `npm run format:check`; `src/JourneyPrice.tsx` and `src/PrivacyNotice.tsx` need formatting |
| Complete test and presentation suites | Deferred to Part 2; no complete green-suite claim |
| Live-provider, browser, or phone acceptance | Not performed in Part 1 |

Build output reported frontend JavaScript of **1,292.87 kB** and Worker output of **16,133.79 kB**. Vite warned about chunks over 500 kB. Installation also emitted npm proxy/esbuild install-policy notices. These were non-blocking observations, not resolved performance or deployment claims. Generated output is excluded from Git.

Existing GitHub CI configuration is unchanged and runs automatically for application pushes/PRs. [PR CI run 46443939358](https://github.com/Victorpolm/bike-train-planner/actions/runs/46443939358), for application commit `b125e3c79487f84969d34f2f7187622913d6ff5e`, passed `npm ci` and failed at `npm run format:check`. Its logs identify exactly `src/JourneyPrice.tsx` and `src/PrivacyNotice.tsx`, both imported byte-for-byte from frozen v118. Knip, JavaScript/Python tests, presentation scripts, and the CI build were skipped after that failure. At the end of Part 1, formatting was intentionally left for Part 2; the bounded follow-up below now resolves that gate. No broad validation was run locally in Part 1, and the passing local build does not establish a passing CI pipeline.

## 30 November 2026 — bounded formatting follow-up

**Scope:** Resolve only the two recorded formatting failures, update destination hashes and provenance records, and observe one new automatic PR CI run. Comprehensive validation and fixes to other failure categories remain separate work.

**Refreshed intake:** PR #3 remains a draft on `sync/site-v118`, with starting head `0a19988e5c461e2252b389c9f1478bd654fb3798`. Fresh `main` remains the recorded base `07926e5e0f244893545f4aaa144cd4056e309eed`. [Head CI run 46444611315](https://github.com/Victorpolm/bike-train-planner/actions/runs/46444611315) failed at `npm run format:check` for exactly these two files; later gates were skipped. The pre-edit manifest verified all 703 inventoried files and 511 application files.

**Intentional differences:** Locked Prettier `3.9.9`, using the existing configuration, wraps the price-label conditional in `prototype-v0/src/JourneyPrice.tsx` and reflows the quota-storage paragraph in `prototype-v0/src/PrivacyNotice.tsx`. Expressions and rendered wording are unchanged. Their manifest dispositions are now `formatted-source`; destination SHA-256, Git blob SHA-1 and byte sizes are updated programmatically. All frozen-source hashes, source sizes/modes, base hashes, original import references, and the three existing preservation merges remain unchanged. At completion of the formatting follow-up, the source relationship was 503 exact copies + 3 preservation merges + 2 formatting-only differences.

**Local verification:** `npm ci --ignore-scripts --no-audit --no-fund` installed 104 packages into the checkout using a scratch cache; lifecycle scripts were not run. `npm run format:check` passes for all application TSX files. TypeScript `5.9.3` transpilation followed by structural comparison of the emitted JavaScript ASTs matches the starting head for both changed files, including JSX-derived text. The updated manifest verifier passes all 703 inventoried files / 511 application files, and `git diff --check` passes. No additional local full-suite, Knip, presentation, production-build, live-provider or browser acceptance result is claimed by this follow-up.

**Observed CI result:** The formatting follow-up was pushed as `650adf5711ec7c1e41b1c92540bbce447f176171`. [Automatic PR run 46449182375](https://github.com/Victorpolm/bike-train-planner/actions/runs/46449182375), refreshed during the next bounded task, passed installation and formatting, then failed at `npm run check:unused` with four unused exports and one unused exported type. JavaScript/Python tests, presentation checks and build were skipped. The original commit recorded this run as pending; this later observation completes that record without rewriting its local verification evidence.

## 30 November 2026 — bounded Knip follow-up

**Scope and intake:** Resolve only the five findings from PR run 46449182375 on starting head `650adf5711ec7c1e41b1c92540bbce447f176171`. The branch/PR remain `sync/site-v118` / draft #3, and fresh `main` still matches `07926e5e0f244893545f4aaa144cd4056e309eed`.

**Export-intent review and decisions:** Repository-wide symbol and module-consumer searches, tests, documentation and Git history showed no named external consumer or documented public API contract for these exports; the application package is private.

| File under `prototype-v0/src/` | Bounded correction and preserved behavior |
| --- | --- |
| `passengerTickets.ts` | Make `PASSENGER_DAY_PASS_RATES` module-local; retain its data and internal fare-calculation use. |
| `routingRevision.ts` | Make `routingEvidenceClock` module-local; retain its body and use by `RoutingRevisions.key`. |
| `streetMovement.ts` | Make `StreetMovement` a local type; retain the union, runtime logic and exported `StreetStepEvidence` structure. |
| `ticinoBicycleRules.ts` | Remove unused `TICINO_REVIEW_FROM` / `TICINO_REVIEW_THROUGH` aliases and their orphaned comment. Actual FLP/FART validity still reads the shared review registry and `operationalRuleCurrent` directly. |

No suppression or Knip configuration change is needed. All four files remain classified as added relative to the original GitHub base. Their new `unused-export-cleanup` dispositions, reasons, destination SHA-256/blob hashes and byte sizes are recorded programmatically. Frozen source/base/import references, source hashes, existing preservation merges and the two prior formatting deviations remain unchanged. Current source relationships are 499 exact + 3 merged + 2 formatted + 4 export-cleanup files, totaling 508 source application files / 511 application files.

**Verification:** Locked dependency installation (`npm ci --ignore-scripts --no-audit --no-fund`, scratch cache) passed. Knip `6.39.0` (`npm run check:unused`) and `npm run format:check` pass. The four existing `passengerTickets`, `routingRevision`, `ticinoBicycleRules` and `streetMovement` test files pass all 28 tests. The updated manifest verifies all 703 inventoried files / 511 application files; `git diff --check` passes. No new local full-suite, Python, presentation, production-build or live/browser acceptance result is claimed.

**Observed CI result:** The Knip correction was pushed as `8fa647a6a39ec5407f31fb3f1fc85ab407e76115`. [Automatic run #64](https://github.com/Victorpolm/bike-train-planner/actions/runs/46472972823) completed successfully. It was pending when that commit was written; this later observation records success without changing the original local checks. No next failing CI category was observed.

## 1 December 2026 — current summaries and redundant-input cleanup

**Intake:** the existing branch/PR started at `fe3366d65286e81d9beed8d65ca4fd0acba6817f`; `main` remains `07926e5e0f244893545f4aaa144cd4056e309eed`. [Automatic run #65](https://github.com/Victorpolm/bike-train-planner/actions/runs/46521222001) passed all configured gates. The read-only update planner added at that head pins v121 as the next target; no v121 application import has occurred.

**Documentation:** root README, PROJECT_STATE and DECISIONS now contain **2,341 words**, reduced from **25,524**. The application README falls from **5,408 to 885 words** while retaining setup, checks, provider limits and data-maintenance instructions. AGENTS adds a rule to maintain concise current summaries. Full previous wording remains at the immutable intake commit; [repository history](../../REPOSITORY_HISTORY.md) provides recovery. Focused dated evidence and unresolved migration snapshots remain.

**Two removals:** the **9,064,865-byte** original station-transfer ZIP is retained in Git history; the current application uses unchanged compiled indexes and yearly feeds. The **438,143-byte** documentation XML duplicated `prototype-v0/src/fixtures/ojp-live-2026-10-11/trip.xml` byte-for-byte; the canonical test fixture and capture provenance remain. References and rebuild commands now use the canonical fixture or historical ZIP recovery. No application code, runtime data, tests, configuration or preservation snapshot changed. Git history was not rewritten.

**Inventory:** `documentation_cleanup` in the manifest records previous document hashes, the complete removed entries and their recovery commit, and the new history guide. Current destination hashes/sizes are recalculated for the changed documentation. Original source mappings/hashes, base hashes and import references are unchanged. The current verified inventory is **702 files / 511 application files**; the earlier 703-file results above retain their historical meaning. The planner's v118 baseline remains pinned to its original historical manifest.

**Local verification:** the manifest verifier passes **702 files / 511 application files**; independent blob-hash/size checks pass for every entry. `npm run format:check`, `npm run check:unused` and `git diff --check` pass. All 82 local links in the 11 changed Markdown files resolve, with no inbound links to removed entry-document anchors. Independent review confirms active decisions/setup and compares 103 retained runtime/fixture/preservation artifacts byte-for-byte. Full application tests/build were not repeated locally for this documentation-only change. The automatic CI run for the enclosing cleanup commit will be observed after the single push; its result will be reported without a second documentation-only push.

**Open work:** this cleanup does not complete the remaining preservation review, detailed-report reconciliation or live/field acceptance. Continue through the [bounded update workflow](../UPDATE_WORKFLOW.md); do not delete the GitHub preservation archive before its useful coverage is classified.

## Resume from GitHub

Start from the existing authorized branch and draft PR. Do not create another branch or PR, merge, force-push, or change the deployed Site as part of resuming this handoff.

```bash
git clone https://github.com/Victorpolm/bike-train-planner.git
cd bike-train-planner
git fetch origin main sync/site-v118
git switch sync/site-v118
git pull --ff-only origin sync/site-v118
git status --short
git rev-parse HEAD origin/main
python3 docs/migrations/site-v118/verify_manifest.py
```

For an existing checkout, omit cloning and first preserve unrelated local changes. Compare current `origin/main` with the recorded base before deciding whether branch reconciliation is needed. Preserve later work on `sync/site-v118`; do not reset it to the application import commit.

To repeat installation and the Part 1 checks:

```bash
cd prototype-v0
npm ci --no-audit --no-fund
node --test src/bicycleNavigationContinuity.test.ts
npm run build
```

Use Node 24, matching the repository CI. Repeating these commands does not complete the deferred validation.

If source reacquisition is needed, request source repository access for the exact Site project above, fetch its Git source without pushing, and check out `ba9ea85a651d0ddfbf0983073eba5d27e1dfdeca` detached. Verify `HEAD` and manifest hashes. Keep credentials in memory; do not retrieve or substitute a compiled deployment archive. No scratch checkout, local session handle, or chat history is required to understand or continue this migration.

## Part 2 — comprehensive validation and preservation review

1. Refresh GitHub branch/PR and CI state, verify the committed manifest, and inspect any changes to `main` since the recorded base. The bounded follow-ups above resolve the two formatting failures and five Knip findings, recording all intentional source differences. Runs #64 and #65 passed; inspect CI for the current commit and bound any correction to a demonstrated failing category.
2. Confirm current verification evidence for `npm test`, `npm run format:check`, `npm run check:unused`, Python importer tests, relevant presentation checks and the production build. Configured gates passed in runs #64 and #65; rerun affected checks as changes require. Record failures and preserve source/runtime data and fixture provenance.
3. Review all three runtime preservation merges and the retained GitHub-only test. Adapt the archived action/navigation callback checks to v118 and confirm that physical custody changes only after explicit confirmation, including resume and legacy-pickup cases.
4. Review the remaining archived tests and the backport patch. Distinguish useful independent regressions from coverage already present and assertions superseded by later explicit Site decisions. Do not restore removed product controls solely to satisfy old wording.
5. Exercise the frozen Zürich HB–Laax regressions and the routing, cycling acquisition, reservation/carriage, budgets, and cancellation paths affected in v118. Separate offline correctness from live-provider timing and permissions evidence.
6. Review required runtime-index completeness and source validity, credential/output exclusions, application README link drift, and CI coverage, including the previously absent empty-results presentation gate. Any CI changes must preserve existing trigger decisions unless explicitly authorized otherwise.
7. Commit validated corrections and update this handoff and manifest on the same branch/PR. Leave unresolved questions explicit; do not mark the PR ready or merge merely because the build passes.

## Part 3 — documentation reconciliation and final review

The entry-document cleanup above supplies concise current root README, PROJECT_STATE, DECISIONS and application README summaries. Continue reconciliation of relevant detailed reports, experiments, CI descriptions and source links against the frozen Site documentation and validated application. Preserve historical decisions and GitHub-only knowledge; record superseded choices explicitly. Review the excluded benchmark material selectively, without activating an OTP trial or treating archived evidence as a fresh run.

Finish with a reviewable account of imported behavior, validation evidence, intentional differences, and unresolved limits. Merging or changing the deployed Site requires the applicable later instruction; neither occurred in Part 1.
