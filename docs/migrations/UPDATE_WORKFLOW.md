# Updating the application from a pinned Site version

## Current checkpoint

The imported application is v118, with the preserved GitHub behavior and subsequent formatting/export fixes. Its verified GitHub snapshot is `8fa647a6a39ec5407f31fb3f1fc85ab407e76115`; [CI run 46472972823](https://github.com/Victorpolm/bike-train-planner/actions/runs/46472972823) passed all configured checks. The next target is v121 at `610b68d1659ab50aa4c4559a7fe59969dbe8326e`.

`site-sync.json` holds the pins and mappings. It does not claim that its target is imported. The application remains on the existing `sync/site-v118` branch / draft PR #3. This tooling change does not complete the outstanding preservation review or documentation reconciliation.

## Start each session with one small command

```bash
python3 tools/site_sync.py status
```

Read this workflow and the returned checkpoint, then the relevant migration handoff. Refresh the remote branch and CI before making repository changes. Keep each session to one stage below. Do not repeat successful checks on unchanged application inputs or print full manifests/source files into chat.

| Stage | Work | Durable stopping point |
| --- | --- | --- |
| Plan | Open the Site Git source, inspect the pinned source delta programmatically, and list overlaps/deletions/unmapped paths. | Commit `plan.json`; stop before application edits, dependency installation or app tests. |
| Apply | Recheck the saved plan, apply the listed delta, review its overlaps and deletions, and preserve GitHub-only changes. | Commit the application and a new current manifest/verifier/handoff; stop after one push. |
| Verify | Observe that commit's CI and run only migration checks it does not cover. | Record results; if a gate fails, handle one demonstrated failure category in the next bounded task. |
| Finish | Complete preservation/documentation review and reconcile project knowledge with the imported version. | Final review, followed by merge only when authorized. |

## Plan a version without importing it

Obtain the Site source through the supported Sites access workflow. Keep credentials in session memory and never store them in this repository or the checkpoint. Fetch both full source SHAs in `site-sync.json`; use the source Git repository, not a deployment archive. No Site push or deployment is needed.

```bash
python3 tools/site_sync.py plan --source-repo /absolute/path/to/site-source
python3 tools/site_sync.py check
```

The planner uses Git object IDs and the historical baseline manifest; it does not load whole application files into chat. It writes only the configured plan under `docs/migrations/`, never application files. It has no apply, commit, push, credential, CI-trigger or deployment operation.

Console output is bounded to counts and at most 20 review paths; the complete list stays in the plan file. The destination must descend from the completed import. A refresh refuses to overwrite the configuration, historical migration directory or an existing unrelated file.

The plan records both source commits, the current destination application tree, file blob IDs/modes, mapping/configuration hashes and the next stage. Its classifications mean:

- `incoming`: the destination still matches the previous source; includes a new file whose destination is absent.
- `already-applied`: the destination already matches the target source.
- `overlap`: both sides differ from the previous source. This requires review; it is not proof of a Git conflict.
- `review-deletion`: the source removed a file. Review the destination before deleting anything.
- `review-mapping` / `review-type`: an unknown path or unsupported object type needs an explicit decision.

Deferred documentation/benchmark changes and forbidden credential/dependency/build paths are listed separately. Destination-only files are preserved; their absence from Site source is not permission to delete them. The planner classifies file paths and Git objects; it is not a content-level secrets scanner or a substitute for reviewing incoming changes.

`check` verifies the application **tree**, not just the repository head. Committing a plan or unrelated documentation therefore does not invalidate it. Application changes, dirty application files or mapping/configuration changes do invalidate it. Inspect those changes before explicitly regenerating with `plan --refresh`. A valid existing plan is reused without overwriting it.

## Applying and advancing the checkpoint

The application stage remains a separate task. Recheck the plan immediately before edits, use its exact source commits, and review overlaps in a three-way comparison. Do not copy v121 over the entire application or restore old exports/formatting blindly.

Keep `docs/migrations/site-v118/` as historical evidence reproducible at its pinned GitHub snapshot. It is not a current-tree verifier after the application changes. The apply stage creates a new v121 inventory/verifier and records all retained source differences. Only after that application state is committed and verified should a later task advance `baseline` to v121 and choose the next target. Never advance it merely because a plan exists or a build passes.

Acquiring source access, resolving meaningful overlaps, updating the current inventory and publishing GitHub commits still require their respective tools/review. This first helper automates planning and stale-plan checks; it does not claim unattended synchronization.

## Planner verification

```bash
python3 -m unittest discover -s tools -p test_site_sync.py
```

Tests use temporary synthetic Git repositories, including both-sided changes, deletion/type/mapping review, dirty/stale application states and documentation-only commits. They do not require Site credentials or run the application suite.

The initial tooling change passed all 13 fixture tests and the existing 703-file v118 manifest verifier. Independent review checked provenance, classification, stale-plan handling and protected output paths. The application tree is unchanged; no v121 plan or import is claimed by this tooling checkpoint.

## Next-chat prompt

> Prepare the v121 synchronization plan only. Read `docs/migrations/UPDATE_WORKFLOW.md`, run `python3 tools/site_sync.py status`, acquire the pinned Site source and run the planner. Refresh PR #3 and preserve later work. I authorize committing the plan to the existing branch. Report counts and review paths, then stop before applying changes or running application checks.
