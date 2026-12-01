# Re.route — development guide

A Swiss bicycle + public-transport journey-planning prototype. [Project state](../docs/PROJECT_STATE.md) records the current source, CI, publication status and open work. [Website access](../docs/WEBSITE.md) covers the existing private Site; changing GitHub source does not publish it. Earlier release narratives remain available through [repository history](../docs/REPOSITORY_HISTORY.md).

## Run locally

Use **Node.js 24** and Python 3. From `prototype-v0/`:

```bash
npm ci
cp .env.example .env
npm run dev
```

Open the URL printed by Vite. Basic timetable/cycling searches need no key. Configure optional integrations in the local `.env`:

| Variable | Purpose |
|---|---|
| `OJP_API_KEY` | Server-only OJP bicycle-filter and TripInfo access. |
| `OJP_FARE_API_KEY` | Separate OJP Fare product access, including its itinerary lookup. |
| `SWISS_TIMETABLE_URL` | Optional local national-timetable service; leave empty for live sources only. |
| `SWISS_TIMETABLE_TOKEN` | Matching server-only token when that local service requires one. |

Never prefix secrets with `VITE_`, commit them or put them in browser assets. Vite supplies the development proxy; the production Worker is built at `dist/server/index.js`. `npm run preview` serves frontend assets only; use `npm run dev` for local OJP checks.

The hosted Site needs its own runtime secrets. GitHub Actions secrets are separate and cannot be read back for transfer. Production OJP and fare requests also require the Sites-managed D1 `DB` binding in `.openai/hosting.json`, with schema migrations under `drizzle/`; missing quota storage fails closed. Quota records contain no raw key or journey. See [quota operations](../docs/DATA_QUALITY_AND_QUOTAS_2026-10-11.md).

The optional national-timetable service starts separately from the repository root with `node tools/swiss_timetable.ts /data/swiss.sqlite`. It listens on loopback port 8788; configure `SWISS_TIMETABLE_URL=http://127.0.0.1:8788` and matching tokens if enabled. Data preparation, limitations and checks are in [Swiss implementation](../docs/SWISS_IMPLEMENTATION.md).

## Verify changes

Run from `prototype-v0/`:

```bash
npm run format:check
npm run check:unused
npm test
python3 -m unittest discover -s scripts -p 'test_*.py'
node scripts/check-preferences-presentation.mjs
node scripts/check-facility-presentation.mjs
node scripts/check-continuity-presentation.mjs
node scripts/check-quality-presentation.mjs
node scripts/check-source-presentation.mjs
npm run build
npm run preview
```

`npm run format` applies pinned Prettier formatting to React TSX. Knip checks frontend, Worker, scripts and tests. Tests use deterministic synthetic data and recorded provider responses without network requests. The build checks TypeScript, third-party notices and the source register, then builds frontend and Worker output. [CI](../.github/workflows/verify.yml) runs these offline gates on matching pushes/PRs. Commands here are instructions, not claims that the current revision passes; use [project state](../docs/PROJECT_STATE.md) for observed results.

## Sources and interpretation limits

- GeoAdmin addresses and Transport API stops provide independent place suggestions. OJP adds paired unfiltered/bicycle-filtered journeys and on-demand TripInfo when configured. Public search.ch connections supply dated bicycle notes without a key; Transport API also supplies departure boards.
- BRouter supplies directed cycling geometry and OSM/SRTM-derived attributes. FOSSGIS OSRM is a bounded fallback. Missing elevation, surface or infrastructure evidence remains unknown. Public services have no prototype availability guarantee.
- OSM, reviewed local entries, public SBB station exports, a small tourism pilot and a prepared swissTLM3D index supply facilities. Topographic fountains are not verified drinking water. Floors, entrances, access, opening hours and current availability may be incomplete. Public redistribution terms for the SBB pilot remain a separate review; see [facility sources](../docs/FACILITY_SOURCES_2026-09-30.md).
- Search samples a bounded graph; failure or no result does not prove that a journey is impossible. [Timetable limits](src/searchLimits.ts) include 18 physical calls, 20-second request timeouts and 90 seconds of timetable work per phase. Both requests in an OJP pair count. [Cycling limits](src/cyclingClient.ts) include 32 main requests, 25-second timeouts and 150 seconds of cycling work per phase. Retries, fallback work, caches and rate-limit handling share their respective budgets; cycling and timetable time are accounted separately.
- Keep bicycle presence, permission, tickets, reservations and live capacity distinct. Missing permission is uncertainty unless reviewed evidence applies; live bicycle-space availability is not queried. Transfer times do not establish bicycle access. Road attributes support comfort/infrastructure comparisons, not objective safety claims.

See [mathematical model](../docs/MATHEMATICAL_MODEL.md), [cycling assumptions](../docs/CYCLING_ROUTES.md), [TripInfo coverage](../docs/TRIPINFO_AND_NETWORK_COVERAGE.md) and [experiments](../docs/EXPERIMENTS.md) for detailed contracts and regression evidence. UI defaults and chronological release counts are intentionally maintained outside this setup guide.

## Station-transfer maintenance

The Worker imports the compact bundled `server/data/station-transfers.json` and selects checksummed yearly assets from [`data/transfers/`](../data/transfers/) by operating day. Exact dated OJP evidence takes precedence; uncovered dates, missing platforms and fallbacks remain labelled. The [refresh workflow](../.github/workflows/refresh-transfers.yml) maintains the yearly indexes. To refresh them manually from `prototype-v0/`:

```bash
python3 scripts/refresh-station-transfers.py --output ../data/transfers
```

The bundled historical index comes from owner-supplied SBB edition **20260930**, valid **2025-12-14–2026-12-12**, with **109,116 general minimum-time rules**. Its raw ZIP is retained in Git history, not the current tree. To reproduce that specific index from `prototype-v0/`:

```bash
git show fe3366d65286e81d9beed8d65ca4fd0acba6817f:"Transfer in station.zip" > /tmp/station-transfers-20260930.zip
python3 scripts/import-station-transfers.py /tmp/station-transfers-20260930.zip
```

Verify the archive against the hash in [repository history](../docs/REPOSITORY_HISTORY.md). Route/trip/calendar-scoped rows and stay-on-board relationships remain in the historical source; they are excluded from general minimums and require matching timetable identities. Keep compiled runtime data committed. [Import contract and provenance](../docs/STATION_TRANSFER_RUNTIME_2026-10-06.md).

## Optional audits and experiments

From `prototype-v0/`, deliberately run live maintenance only when needed:

```bash
node --use-env-proxy scripts/audit-facility-sources.mjs
node --use-env-proxy scripts/refresh-tlm-water.mjs
npm run check:tariffs
```

The facility audit reports failed feeds; review the source edition/schema before rebuilding the TLM index. Tariff checks do not extend source validity. [Fare/profile monitoring](../docs/FARES_PROFILES_AND_MONITORING_2026-10-11.md) describes owner-private maintenance and diagnostic reports.

`node scripts/benchmark-permissions.mjs` measures a synthetic local workload. `python3 scripts/motis-pilot.py --motis /absolute/path/to/motis` runs the optional pinned MOTIS 2.11.3 comparison on localhost. Neither establishes national routing performance; see the [review report](../docs/REVIEW_IMPLEMENTATION_2026-09-30.md). Browser/phone acceptance and live provider quality remain separate checks.
