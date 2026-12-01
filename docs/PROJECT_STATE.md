# Re.route — current project state

Snapshot: **1 December 2026**. This page summarizes current work; release-by-release history remains in Git and dated evidence. An uploaded copy is a snapshot and must not override the repository.

## Repository and migration status

| Item | Current recorded state |
| --- | --- |
| Authoritative repository | `Victorpolm/bike-train-planner`; `main` remains the integration target |
| Open migration | Draft [PR #3](https://github.com/Victorpolm/bike-train-planner/pull/3), branch `sync/site-v118`; not merged at this snapshot |
| Application on that branch | Frozen Site **v118**, with recorded GitHub-preservation merges and formatting/unused-export corrections |
| Next pinned source | Site **v121**; planning target only, not imported |
| Update tooling | Read-only planner and checkpoint at `tools/site_sync.py` and `migrations/site-sync.json` |
| Latest recorded CI before documentation cleanup | [Run #65](https://github.com/Victorpolm/bike-train-planner/actions/runs/46521222001) passed on `fe3366d`; installation, formatting, Knip, JavaScript/Python tests, configured presentation checks and production build |

Exact source/base/parent commits, inventories and intentional differences are in the [v118 handoff](migrations/site-v118/HANDOFF.md) and its manifest. The [update workflow](migrations/UPDATE_WORKFLOW.md) records the v121 target and stage boundaries. These facts do not claim that GitHub `main`, the migration branch and the deployed Site currently contain the same version.

## Implemented product and its limits

- **Journey planning:** bounded Baseline/Extended candidates combine road-routed cycling, walking and dated public transport. Ordered stops, departure/arrival requests and route attributes are retained. Sampling, truncation or timeout can miss a useful journey; an empty result is not proof of infeasibility or global optimality.
- **Bicycle custody:** possession is constant unless the initial status or an explicit Pick up/Leave action changes it. Cycling placement and transit-carriage preferences do not imply parking or pickup. Per-leg eligibility, fares, saved journeys and navigation must respect the same physical status. See [stop actions](BICYCLE_STOP_ACTIONS_2026-11-26.md).
- **Cycling and effort:** routed paths retain duration, distance, ascent and mapped infrastructure/traffic attributes. Walking, riding, pushing/carrying and waiting have distinct meanings. Comfort and stress are proxies from incomplete data, not objective safety guarantees. Current numerical budgets and preset choices belong to the implementation and its tests, not copied historical release notes.
- **Bicycle conditions:** permission, required tickets, reservations and available capacity are separate. Unknown permission remains unknown; selected feasibility scope applies before routing/pruning. Exact dated evidence and scoped, current operator rules need provenance and validity checks.
- **Prices:** passenger, bicycle and reservation amounts remain separate. Exact journey/profile identity, conditions and published-versus-integration provenance matter. Partial amounts do not establish a complete total; bounded offer comparison is not a globally cheapest-ticket guarantee. See [passenger discount decisions](PASSENGER_DISCOUNTS_AND_SBB_2026-11-18.md).
- **Interface and continuity:** map/journey views, saved journeys, explicit navigation/recalculation and timed facility visits exist. GPS is requested explicitly. Saved plans and parked-bicycle records do not prove fresh service availability or an unconfirmed physical action. Manual phone/field acceptance remains distinct from automated tests.
- **Facilities and data:** parking, water, toilets, repairs and food use mapped/source evidence with explicit coverage, access, opening-hour and freshness limits. A facility pin does not verify its entrance, available space, security or current service. Runtime indexes and the maintained transfer feeds are active inputs, not obsolete files merely because their filenames contain dates.

The [decision index](DECISIONS.md) records active constraints. Detailed reports remain evidence for their dated scope; some still describe earlier interfaces and implementation choices.

## Next work

1. **Prepare the v121 plan only.** Refresh the remote branch, run `python3 tools/site_sync.py status`, acquire the two pinned Site source commits, generate/check the plan and commit it. Stop before application edits or checks.
2. **Apply the saved delta in a separate task.** Preserve GitHub-only behavior, review overlaps/deletions and create the new current inventory. The v118 manifest remains reproducible at its pinned historical GitHub snapshot.
3. **Verify the resulting commit.** Observe CI and address one demonstrated failure category at a time. Complete migration-specific checks not covered by that CI, including preservation of action/navigation regressions, relevant frozen journey cases and runtime/source validity.
4. **Finish reconciliation and review.** Align remaining detailed documentation with the imported version, resolve the outstanding preservation review and prepare the merge. The current documentation cleanup does not close those acceptance items or authorize merging/publishing.

The preserved GitHub test/script snapshots and backport patch remain necessary until that review is complete. Do not restore obsolete assertions solely because an old test title disappeared, and do not delete the archive before its useful coverage has been classified.

## Remaining uncertainty and deferred scope

Live provider latency/coverage, exact bicycle evidence on unresolved services, station/bicycle access, field usability and phone navigation acceptance need their own dated evidence. Neither passing CI nor a source import establishes them. Core journey quality and data reliability take priority over new amenities or an engine rewrite.

Capacity/booking, ticket sales, native applications, wider geographic expansion, live parking occupancy, social features and a full replacement routing engine remain outside this synchronization. Existing access, spending and notification decisions remain in force; in particular, automatic tariff-expiry notifications are paused unless explicitly reauthorized.

For earlier results or superseded descriptions, use [repository history](REPOSITORY_HISTORY.md) and task-specific reports. Keep this file focused on current status and the next concrete work.
