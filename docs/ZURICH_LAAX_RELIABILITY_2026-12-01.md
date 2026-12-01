# Zürich–Laax cycling and B81 reliability — 1 December 2026

**Follow-up correction, 1 December:** the user still could not see the cycling path. The observations below established headless route availability, not usable browser presentation. The subsequent [cycling visibility and B441 follow-up](CYCLING_VISIBILITY_AND_B441_2026-12-01.md) fixes the hidden comparison and a separate fallback-evidence gap.

## Reproduction and established causes

The reported input was reproduced twice with Zürich HB (`8503000`) → Laax GR, posta (`8509786`), **1 December 2026, 13:45 Europe/Zurich**, the current Commuter preset, 30 minutes of riding, unlimited walking and unknown bicycle permissions included. The frozen baseline is private Site v121, `610b68d1659ab50aa4c4559a7fe59969dbe8326e`. The user's exact form selections were not supplied; these are the established default settings and the endpoints used in the preceding Zürich–Laax investigations.

**Fact — B81 evidence depended on cycling readiness.** The cold search spent all four optional investigation calls on full B81 sections for the 15:28, 15:57, 16:27 and 16:57 Swiss departures before the Marcau cycling finish became useful. The selected 15:28 bus was confirmed to Laax posta but unknown when alighting at Marcau. In the repeated search, cached cycling was ready earlier and the same bounded budget included an exact Chur–Marcau query. That response confirmed the same dated bus and section. This was a scheduling defect, not a change in the operator's rule.

**Fact — the complete cycling reference failed twice.** Both BRouter primary/road-profile attempts returned its thread-priority watchdog interruption. Several overlapped other cycling requests from this app. The [official BRouter server at inspected commit ff7b616](https://github.com/abrensch/brouter/blob/ff7b616df988dbd82c9869368638065a7595b11d/brouter-server/src/main/java/btools/server/RouteServer.java) can terminate its oldest request when its worker pool remains full. An identical isolated primary request succeeded in 10.357 seconds and returned 151.098 km. One failed request did not overlap another request from this app, so external load remains a possible cause; self-contention is not asserted as the sole explanation.

**Additional demonstrated defect — investigation deadlines.** Optional bicycle investigations aborted after 12 seconds although the existing server operation permits 28–30 seconds and ordinary connection/detail clients wait 35 seconds. A production request cancelled after 11.980 seconds is consistent with this cutoff, but the two reproduced B81 outcomes above were caused by budget scheduling, not an observed timeout.

## Changes and preserved constraints

- Commuter investigations follow current recommendation winners, including useful permission-relaxed winners for confirmed-only searches. Later unselected departures no longer consume the budget before a winning cycling finish becomes ready. The existing maximum of four upstream calls remains; one full-service check plus an exact two-call section check uses three.
- Other trip styles retain broader bounded investigation, because an unknown-reservation candidate cannot become a Fewer reservations winner until checked. New prohibitions still remove affected journeys and permit investigation of the next candidate.
- All four BRouter call sites share one request queue in the current JavaScript context. Ownership lasts through response-body parsing. Waiting respects the existing phase/search deadline; cancelled or expired queued requests consume no provider attempt. Transit, terrain and the street backup remain independent. Existing active-request limits and request counts are retained.
- Optional OJP investigations use the existing 35-second request envelope. Parent cancellation and the overall search deadline still take precedence.
- No generic B81 allowance, new provider, routing-engine migration, extra evidence budget, relaxed geometry validation or fallback movement assumption was introduced. The ambiguous OSRM pushing-bike backup is still rejected.

Permission, reservations and available capacity remain separate. Exact dated OJP evidence confirms the tested sections; [PostAuto's published rules](https://www.postauto.ch/de/reisen-und-services/reisehinweise-und-reservationen/reisen-mit-velo) still qualify carriage by space and priority. The [2026 route 90.081 timetable](https://widgets.oev-info.ch/publikation/jahresfpl/90.081.pdf) has service-specific exceptions. The displayed no-reservation conclusion retains its existing general-rule attribution; it is not described as an API-confirmed exemption or a space guarantee.

## Live verification

The current client was run twice against the same production APIs after the changes. Both retained a complete **144.590 km / 422-minute** cycling comparison, the Fastest journey with the Marcau cycling finish arriving **16:17 Swiss**, and the Less effort with transit journey to posta arriving **16:18 Swiss**. B81 carriage was confirmed, subject to space, for both selected sections in both runs; live capacity remained unknown.

| Observation | v121 first | v121 repeat | Changed first | Changed repeat |
|---|---:|---:|---:|---:|
| Cycling comparison first ready | Missing | Missing | 9.112 s | 0.016 s |
| First selected bike + transit result | 14.880 s | 2.583 s | 19.588 s | 9.695 s |
| Search complete / deadline | 90.021 s, limited | 23.162 s | 53.093 s | 30.108 s |
| HTTP requests | 48 | 14 | 20 | 9 |
| Failed/cancelled requests | 3 | 2 | 0 | 0 |
| Selected Marcau B81 permission | Unknown | Confirmed | Confirmed | Confirmed |

These are sequential live headless observations, not a controlled speedup estimate or browser/phone latency. Each pair retains process caches; provider/server load is uncontrolled. The queue can delay short connectors behind a long calculation. The verified improvement is route availability and consistent evidence in this case, not universal latency improvement. The compact [evidence summary](evidence/zurich-laax-2026-12-01/summary.json) records inputs, request sequence, source hashes and selected attributes. The small production-derived B81 fixture preserves raw evidence and response hashes for deterministic regressions.

## Regression and release record

New regressions cover delayed/cached cycling with identical evidence budgets; confirmed-only lookahead; promotion after a new ban; an unknown-reservation contender outside Commuter; delayed valid OJP replies; request expiry/cancellation; shared BRouter body ownership; cancelled/expired queued requests; failure recovery; and actual competition between two CyclingClients.

**Verification:** all 1,343 Site source tests, the actual-App Commuter presentation checks and TypeScript/client/Worker production builds pass. The compatible GitHub main backport passes all 810 source tests, formatting, Knip and production builds. Independent review challenged reservation-objective starvation and confirmed conservative queue cancellation/body ownership; the scoped scheduler preserves that contender coverage. Publication provenance is recorded in the GitHub release follow-up. The managed preview relay was unavailable, so interactive browser/phone acceptance is not claimed. Public-provider interruptions and different acquired alighting sections can still produce legitimate unknowns when no exact evidence is available.

GitHub main was inspected at `07926e5e0f244893545f4aaa144cd4056e309eed`. Its older application receives only the compatible shared-BRouter and investigation-timeout backports, with its own tests. The newer exact-section scheduler is present in this Site source; the complete application synchronization remains the existing v118 draft PR, not part of this defect fix.

## Publication receipt

Owner-private **Site version 122** published successfully on **1 December 2026 at 14:01:48 Europe/Zurich**, source **`a70f7c9b8a421800b89316845056229dbb204bd3`**, deployment `appgdep_6b0ec52042e481919774a2d2bd4e1318`, environment revision 4. The Site helper verified the pushed source and matching frontend/Worker archive. The existing URL and owner-only audience are unchanged.

Main’s five application changes are the shared BRouter helper/test, the three compatible older-client call sites, the 35-second TripInfo investigation deadline, and its delayed-reply/cancellation regressions. Main does not contain the newer Site scheduler, whose exact tested source and evidence are identified above; draft PR #3 remains unmerged.
