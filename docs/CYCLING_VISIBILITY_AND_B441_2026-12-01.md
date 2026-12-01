# Cycling visibility and B441 verification — 1 December 2026

## Correction to the v122 conclusion

The owner still could not see the cycling path after v122 and reported unknown bicycle permission on B441. The preceding release tested the existence of the cycling result, but did not establish that the user could readily see and select it. Its live successful checks must not be described as browser acceptance.

**Observed in source and component execution:** Commuter put a checked cycling comparison inside a closed disclosure whenever it was not a recommendation. The default 30-minute riding cap excludes the much longer Zürich–Laax ride from recommendations. There was no direct cycling-map action, and selecting a reference without a selected transit journey could keep the same map-fit key. The map could therefore retain its previous bounds.

**Fresh frozen-v122 observations:** two Zürich HB → Laax GR, posta searches at 13:45 Europe/Zurich on 1 December retained the complete primary cycling route, 151.098 km / 463 modelled minutes. It was ready after 9.766 and 9.203 seconds. In each run the optional fastbike comparison hit BRouter's interruption watchdog, but the already checked primary route remained available. Search completion was 46.954 / 34.952 seconds. These headless observations include uncontrolled provider/cache conditions and do not measure browser painting. They support preserving the v122 provider recovery and correcting presentation, rather than relaxing route validation.

## Visible checked cycling

A checked comparison is now a permanently visible compact row with distance, duration, its riding-limit qualification, **View cycling map**, and **Cycling details**. Recommended cycling cards also have the direct map action. Selecting it uses the existing complete checked geometry, opens Map on desktop and phone, and fits the map to the selected route. Explicit cycling selection survives subsequent transit updates.

Recommendation eligibility, riding/walking limits and Commuter's two-recommendation limit are unchanged. The long cycling reference is not promoted into an eligible recommendation. Failed path acquisition still reports its actual failure; no straight-line or ambiguous fallback geometry is accepted.

## B441: recover exact evidence after timetable fallback

**Observed defect:** an OJP connection failure switches acquisition to search.ch. Its B441 result contains the structured course number `*Z` and an opaque trip ID, but the adapter discarded them. Bicycle investigation required an OJP reference, so those fallback journeys could remain unverified even when an independent exact query supplied positive evidence.

**Live clean example:** the 14:34 Swiss B441 from Ilanz, Bahnhof/Post to Vella, posta is course `844127`. A full query confirmed that section; its generated Luven, Tegia Alva prefix remained unknown until an independent query confirmed that exact shorter section. TripInfo retained the same course identity but supplied no bicycle attributes. The no-reservation default was already available and is separate from carriage permission.

Retain search.ch's structured identity and OJP's provider course number. A selected fallback journey can use the existing bounded exact-section query, matching course, dated operator, line/category, official endpoint identities and scheduled times against one unique returned service. The query costs two upstream operations within the existing four-operation investigation allowance. Missing, ambiguous, conflicting or different-service evidence does not establish permission. Preserve known bans and raw reservation/capacity conditions; retain recovered proof through same-course timetable refreshes without transferring it to another course.

The captured source response and production-derived regression fixture retain provenance. Controlled planner tests inject the initial 502, then use the actual captured fallback and exact evidence. They distinguish that fault injection from a fresh live failure reproduction.

## Published B441 restrictions

The official [2026 timetable, field 90.441](https://widgets.oev-info.ch/publikation/jahresfpl/90.441.pdf), edition 23 January 2026, includes explicit crossed-bicycle restrictions on particular courses. Its legend says those services do not carry bicycles. [PostAuto's general conditions](https://www.postauto.ch/de/reisen-und-services/reisehinweise-und-reservationen/reisen-mit-velo) qualify other carriage by space and direct travellers to the timetable for exceptions.

The live 17:04 Ilanz service is course `844137`, the same course carrying a no-bicycle symbol in the PDF. A positive bicycle-filter match and empty TripInfo attributes do not explicitly repeal that published restriction. This conflict prevents a blanket B441 allowance. The explicit prohibition now takes precedence and retains its own source alongside the conflicting API observation. The clean 14:34 course is unaffected. Actual bus capacity remains unknown.

The dated rule covers only weekday courses `844101`, `844105`, `844137` and `844141` between 1 and 12 December 2026, with departure/arrival pairs drawn from five independently identified printed rows: Ilanz Bahnhof/Post, Luven Tegia Alva, Cumbel vitg, Morissen Cuschnaus and Vella posta. Course identity, PostAuto business 801, direction, scheduled times and the occupied section must agree. Other dates, weekend courses, reused numbers, reverse direction and unreviewed sections are not inferred. The source monitor tracks the 11 December review deadline and the 12 December runtime boundary; a new timetable edition requires a new review.

## Golden journeys and negative cases

| Case | Required behavior |
|---|---|
| Zürich HB → Laax posta, 1 December 13:45, default Commuter | Checked full cycling remains visible even above the riding limit; View cycling map selects complete geometry and fits its bounds. |
| Ilanz → Vella, B441 course 844127, 1 December 14:34 | Captured search.ch fallback begins uncertain, then exact dated proof confirms carriage subject to available space. No reservation required retains its existing rule attribution. |
| Same course, Ilanz → Luven Tegia Alva | Full-section permission does not automatically authorize an unchecked prefix; obtain proof for the occupied section. |
| Initial OJP 502, allow-uncertain / confirmed-only | Both can recover the same exact proof. Confirmed-only does not display the fallback as eligible before proof. |
| Ilanz → Vella, course 844137, 1 December 17:04 | Official timetable prohibition wins over the conflicting positive filter result; exclude bicycle carriage and show the source disagreement. |
| Wrong course/operator/date/stops/time, ambiguous match, or later identity contradiction | Do not attach or silently restore unrelated permission. Preserve raw evidence for review. |
| Ban arrives after fallback was displayed | Revoke the old visible journey even if a subsequent routing solve is interrupted. |

The user's exact B441 origin, destination and departure were not supplied. These are specifically identified regression journeys, not a claim to have reconstructed that unseen search.

## Verification and publication

The actual-App presentation checks exercise desktop/phone selection handlers and the actual MapView path-drawing function through a recording Leaflet adapter. They test complete geometry, active styling, bounds and retained selection; they are not browser-paint tests. The managed preview relay remains unavailable.

**Verification:** all 1,402 Site source tests pass, including exact-course fallback recovery, published bans, identity revocation, fresh-proof continuity and the published-result guard. The actual-App checks pass 28 panels, 13 selection-handler checks and 5 actual-map checks. TypeScript and targeted formatting pass. The final frontend/Worker production build is a required successful step before committing and packaging this release. Main’s compatible map-fit backport passes 810 tests, targeted formatting and its production build. Source monitoring has no metadata errors or expired assertions on 1 December; its existing review-due items remain visible. The compact [evidence summary](evidence/cycling-b441-2026-12-01/summary.json) records source/capture hashes and measured inputs. Exact publication and post-deployment evidence are recorded with the release receipt in GitHub. GitHub main remains the older application: its compatible map-fit correction can be backported, but the B441 recovery depends on the newer official identity and selected-journey investigation pipeline. A partial helper copy would not verify the actual SLOID responses. The complete application synchronization remains the existing draft PR #3.

## Publication receipt and authoritative repository record

Owner-private **Site version 123** published successfully on **1 December 2026 at 15:03:40 Europe/Zurich**, source **`7feca29d3f59f72edb6ea1c9f1de3a38d91a4c50`**, deployment `appgdep_6b0ed3a9bdd88191b51e2e9d67754093`, environment revision 4. The native saved-version response confirms the same pushed source and archive (`sha256:1afaf0ae63b867d8f7ba03fc0d806a2a616fdf093986b2c17494a53beb2c480b`). Final TypeScript, frontend and Worker production builds succeeded in the source workflow before commit/package/publication. The existing URL and owner-only audience are retained.

Main contains the compatible `prototype-v0/src/MapView.tsx` selection-fit correction, this report, updated README/state/decisions/golden-journey records, compact evidence and the **complete [incremental Site source patch](patches/site-v122-to-v123-cycling-b441.patch)**. The patch is reproducible against exact Site v122 source `a70f7c9b8a421800b89316845056229dbb204bd3`; `git apply --check --whitespace=error-all` passes against that clean baseline. It preserves every source, fixture and documentation change in the release without overwriting the older main application. It is not a patch against `prototype-v0/`. The separate full Site application import remains draft PR #3.

## Post-publication live verification

At **15:03:52 Europe/Zurich**, the final actual planner/client was run with one deliberately injected initial OJP 502 and the recorded search.ch fallback, followed by a **fresh exact-proof request to the deployed v123 server**. This is controlled outage integration with live proof, not a claim that a second actual provider outage occurred.

The selected 14:34 B441 course `844127` changed from uncertain to **confirmed**, retained the same course identity from both providers, displayed **No reservation required** under the existing rule, and retained **Carriage subject to available space** with actual availability unknown. The proof consumed two of the existing four evidence operations. Total counted acquisition operations were five: two for the injected initial OJP request, one captured fallback and two for the live section query.

One further live query returned the 17:04 course `844137` with raw permission `allowed` and basis `ojp-filter`. The actual rule/status pipeline returned **prohibited**, linked the official field 90.441 source and identified the published-timetable prohibition. Both checks passed with exactly two live HTTP requests. The compact [post-deployment capture](evidence/cycling-b441-2026-12-01/postdeployment.json) distinguishes captured, injected and live inputs and contains no credentials.

Actual interactive browser/phone rendering remains unverified because the managed preview relay is unavailable. The validated display evidence consists of actual React handlers and the real MapView drawing code under a recording adapter, not screenshots from a browser.
