# GitHub work retained during the v118 application import

These files preserve the repository's application work before the Site v118 import. They are review material for Part 2, not a second executable application or assertions that every old expectation is still current.

## Immutable sources

- GitHub base: `07926e5e0f244893545f4aaa144cd4056e309eed`.
- Last shared full application synchronization used for the backport delta: `12a74c2f25e7e2908c82cc3c3bd3ad07202fbd0d` (Site v82).
- New Site source: `ba9ea85a651d0ddfbf0983073eba5d27e1dfdeca` (v118).

`application-backports.patch` is the complete, unmodified output of:

```bash
git diff --binary --full-index \
  12a74c2f25e7e2908c82cc3c3bd3ad07202fbd0d \
  07926e5e0f244893545f4aaa144cd4056e309eed \
  -- prototype-v0
```

It covers 63 application paths and is 351,636 bytes. Do not apply it wholesale to v118: the Site independently implements much of that work and deliberately changes some older controls and models.

The 17 files under `src/` and `scripts/` are byte-for-byte snapshots from the GitHub base, with the leading `prototype-v0/` removed. They conservatively retain overlapping regression and presentation checks. The signed-route addition in the old quality-presentation script is already present in v118; that snapshot is included for context, not as a missing feature.

## Work already preserved in the active application

- `prototype-v0/src/bicycleActionRouting.test.ts` remains unchanged. It is the only original application path absent from the Site source.
- The import carries forward the GitHub-only initialization from a saved parked-bicycle record, explicit navigation park/collect persistence, and continuity when resuming after a confirmed action. The three affected runtime files are `App.tsx`, `JourneyNavigation.tsx`, and `bicycleContinuity.ts`.
- `bicycleNavigationContinuity.test.ts` retains focused regression coverage for the continuity merge, including compatibility with the Site's legacy pickup representation.
- Seven other post-v82 GitHub backport files already match v118 exactly; the manifest identifies the preserved source and target hashes.

## Part 2 review

Compare the retained tests with the current application before adapting or moving assertions. Old cycling-placement controls, separate walking limits, objective names, and reservation wording can encode superseded behavior. Conversely, navigation confirmation callbacks, pending-action stage boundaries, busy-state controls, and custody persistence remain valuable checks.

A title comparison found 31 test titles absent from their corresponding v118 files. This is evidence of textual differences, not a claim that equivalent coverage is absent from the complete v118 suite. The committed snapshots, original base commit, and patch are the evidence for the review.

The root instructions, documentation, workflows, tools, and `data/transfers/` are retained unchanged in Part 1. See the parent `HANDOFF.md` and `manifest.json` for the completed import, validation results, and PR.
