# Re.route — Bike + Train Journey Planner

A Switzerland-first web prototype for journeys combining cycling, walking and public transport. The bicycle accompanies the traveller by default; an explicit initial-status choice or **Pick up / Leave** action at a stop changes possession. The planner makes time, effort, bicycle conditions, prices and missing evidence visible.

The repository is the source of truth for implementation and durable project knowledge. Site publication, import into a GitHub branch and merge into `main` are separate events. See [current state](docs/PROJECT_STATE.md) for the active version and remaining work.

## Run the prototype

Use Node.js 24:

```bash
cd prototype-v0
npm ci
npm run dev
```

The [application guide](prototype-v0/README.md) covers local environment variables, provider setup, checks, builds and data maintenance. Keep credentials server-side and out of Git. A successful local build is not a production deployment or a live-provider acceptance result.

## Read only what the task needs

| Document | Purpose |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Working rules, change discipline and verification |
| [PROJECT_STATE.md](docs/PROJECT_STATE.md) | Current implementation/migration status, evidence and next work |
| [DECISIONS.md](docs/DECISIONS.md) | Active decisions, constraints and deliberately deferred scope |
| [Application guide](prototype-v0/README.md) | Run, configure and maintain the prototype |
| [Update workflow](docs/migrations/UPDATE_WORKFLOW.md) | Resume the Site-to-GitHub update one bounded stage at a time |

Open detailed documents when their subject is relevant:

- Product and architecture: [PRODUCT](docs/PRODUCT.md), [ARCHITECTURE](docs/ARCHITECTURE.md), [ROUTING](docs/ROUTING.md), [MATHEMATICAL_MODEL](docs/MATHEMATICAL_MODEL.md).
- Bicycle custody: [explicit stop actions](docs/BICYCLE_STOP_ACTIONS_2026-11-26.md) and [journey continuity](docs/JOURNEY_CONTINUITY_2026-10-11.md).
- Data and evidence: [DATA_SOURCES](docs/DATA_SOURCES.md), [bicycle/OJP evidence](docs/BICYCLE_PERMISSION_AND_OJP.md), [EXPERIMENTS](docs/EXPERIMENTS.md).
- Interface: [editing guide](docs/INTERFACE_EDITING.md), [results and map](docs/RESULTS_AND_MAP.md).

Detailed reports describe their stated version and observation date. Check current code and decisions before treating an old model, interface description, tariff or test count as current.

## Updating GitHub

The existing migration uses [PR #3](https://github.com/Victorpolm/bike-train-planner/pull/3) and `sync/site-v118`. Begin with:

```bash
python3 tools/site_sync.py status
```

The [workflow](docs/migrations/UPDATE_WORKFLOW.md) separates planning, applying changes, verification and final reconciliation. Source pins and mappings live in `docs/migrations/site-sync.json`; the migration records preserve exact hashes and intentional differences. Do not repeat an import or substitute a newer Site version without updating the pinned plan.

## Keep project memory small and accurate

These entry documents summarize current facts and decisions. Update them in place rather than adding another release chronology. Keep detailed evidence only where it supports a current behavior, regression, source or unresolved question; link it instead of copying it into several summaries.

Use explicit **fact**, **decision**, **hypothesis**, **open question** and **parked/rejected** status where ambiguity matters. Observed code/data and the latest explicit owner instruction take precedence over historical proposals.

Previous wording and removed historical inputs remain recoverable through Git; [repository history](docs/REPOSITORY_HISTORY.md) explains the relevant snapshot and canonical fixture. Runtime indexes, active tests/fixtures and migration evidence still awaiting review remain part of the repository.
