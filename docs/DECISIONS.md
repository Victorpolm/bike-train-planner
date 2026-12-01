# Current decision index

This page keeps the decisions needed for present work. Version, import and verification status belong in [PROJECT_STATE.md](PROJECT_STATE.md) and the [migration workflow](migrations/UPDATE_WORKFLOW.md). A dated report describes its recorded snapshot; it does not establish the current implementation or authorize new work.

The [complete decision journal before condensation](https://github.com/Victorpolm/bike-train-planner/blob/fe3366d65286e81d9beed8d65ca4fd0acba6817f/docs/DECISIONS.md) remains in Git. [Repository history](REPOSITORY_HISTORY.md) explains how to retrieve earlier material. This condensation changes documentation, not application behavior.

## Product and authority

- Build a Switzerland-first bicycle + public-transport journey planner, initially validated through useful journeys in a small pilot area. Facilities and map layers support that journey problem.
- Prefer a responsive web prototype and evidence of routes people would actually use. Repeat planning is a stronger product signal than map views or positive comments.
- The repository is the durable source of truth. The latest explicit owner instruction prevails; otherwise prefer observed code/data over hypotheses. Keep facts, decisions, hypotheses, open questions and parked ideas distinguishable.
- GitHub synchronization and Site publication are separate operations. Preserve the existing audience; external access, new hosting spend and publication changes require their applicable authorization.

## Bicycle custody and feasibility

- Start with a bicycle by default. Possession remains constant unless an explicit **Pick up** or **Leave** action is attached to an intermediate stop. Cycling placement, carriage willingness and traveller profiles never imply a custody change.
- Use the same actual bicycle state for routing, fares, saved journeys and navigation. Physical collection/leaving requires explicit confirmation; reopening a route or recalculating is not confirmation. Reversal and resumption must retain coherent action order and any separate parked-bicycle record.
- Apply the selected all-public-transport bicycle-access scope before pruning and ranking. Unknown permission stays unknown. Prohibited services appear only when explicitly included, with their prohibition visible. Bicycle restrictions and charges do not apply to legs travelled without the bicycle.

See [explicit stop actions](BICYCLE_STOP_ACTIONS_2026-11-26.md) and [journey continuity](JOURNEY_CONTINUITY_2026-10-11.md). The stop-action decision supersedes older descriptions of implicit parking or pickup at transit endpoints.

## Routing, budgets and cycling preferences

- Retain bounded Baseline/Extended planning and disclose sampled coverage. Road-routed cycling durations determine train reachability; a straight-line estimate does not establish a feasible connection.
- Keep data acquisition, route generation, raw attributes, feasibility, ranking and presentation separate. Preserve time, cycling, walking, ascent, boardings, traffic exposure, price and evidence attributes even when a category uses one score. Do not claim a globally optimal journey from a bounded candidate set.
- Respect shared journey budgets, ordered stops, station/transfer allowances and fixed-service constraints across search, visits, edits and navigation. Riding consumes cycling bounds; walking, pushing and carrying use their separate accounting while still consuming elapsed time.
- Compare cycling alternatives under compatible candidates, pace, terrain evidence and constraints. Easy to follow concerns mapped turning decisions; lower traffic stress uses mapped exposure, separation and crossing evidence. Signed-route preferences retain an ordinary alternative when a useful feasible gain is unproven.
- Use **comfortable**, **low-stress** or **infrastructure-preferred** language. Incomplete infrastructure data does not establish objective safety. Numerical allowances, weights and preset contents are version-specific: check the imported code and its regressions before carrying values forward from a release note.

Rationale: [routing](ROUTING.md), [cycling preferences](CYCLING_PATH_PREFERENCES_2026-11-18.md), and [independent walking budgets](FORMATION_AND_WALKING_2026-11-01.md).

## Bicycle evidence and prices

- Keep bicycle permission, ticket requirements, reservation requirements and available capacity distinct. Match evidence to the applicable date, operator, service, bicycle profile and boarded section. Stronger dated restrictions and conflicting evidence must not disappear behind generic defaults.
- Ordinary-bike provision does not prove reservation exemption or remaining space. A missing symbol alone is insufficient. Folding-only exceptions are outside the ordinary-bike scope; accepted bagged carriage retains its preparation conditions and does not imply free travel or no reservation.
- Preserve evidence provenance, review boundaries and missing/expired-data explanations. Local review dates are not automatically publisher expiry dates. Do not silently extend validity or turn downloaded source documents into approved rules.
- Use the exact-journey, profile-adjusted fare as the baseline. Reuse verified same-response offers and a bounded reviewed passenger day-pass catalogue; never apply a discount twice. Preserve ticket conditions, eligible coverage and the baseline alternative.
- Label integration estimates and other provenance accurately. Known partial amounts may remain visible, but incomplete fares cannot become invented totals or win a complete-price comparison. SBB handoff uses supported journey fields and shows profile details for confirmation; it does not invent passenger-transfer or purchase parameters.

Details: [bicycle coverage](BICYCLE_COVERAGE_2026-11-02.md), [packing conditions](BICYCLE_PACKING_AUDIT_2026-11-02.md), and [passenger discounts/SBB handoff](PASSENGER_DISCOUNTS_AND_SBB_2026-11-18.md). Later labelled-estimate decisions supersede earlier blanket instructions to hide integration quotes.

## Journey lifecycle, facilities and data operations

- Preserve scheduled service/fare identities separately from live estimates. Show freshness, unknowns and disruptions explicitly; recheck affected connections rather than presenting stale estimates as current facts.
- Saved itineraries are device-local dated snapshots, not fresh timetable guarantees. Foreground GPS starts with explicit permission. Recalculation is explicit, preserves remaining visits and budgets, and retains the existing journey while a replacement is checked. Do not infer background tracking or automatic rerouting.
- Facility visits must preserve the journey's applicable constraints and recheck feasibility. Mapped proximity, opening hours and equipment are qualified evidence, not verified entrances, security, live stock or free-space availability.
- Bound provider requests, concurrency, retries and cache reuse. Cache keys and invalidation must preserve evidence changes, selected feasibility scopes and relevant input changes. Source loading failures should remain independent where possible.
- Keep credentials server-only and outside Git. Preserve source dates, attribution, licence limits and maintained runtime indexes; a generated or dated file is not inherently disposable.
- **Automatic GitHub tariff-expiry notifications remain paused** until explicitly reauthorized. The manual checker remains available. Pausing notifications does not extend data validity or disable unrelated maintenance.

References: [foreground navigation](GPS_JOURNEY_FOLLOWING_2026-10-10.md), [facility stops](FACILITY_STOPS_AND_CHOICES_2026-10-10.md), [quotas and data quality](DATA_QUALITY_AND_QUOTAS_2026-10-11.md), and the [manual expiry workflow](../.github/workflows/tariff-expiry.yml).

## Parked scope and change discipline

Engine replacement or an OTP trial, nationwide production timetable hosting, Europe expansion, native apps, ticket sales, live bicycle-space availability, bookings, rental/multi-bicycle inventory and social features require separate decisions. Scenic/discovery/sports proposals are not authorization to add unconstrained detours or loops. Privacy, provider rights, licensing and real-device acceptance remain explicit before broader release; see the [launch review](OFFICIAL_CYCLING_AND_LAUNCH_REVIEW_2026-10-11.md).

Make small, reversible changes with relevant regression evidence. Preserve useful GitHub-only work during Site imports. Do not restore superseded controls merely to satisfy an old test title. When evidence changes a decision, update this current index and record the rationale/superseded choice in the relevant focused document. Release-by-release implementation details and test totals belong in their evidence records and Git history, not repeated in every entry document.
