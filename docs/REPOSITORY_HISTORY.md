# Repository history and recovery

The root README, project state, decisions and application README are current summaries. Exact previous wording, dated release counts and chronology remain in Git. The immutable [pre-cleanup snapshot, `fe3366d`](https://github.com/Victorpolm/bike-train-planner/tree/fe3366d65286e81d9beed8d65ca4fd0acba6817f) contains the full earlier documents at their original paths. For example:

```bash
git show fe3366d65286e81d9beed8d65ca4fd0acba6817f:docs/DECISIONS.md
```

This cleanup removes two redundant inputs from the current tree. It does not rewrite Git history. Dated technical reports, active regression fixtures, compiled runtime data and migration preservation snapshots remain. The v118 migration is still under review; its preserved GitHub sources are not disposal candidates.

## Original station-transfer ZIP

`Transfer in station.zip` was supplied by the owner, validated against the conversation attachment and merged through PR #2. It contains SBB edition **20260930** (`stops.txt`, `transfers.txt`, `feed_info.txt`), valid **2025-12-14–2026-12-12**.

- Size: **9,064,865 bytes**.
- SHA-256: `170cbc1648b12b8f6adf51200c7cef80b56726a522671327f48ee8c584c1bc22`.
- Git blob SHA-1: `61372cb23aa04f7ca33ffdf8ce1bb2ee7a9c5f15`.

Recover without restoring the bulk dataset to the working tree:

```bash
git show fe3366d65286e81d9beed8d65ca4fd0acba6817f:"Transfer in station.zip" > /tmp/station-transfers-20260930.zip
sha256sum /tmp/station-transfers-20260930.zip
```

The application uses [compiled bundled data](../prototype-v0/server/data/station-transfers.json) and [maintained yearly feeds](../data/transfers/); searches do not open the ZIP. [Intake evidence](STATION_TRANSFER_INTAKE_2026-10-06.md) and [rebuild instructions](STATION_TRANSFER_RUNTIME_2026-10-06.md) preserve its interpretation limits, including excluded service-specific rows.

## Duplicate OJP canary response

The removed `docs/fixtures/ojp-canary-2026-10-11.xml` was byte-for-byte identical to the retained [canonical test fixture](../prototype-v0/src/fixtures/ojp-live-2026-10-11/trip.xml). Documentation now links directly there; tests continue to use it.

- Size: **438,143 bytes**.
- SHA-256: `380fc6480b9321402f11513155dc5c0a249222b2341b002fa7c9190f4c1971a7`.

The small [capture/provenance record](fixtures/ojp-canary-2026-10-11.README.md) remains. The former copy can also be recovered with `git show fe3366d65286e81d9beed8d65ca4fd0acba6817f:docs/fixtures/ojp-canary-2026-10-11.xml`.
