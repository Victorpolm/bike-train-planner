# Restore transit choices and show cycling first — 1 December 2026

## Request and source boundary

The owner reports that a simple search no longer returns bike + public transport and explicitly requires the bicycle proposal to appear first. The repair starts from deployed Site v125, source `625eb680ed8311d0882be39eb8e042bb997e17fc`. GitHub main was checked at `9c5beb4005049ed2d40cb555a262aaf9b6743587`; it contains an older application with selective backports. Main already renders cycling before transit and does not contain the newer Commuter selector. This is a narrow Site repair, with an exact incremental patch and durable record on main; the separate application migration is not replaced.

## Confirmed defects

1. **Feasible transit was hidden by recommendation selection.** Commuter returned a second card only if its known cycling effort plus boarding handling strictly improved on the fastest journey. When direct cycling won, equal or greater transit burden—or incomplete effort evidence—could leave no transit card despite a nonempty feasible transit pool. A newly found faster transit reference could also tighten the existing allowance, remove the previous effort-saving recommendation, and leave cycling alone. The preceding broad journey audit documented this sequence for ETH Hönggerberg–Stadelhofen.
2. **Cycling order depended on the recommendation winner.** `App.tsx` placed full cycling before or after transit according to the preset's primary winner. Nonwinning cycling could become a compact reference below all transit cards. This contradicted the owner's explicit order and obscured the checked route.

Independent review found no equivalent Bikepacking selection path that removes every transit card from a nonempty feasible selected-scope pool: Bikepacking already has a neutral transit fallback. No speculative acquisition or bicycle-permission change is included.

## Decision and resulting behavior

**Availability rule:** if cycling is Commuter's fastest result and no benefit-labelled transit alternative survives, retain a neutral **Transit option**. Choose the minimum known effort-plus-handling transit journey within the existing transit-relative time allowance. If none has complete effort evidence, retain the fastest feasible transit reference and state the uncertainty. Calling this a transit option does not claim that it saves effort.

The existing one-unit boarding coefficient, physical uphill effort, `min(25% of transit reference duration, 120 minutes)` allowance, acquisition bounds, bicycle-permission scope, riding constraints and arrival deadlines remain binding. No transit is invented when acquisition yields no feasible service. The selection still has at most two Commuter recommendation entries; a checked cycling reference can be displayed separately when transit itself supplies both recommendations.

**Presentation rule:** display the complete checked cycling card exactly once, above all transit cards, for Commuter, Bikepacking and Personalized. This applies during progressive loading and after later departures are added. Preserve riding-limit, minimum, bicycle-availability and time-window notices. Display order does not create a Fastest claim or replace an explicit map/journey selection.

**Later departures:** a neutral transit request may return a later checked transit recommendation under its actual new label. An explicit effort-benefit request still requires the established benefit or a known merged Fastest/Leave latest effort winner; a neutral fallback cannot satisfy it merely by being transit.

This supersedes the earlier rules that could hide non-improving Commuter transit and put the primary preset winner before cycling. No route-engine or stress-model redesign is included.

## Regression coverage and verification

- Eight selection/acquisition assertions failed on the old implementation before the fix; all 76 focused tests passed afterward.
- The complete source suite passes **1,433 tests, zero failures**.
- Actual-App checks pass **56 rendered panels, 21 handler checks and 8 map drawing/selection checks**. They include all three presets, desktop/phone layout states, progressive loading, later departures, retained explicit selection, one full cycling card first, and correct fastest/constraint labels.
- The recorded Witikon Bikepacking replay retains exact **142 initial / 889 continuation journey IDs** and its established cycling/transit choices. This is acquired-graph replay, not fresh discovery or exhaustive routing.
- TypeScript, frontend and Worker production builds pass. Changed `App.tsx` formatting and `git diff --check` pass. The whole TSX format check reports only the unchanged baseline files `JourneyPrice.tsx` and `PrivacyNotice.tsx`; those unrelated files are not reformatted.
- Separate agents reviewed core selection and UI/paging integration and found no blocking issue.

Reproduce the main gates with `npm test`, `node scripts/check-commuter-presentation.mjs`, `node benchmarks/bikepacking/2026-12-01/replay.mjs` and `npm run build`.

## Live verification and limits

The [compact evidence](evidence/transit-recovery-2026-12-01/summary.json) records exact inputs, changed-source hashes, selected services and verification limits.

The changed planner was exercised headlessly against the existing deployed APIs using the published page's actual capabilities. The ETH Hönggerberg → Zürich Stadelhofen query for **2 December at 07:30 Europe/Zurich** returned a **7.121 km / 21-minute cycling route** and a **32-minute B80 + S3 transit alternative**, departing 07:35 and arriving 08:07. The bicycle accompanies the traveller on transit; this selected station-to-station alternative has no riding section. The bounded initial search retained 38 transit journeys, completed in 38.046 seconds, and made 22 requests with zero request errors. That uncontrolled observation is not a latency improvement claim.

The Zürich HB → Laax GR, posta query for **2 December at 12:30 Europe/Zurich** also retained the full **144.590 km / 422-minute cycling comparison** plus a **132-minute IC3 + B81 + cycling finish** and a 133-minute lower-effort transit option. It completed in 45.576 seconds with 20 requests, zero request errors and no warnings. Compact source/input evidence is retained with this repair. Live API checks do not prove browser painting. The managed preview relay was unavailable, and the cloud browser reached the Site's normal sign-in gate without an existing user session; interactive browser and physical-phone acceptance remain unverified. The owner subsequently identified **Witikon → Leimbach**. The earlier exact map points, 1 December 16:23 time and 30 km/h Bikepacking settings provide a reproducible corridor test; the latest time and preset were not respecified. Bare place names are ambiguous, so the named-place check uses the actually returned **Witikon, Zurich** and **Leimbach, Zürich** suggestions explicitly. The separate name-ranking ambiguity is not silently treated as the cause of the missing-card regression.

A fresh acquisition of the earlier exact **Witikon–Leimbach map points**, **1 December at 16:23**, **Bikepacking, 30 km/h**, retained **10.490 km / 27-minute cycling** and a **38-minute cycling + B91 + B31 + cycling** alternative, arriving 17:10 Swiss time. It retained 513 native transit journeys, three inside the unchanged time allowance; the bounded search remained incomplete. The legacy diagnostic runner exceeded its JSON string-size limit while serializing redundant route geometry, after saving the full acquired graph. A zero-network replay recovered the result and verified all 513 native journey IDs exactly. Accordingly, no full timing or request-error count is claimed for this case; the failure was in evidence serialization, not an observed application exception.

The selected named **Witikon, Zurich → Leimbach, Zürich** suggestions were also checked in **Commuter**, using the earlier **1 December 16:23 / 30 km/h** settings. The result retained **10.514 km / 25-minute cycling** and a **38-minute cycling + S24 + B70 + cycling** alternative, departing 16:37 and arriving 17:15 Swiss time. Transit includes approximately 9.94 riding minutes and 7.06 walking/pushing minutes. Acquisition completed in 34.354 seconds with 51 retained transit journeys. One stop-directory request timed out; the fallback recovered, and the final planner had no warnings. This is not a claim that provider timeouts have been eliminated.

The most useful next check is the owner's Witikon–Leimbach search in the published app with their latest selected time and preset, verifying that cycling is first and a feasible transit choice remains after computation finishes. Missing provider responses and genuinely infeasible journeys remain distinct from recommendation suppression.

## Confirmed publication and GitHub record

Owner-private **Site version 126** published successfully on **1 December 2026 at 21:16:25 Europe/Zurich**. Source: `6770ca9b7c2216f478f5043fe8c1c047574d5126`; deployment: `appgdep_6b0f2b063a98819197400894331a74c4`; environment revision 4. The saved version confirms the same source and archive `sha256:f4f3c89098657f21bb0d4742769f740fd4332bacf93c9d3d7478cbd4a29f0eea`. [Open Re.route](https://bike-train-prototype-victorpolm.tim-gehrunge-2308.chatgpt.site).

GitHub main records this release, its regression journeys, compact evidence and the [complete incremental Site patch](patches/site-v125-to-v126-transit-recovery.patch). Patch SHA-256: `45cac85282695c5793dbac3eb405d72d6b45b1f8f1b68c3f6fd6f6d73af03097`. It applies cleanly with whitespace checking to exact Site v125 `625eb680ed8311d0882be39eb8e042bb997e17fc`; applying it to an isolated index reproduces the complete v126 source tree `ee544cb7f99f9c3790192f4b9235bdecafa4f882` exactly. It is not a patch against the older `prototype-v0/` tree. The validation commands above refer to that exact Site source.

Main's existing application already displays cycling first and lacks the later Commuter selector, so no unrelated application import was performed. Draft PR #3 and `sync/site-v118` remain separate and unchanged. The current main baseline for this record is `9c5beb4005049ed2d40cb555a262aaf9b6743587`. This publication does not claim signed-in browser or physical-phone acceptance.
