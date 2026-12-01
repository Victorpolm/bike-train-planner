#!/usr/bin/env python3
"""Exercise the synchronization planner against isolated Git repositories."""

from __future__ import annotations

import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().with_name("site_sync.py")
CONFIG_PATH = "docs/migrations/site-sync.json"
MANIFEST_PATH = "docs/migrations/site-v118/manifest.json"
PLAN_PATH = "docs/migrations/site-v121/plan.json"


class SiteSyncTests(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory(
            prefix="site-sync-test-", dir=SCRIPT.parents[2]
        )
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.source = self.root / "source"
        self.destination = self.root / "destination"
        self.env = os.environ.copy()
        self.env.update(
            GIT_CONFIG_NOSYSTEM="1",
            GIT_CONFIG_GLOBAL=os.devnull,
            PYTHONDONTWRITEBYTECODE="1",
        )
        for repo in (self.source, self.destination):
            repo.mkdir()
            self.git(repo, "init", "--quiet", "--initial-branch=main")
            self.git(repo, "config", "user.name", "Sync Fixture")
            self.git(repo, "config", "user.email", "fixture@example.invalid")
            self.git(repo, "config", "core.autocrlf", "false")
            self.git(repo, "config", "core.filemode", "true")

        self.write(
            self.destination,
            "prototype-v0/src/legacy.ts",
            'export const legacy = "before the completed import";\n',
        )
        self.pre_import_destination = self.commit(self.destination, "Before application import")

        self.base_files = {
            "package.json": '{"name":"fixture","private":true}\n',
            "src/incoming.ts": 'export const incoming = "base";\n',
            "src/overlap.ts": 'export const overlap = "base";\n',
            "src/already.ts": 'export const already = "base";\n',
            "src/removed.ts": 'export const removed = "base";\n',
            "src/unchanged.ts": 'export const unchanged = "base";\n',
        }
        for name, content in self.base_files.items():
            self.write(self.source, name, content)
        self.write(self.source, "README.md", "Historical source prose\n")
        self.write(self.source, "project-documentation/release.md", "v118\n")
        self.base_source = self.commit(self.source, "Source baseline")

        for name, content in self.base_files.items():
            self.write(self.destination, "prototype-v0/" + name, content)
        self.write(
            self.destination,
            "prototype-v0/src/overlap.ts",
            'export const overlap = "GitHub preservation";\n',
        )
        self.write(
            self.destination,
            "prototype-v0/src/already.ts",
            'export const already = "target";\n',
        )
        self.write(
            self.destination,
            "prototype-v0/src/github-only.ts",
            'export const retained = "destination only";\n',
        )
        self.write(
            self.destination,
            "prototype-v0/README.md",
            "Retain GitHub application instructions independently of source prose.\n",
        )
        self.write(
            self.destination,
            ".gitignore",
            "prototype-v0/node_modules/\nprototype-v0/dist/\n",
        )
        self.manifest = {
            "file_mappings": [
                {
                    "source_path": name,
                    "source_blob_sha1": self.git(
                        self.source, "rev-parse", f"{self.base_source}:{name}"
                    ),
                    "source_mode": "100644",
                    "destination_path": "prototype-v0/" + name,
                }
                for name in sorted(self.base_files)
            ]
        }
        self.write_json(self.destination, MANIFEST_PATH, self.manifest)
        self.base_destination = self.commit(self.destination, "Imported baseline")

        self.write(self.source, "src/incoming.ts", 'export const incoming = "target";\n')
        self.write(self.source, "src/overlap.ts", 'export const overlap = "Site target";\n')
        self.write(self.source, "src/already.ts", 'export const already = "target";\n')
        self.write(self.source, "src/new.ts", 'export const added = true;\n')
        (self.source / "src/removed.ts").unlink()
        self.target_source = self.commit(self.source, "Source target")
        self.config = {
            "schema_version": 1,
            "site_project_id": "fixture",
            "destination_prefix": "prototype-v0",
            "baseline": {
                "site_version": 118,
                "source_commit": self.base_source,
                "github_commit": self.base_destination,
                "manifest_path": MANIFEST_PATH,
            },
            "target": {
                "site_version": 121,
                "source_commit": self.target_source,
                "plan_path": PLAN_PATH,
            },
            "mapping": {
                "directories": ["src"],
                "files": ["package.json"],
                "deferred_directories": ["project-documentation"],
                "deferred_files": ["README.md"],
            },
        }
        self.save_config()
        self.commit(self.destination, "Configure synchronization")

    def git(self, repo: Path, *args: str) -> str:
        result = subprocess.run(
            ["git", "-C", str(repo), *args],
            env=self.env,
            text=True,
            capture_output=True,
            check=True,
        )
        return result.stdout.strip()

    @staticmethod
    def write(repo: Path, name: str, content: str | bytes) -> None:
        path = repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content.encode() if isinstance(content, str) else content)

    def write_json(self, repo: Path, name: str, content: object) -> None:
        self.write(repo, name, json.dumps(content, indent=2) + "\n")

    def save_config(self) -> None:
        self.write_json(self.destination, CONFIG_PATH, self.config)

    def commit(self, repo: Path, message: str) -> str:
        self.git(repo, "add", "--all", "--force")
        self.git(repo, "commit", "--quiet", "--message", message)
        return self.git(repo, "rev-parse", "HEAD")

    def update_source_target(self) -> None:
        self.target_source = self.commit(self.source, "Additional source changes")
        self.config["target"]["source_commit"] = self.target_source
        self.save_config()
        self.commit(self.destination, "Pin additional source changes")

    def cli(self, *args: str, success: bool = True) -> dict:
        result = subprocess.run(
            [
                sys.executable,
                str(SCRIPT),
                "--repo",
                str(self.destination),
                "--config",
                CONFIG_PATH,
                *args,
            ],
            cwd=self.root,
            env=self.env,
            text=True,
            capture_output=True,
        )
        if success:
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            payload = result.stdout
        else:
            self.assertNotEqual(result.returncode, 0, result.stdout)
            payload = result.stderr
        try:
            decoded = json.loads(payload)
        except json.JSONDecodeError:
            self.fail(f"Expected a JSON command result: {payload!r}")
        self.assertIsInstance(decoded, dict)
        return decoded

    def plan(self, *, refresh: bool = False, success: bool = True) -> dict:
        args = ["plan", "--source-repo", str(self.source)]
        if refresh:
            args.append("--refresh")
        self.cli(*args, success=success)
        if not success:
            return {}
        return json.loads((self.destination / PLAN_PATH).read_text())

    @staticmethod
    def indexed_changes(plan: dict) -> dict:
        return {item["source_path"]: item for item in plan["changes"]}

    def app_snapshot(self) -> dict:
        return {
            str(path.relative_to(self.destination)): (path.read_bytes(), path.stat().st_mode)
            for path in (self.destination / "prototype-v0").rglob("*")
            if path.is_file()
        }

    def test_three_way_classification_preserves_application_and_git_state(self) -> None:
        before = self.app_snapshot()
        head = self.git(self.destination, "rev-parse", "HEAD")
        index = self.git(self.destination, "write-tree")
        plan = self.plan()
        changes = self.indexed_changes(plan)
        self.assertEqual(
            {name: item["classification"] for name, item in changes.items()},
            {
                "src/incoming.ts": "incoming",
                "src/overlap.ts": "overlap",
                "src/already.ts": "already-applied",
                "src/new.ts": "incoming",
                "src/removed.ts": "review-deletion",
            },
        )
        self.assertIsNone(changes["src/new.ts"]["source_before"])
        self.assertIsNone(changes["src/removed.ts"]["source_after"])
        self.assertEqual(plan["source"]["base_commit"], self.base_source)
        self.assertEqual(plan["source"]["target_commit"], self.target_source)
        self.assertEqual(plan["kind"], "site-sync-plan")
        self.assertEqual(plan["next_stage"], "apply")
        self.assertIn("prototype-v0/src/github-only.ts", json.dumps(plan["preserved_destination_only"]))
        self.assertIn("prototype-v0/README.md", plan["preserved_destination_only"])
        self.assertEqual(plan["config_sha256"], hashlib.sha256((self.destination / CONFIG_PATH).read_bytes()).hexdigest())
        self.assertEqual(before, self.app_snapshot())
        self.assertEqual(head, self.git(self.destination, "rev-parse", "HEAD"))
        self.assertEqual(index, self.git(self.destination, "write-tree"))
        self.assertEqual(self.git(self.destination, "ls-files", "--others", "--exclude-standard"), PLAN_PATH)

    def test_mapping_policy_separates_deferred_forbidden_unknown_and_symlink(self) -> None:
        self.write(self.source, "README.md", "Updated source prose\n")
        self.write(self.source, "project-documentation/release.md", "v121\n")
        self.write(self.source, "unknown.config", "Review this mapping\n")
        self.write(self.source, "src/.env", "fixture placeholder\n")
        self.write(self.source, "node_modules/package/index.js", "fixture dependency\n")
        self.write(self.source, "src/.cache/result.json", "{}\n")
        self.write(self.source, ".env.example", "EXAMPLE_VALUE=\n")
        (self.source / "src/link.ts").symlink_to("incoming.ts")
        self.config["mapping"]["files"].append(".env.example")
        self.update_source_target()
        plan = self.plan()
        changes = self.indexed_changes(plan)
        self.assertEqual(changes["unknown.config"]["classification"], "review-mapping")
        self.assertIsNone(changes["unknown.config"]["destination_path"])
        self.assertEqual(changes["src/link.ts"]["classification"], "review-type")
        self.assertEqual(changes["src/link.ts"]["source_after"]["mode"], "120000")
        self.assertEqual(changes[".env.example"]["classification"], "incoming")
        self.assertEqual(
            {item["source_path"] for item in plan["deferred_changes"]},
            {"README.md", "project-documentation/release.md"},
        )
        excluded = {item["source_path"]: item for item in plan["excluded_changes"]}
        for path in ("src/.env", "node_modules/package/index.js", "src/.cache/result.json"):
            self.assertIn(path, excluded)
            self.assertTrue(excluded[path].get("reason"))
            self.assertNotIn(path, changes)

    def test_plan_status_and_check_survive_plan_and_documentation_commits(self) -> None:
        self.assertEqual(self.cli("status")["stage"], "plan")
        self.assertFalse((self.destination / PLAN_PATH).exists())
        plan = self.plan()
        saved = self.destination / PLAN_PATH
        before = saved.read_bytes(), saved.stat().st_mtime_ns
        self.plan()
        self.assertEqual(before, (saved.read_bytes(), saved.stat().st_mtime_ns))
        self.assertEqual(self.cli("status")["stage"], "apply")
        self.assertEqual(self.cli("check")["status"], "valid")
        self.commit(self.destination, "Persist synchronization plan")
        self.write(self.destination, "docs/unrelated.md", "Unrelated documentation\n")
        self.commit(self.destination, "Update documentation only")
        self.assertNotEqual(plan["destination"]["head_commit"], self.git(self.destination, "rev-parse", "HEAD"))
        self.assertEqual(self.cli("check")["status"], "valid")
        self.assertEqual(before, (saved.read_bytes(), saved.stat().st_mtime_ns))

    def test_plan_rejects_unstaged_staged_and_untracked_application_changes(self) -> None:
        tracked = "prototype-v0/src/incoming.ts"
        untracked = self.destination / "prototype-v0/src/local-only.ts"
        for kind in ("unstaged", "staged", "untracked"):
            with self.subTest(kind=kind):
                if kind == "untracked":
                    untracked.write_text("Preserve uncommitted work\n")
                else:
                    self.write(self.destination, tracked, "Preserve uncommitted work\n")
                    if kind == "staged":
                        self.git(self.destination, "add", tracked)
                before = self.app_snapshot()
                self.plan(success=False)
                self.assertEqual(before, self.app_snapshot())
                self.assertFalse((self.destination / PLAN_PATH).exists())
                self.git(self.destination, "restore", "--staged", "--worktree", "--", tracked)
                untracked.unlink(missing_ok=True)

    def test_check_rejects_dirty_application_but_allows_ignored_dependencies(self) -> None:
        self.plan()
        self.write(self.destination, "prototype-v0/node_modules/fixture/index.js", "Installed dependency\n")
        self.assertEqual(self.cli("check")["status"], "valid")
        self.write(self.destination, "prototype-v0/src/local-only.ts", "Untracked local work\n")
        saved = (self.destination / PLAN_PATH).read_bytes()
        self.cli("check", success=False)
        self.plan(refresh=True, success=False)
        self.assertEqual(saved, (self.destination / PLAN_PATH).read_bytes())

    def test_application_commit_makes_plan_stale_until_explicit_refresh(self) -> None:
        original = self.plan()
        saved = (self.destination / PLAN_PATH).read_bytes()
        self.write(self.destination, "prototype-v0/src/incoming.ts", 'export const incoming = "new GitHub work";\n')
        self.commit(self.destination, "Preserve subsequent application work")
        self.cli("check", success=False)
        self.plan(success=False)
        self.assertEqual(saved, (self.destination / PLAN_PATH).read_bytes())
        refreshed = self.plan(refresh=True)
        self.assertNotEqual(original["destination"]["application_tree_sha"], refreshed["destination"]["application_tree_sha"])
        self.assertEqual(self.indexed_changes(refreshed)["src/incoming.ts"]["classification"], "overlap")
        self.assertEqual(self.cli("check")["status"], "valid")

    def test_mapping_configuration_changes_invalidate_saved_plan(self) -> None:
        original = self.plan()
        self.config["mapping"]["deferred_files"].append("another-report.md")
        self.save_config()
        self.cli("check", success=False)
        self.plan(success=False)
        refreshed = self.plan(refresh=True)
        self.assertNotEqual(original["config_sha256"], refreshed["config_sha256"])
        self.assertEqual(self.cli("check")["status"], "valid")

    def test_target_must_descend_from_pinned_source_baseline(self) -> None:
        tree = self.git(self.source, "rev-parse", "HEAD^{tree}")
        unrelated = self.git(self.source, "commit-tree", tree, "-m", "Unrelated history")
        self.config["target"]["source_commit"] = unrelated
        self.save_config()
        self.plan(success=False)
        self.assertFalse((self.destination / PLAN_PATH).exists())

    def test_destination_must_descend_from_completed_import(self) -> None:
        current = self.git(self.destination, "rev-parse", "HEAD")
        configuration = (self.destination / CONFIG_PATH).read_bytes()
        tree = self.git(self.destination, "rev-parse", "HEAD^{tree}")
        unrelated = self.git(self.destination, "commit-tree", tree, "-m", "Unrelated destination history")
        for label, revision in (
            ("older checkout lacking imported files", self.pre_import_destination),
            ("same application tree but unrelated history", unrelated),
        ):
            with self.subTest(destination=label):
                self.git(self.destination, "checkout", "--quiet", "--detach", revision)
                self.write(self.destination, CONFIG_PATH, configuration)
                before = self.app_snapshot()
                self.plan(success=False)
                self.assertFalse((self.destination / PLAN_PATH).exists())
                self.assertEqual(before, self.app_snapshot())
                # These repositories contain only this test's synthetic files.
                self.git(self.destination, "checkout", "--quiet", "--force", "--detach", current)

    def test_manifest_mapping_must_match_frozen_source_and_destination_prefix(self) -> None:
        for field, value in (
            ("source_blob_sha1", "0" * 40),
            ("destination_path", "elsewhere/incoming.ts"),
        ):
            with self.subTest(field=field):
                bad = copy.deepcopy(self.manifest)
                bad["file_mappings"][0][field] = value
                self.write_json(self.destination, MANIFEST_PATH, bad)
                bad_commit = self.commit(self.destination, "Invalid manifest fixture")
                self.config["baseline"]["github_commit"] = bad_commit
                self.save_config()
                self.plan(success=False)
                self.assertFalse((self.destination / PLAN_PATH).exists())

    def test_plan_output_rejects_traversal_nonmigration_paths_and_symlinks(self) -> None:
        for path in ("../escaped.json", "prototype-v0/plan.json"):
            with self.subTest(path=path):
                self.config["target"]["plan_path"] = path
                self.save_config()
                self.plan(success=False)
        self.assertFalse((self.root / "escaped.json").exists())
        self.assertFalse((self.destination / "prototype-v0/plan.json").exists())
        self.config["target"]["plan_path"] = PLAN_PATH
        self.save_config()
        outside = self.root / "outside"
        outside.mkdir()
        parent = (self.destination / PLAN_PATH).parent
        parent.parent.mkdir(parents=True, exist_ok=True)
        parent.symlink_to(outside, target_is_directory=True)
        self.plan(success=False)
        self.assertFalse((outside / "plan.json").exists())
        parent.unlink()
        parent.mkdir()
        external_file = outside / "keep.json"
        external_file.write_text("Preserve this file\n")
        (self.destination / PLAN_PATH).symlink_to(external_file)
        self.plan(refresh=True, success=False)
        self.assertEqual(external_file.read_text(), "Preserve this file\n")

    def test_refresh_cannot_overwrite_configuration_history_or_unrelated_json(self) -> None:
        historical_new = "docs/migrations/site-v118/new-plan.json"
        unrelated = "docs/migrations/site-v121/existing-record.json"
        self.write_json(self.destination, unrelated, {"keep": "Unrelated migration evidence"})
        for name in (CONFIG_PATH, MANIFEST_PATH, historical_new, unrelated):
            with self.subTest(output=name):
                self.config["target"]["plan_path"] = name
                self.save_config()
                output = self.destination / name
                original = output.read_bytes() if output.exists() else None
                configuration = (self.destination / CONFIG_PATH).read_bytes()
                manifest = (self.destination / MANIFEST_PATH).read_bytes()
                self.plan(refresh=True, success=False)
                if original is None:
                    self.assertFalse(output.exists())
                else:
                    self.assertEqual(original, output.read_bytes())
                self.assertEqual(configuration, (self.destination / CONFIG_PATH).read_bytes())
                self.assertEqual(manifest, (self.destination / MANIFEST_PATH).read_bytes())

    def test_binary_addition_is_planned_without_reading_blob_as_text(self) -> None:
        data = b"\x00\xff\xfe\x80fixture binary payload\n"
        self.write(self.source, "src/new asset.bin", data)
        self.update_source_target()
        plan = self.plan()
        change = self.indexed_changes(plan)["src/new asset.bin"]
        self.assertEqual(change["classification"], "incoming")
        self.assertEqual(change["source_after"]["sha"], self.git(self.source, "rev-parse", f"{self.target_source}:src/new asset.bin"))
        self.assertNotIn("fixture binary payload", (self.destination / PLAN_PATH).read_text())
        self.assertFalse((self.destination / "prototype-v0/src/new asset.bin").exists())


if __name__ == "__main__":
    unittest.main()
