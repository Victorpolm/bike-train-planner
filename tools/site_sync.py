#!/usr/bin/env python3
"""Plan a pinned Site application delta without applying, pushing or deploying it."""

from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tempfile


class SyncError(Exception):
    pass


def git(repo: Path, *args: str) -> bytes:
    result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True)
    if result.returncode:
        raise SyncError(f"git {args[0]} failed: {result.stderr.decode(errors='replace').strip()}")
    return result.stdout


def relative(value: str) -> str:
    if not isinstance(value, str) or not value or "\\" in value or "\0" in value:
        raise SyncError("Expected a repository-relative POSIX path")
    if PurePosixPath(value).is_absolute() or any(p in {"", ".", ".."} for p in value.split("/")):
        raise SyncError(f"Invalid relative path: {value}")
    return value


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def commit(repo: Path, value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{40}", value):
        raise SyncError("Source and baseline references must be full commit SHAs")
    resolved = git(repo, "rev-parse", "--verify", value + "^{commit}").decode().strip()
    if resolved != value:
        raise SyncError("Commit reference did not resolve exactly")
    return resolved


def tree(repo: Path, ref: str) -> dict[str, dict[str, str]]:
    result = {}
    for record in git(repo, "ls-tree", "-rz", "--full-tree", ref).split(b"\0"):
        if not record:
            continue
        metadata, raw_path = record.split(b"\t", 1)
        mode, kind, sha = metadata.decode().split()
        path = relative(raw_path.decode())
        result[path] = {"mode": mode, "type": kind, "sha": sha}
    return result


def application_tree(repo: Path, prefix: str) -> str:
    value = git(repo, "rev-parse", "--verify", "HEAD:" + prefix).decode().strip()
    if git(repo, "cat-file", "-t", value).strip() != b"tree":
        raise SyncError("Destination application prefix is not a tree")
    return value


def require_clean_application(repo: Path, prefix: str) -> None:
    if git(repo, "status", "--porcelain=v1", "--untracked-files=all", "--", prefix):
        raise SyncError("Application has uncommitted changes; preserve them before planning or checking")


def artifact_path(repo: Path, value: str) -> Path:
    value = relative(value)
    if not value.startswith("docs/migrations/"):
        raise SyncError("Plan output must be under docs/migrations/")
    target = repo / value
    for path in (target, *target.parents):
        if path == repo:
            break
        if path.is_symlink():
            raise SyncError("Plan output must not traverse a symlink")
    return target


def read_context(repo: Path, config_name: str) -> dict:
    config_path = repo / relative(config_name)
    raw = config_path.read_bytes()
    config = json.loads(raw)
    if config.get("schema_version") != 1:
        raise SyncError("Unsupported configuration schema")
    prefix = relative(config["destination_prefix"])
    baseline = config["baseline"]
    baseline_commit = commit(repo, baseline["github_commit"])
    try:
        git(repo, "merge-base", "--is-ancestor", baseline_commit, "HEAD")
    except SyncError as error:
        raise SyncError("Destination HEAD must descend from the completed baseline import") from error
    manifest_path = relative(baseline["manifest_path"])
    manifest_raw = git(repo, "show", baseline_commit + ":" + manifest_path)
    manifest = json.loads(manifest_raw)
    if manifest.get("source", {}).get("commit_sha", baseline["source_commit"]) != baseline["source_commit"]:
        raise SyncError("Baseline manifest and configured source commit disagree")
    for key in ("directories", "files", "deferred_directories", "deferred_files"):
        for path in config["mapping"][key]:
            relative(path)
    plan_name = relative(config["target"]["plan_path"])
    if plan_name == config_name or PurePosixPath(manifest_path).parent in PurePosixPath(plan_name).parents:
        raise SyncError("Plan output must not overwrite configuration or historical migration records")
    return {
        "config": config,
        "config_sha256": digest(raw),
        "manifest": manifest,
        "baseline_manifest_sha256": digest(manifest_raw),
        "prefix": prefix,
        "plan_path": artifact_path(repo, plan_name),
    }


def forbidden(path: str) -> bool:
    parts = PurePosixPath(path).parts
    blocked = {".git", "node_modules", "dist", "build", "coverage", ".cache", ".next", ".vite", ".turbo", "__pycache__"}
    return any(part in blocked for part in parts) or any(
        (part == ".env" or part.startswith(".env.")) and part != ".env.example"
        for part in parts
    ) or path.endswith((".pyc", ".tsbuildinfo", ".log"))


def under(path: str, directories: list[str]) -> bool:
    return any(path.startswith(directory + "/") for directory in directories)


def regular(entry: dict | None) -> bool:
    return entry is None or entry["type"] == "blob" and entry["mode"] in {"100644", "100755"}


def make_plan(repo: Path, source_repo: Path, context: dict) -> dict:
    config, prefix = context["config"], context["prefix"]
    require_clean_application(repo, prefix)
    base = commit(source_repo, config["baseline"]["source_commit"])
    target = commit(source_repo, config["target"]["source_commit"])
    git(source_repo, "merge-base", "--is-ancestor", base, target)
    before, after = tree(source_repo, base), tree(source_repo, target)
    destination = tree(repo, "HEAD")
    mapping = {}
    for entry in context["manifest"]["file_mappings"]:
        source_path, destination_path = relative(entry["source_path"]), relative(entry["destination_path"])
        if destination_path != prefix + "/" + source_path:
            raise SyncError(f"Unexpected baseline mapping: {source_path}")
        if source_path in mapping:
            raise SyncError(f"Duplicate baseline mapping: {source_path}")
        expected = {"sha": entry["source_blob_sha1"], "mode": entry["source_mode"], "type": "blob"}
        if before.get(source_path) != expected:
            raise SyncError(f"Baseline source provenance mismatch: {source_path}")
        mapping[source_path] = destination_path

    policy = config["mapping"]
    changes, deferred, excluded = [], [], []
    for path in sorted(before.keys() | after.keys()):
        old, new = before.get(path), after.get(path)
        if old == new:
            continue
        item = {"source_path": path, "source_before": old, "source_after": new}
        if forbidden(path):
            excluded.append({**item, "reason": "credential/dependency/cache/build path"})
            continue
        mapped = path in mapping or path in policy["files"] or under(path, policy["directories"])
        if not mapped and (path in policy["deferred_files"] or under(path, policy["deferred_directories"])):
            deferred.append(item)
            continue
        destination_path = prefix + "/" + path if mapped else None
        current = destination.get(destination_path) if destination_path else None
        if not mapped:
            classification = "review-mapping"
        elif not all(regular(entry) for entry in (old, new, current)):
            classification = "review-type"
        elif current == new:
            classification = "already-applied"
        elif new is None:
            classification = "review-deletion"
        elif current == old:
            classification = "incoming"
        else:
            classification = "overlap"
        changes.append({**item, "destination_path": destination_path,
                        "destination_before": current, "classification": classification})

    counts = dict(sorted(Counter(item["classification"] for item in changes).items()))
    managed = set(mapping.values()) | {
        prefix + "/" + path for path in after
        if not forbidden(path) and (path in policy["files"] or under(path, policy["directories"]))
    }
    return {
        "schema_version": 1,
        "kind": "site-sync-plan",
        "source": {"project_id": config["site_project_id"], "base_version": config["baseline"]["site_version"],
                   "target_version": config["target"]["site_version"], "base_commit": base, "target_commit": target},
        "destination": {"head_commit": git(repo, "rev-parse", "HEAD").decode().strip(),
                        "application_tree_sha": application_tree(repo, prefix), "prefix": prefix},
        "config_sha256": context["config_sha256"],
        "baseline_manifest_sha256": context["baseline_manifest_sha256"],
        "changes": changes,
        "deferred_changes": deferred,
        "excluded_changes": excluded,
        "preserved_destination_only": sorted(path for path in destination
                                             if path.startswith(prefix + "/") and path not in managed),
        "counts": counts,
        "next_stage": "apply",
        "application_modified": False,
    }


def validate_plan(repo: Path, context: dict, plan: dict) -> None:
    config = context["config"]
    require_clean_application(repo, context["prefix"])
    if plan.get("schema_version") != 1 or plan.get("kind") != "site-sync-plan":
        raise SyncError("Unsupported plan schema")
    if plan["config_sha256"] != context["config_sha256"] or plan["baseline_manifest_sha256"] != context["baseline_manifest_sha256"]:
        raise SyncError("Stale plan: configuration or baseline manifest changed; regenerate with --refresh")
    if plan["destination"]["prefix"] != context["prefix"] or plan["destination"]["application_tree_sha"] != application_tree(repo, context["prefix"]):
        raise SyncError("Stale plan: destination application changed; regenerate with --refresh")
    if plan["source"]["base_commit"] != config["baseline"]["source_commit"] or plan["source"]["target_commit"] != config["target"]["source_commit"]:
        raise SyncError("Stale plan: pinned source commits changed")


def summary(context: dict, plan: dict) -> dict:
    review_paths = [item["source_path"] for item in plan["changes"]
                    if item["classification"].startswith("review-") or item["classification"] == "overlap"]
    return {
        "status": "valid", "stage": "apply", "target_version": plan["source"]["target_version"],
        "plan": context["config"]["target"]["plan_path"], "counts": plan["counts"],
        "deferred_changes": len(plan["deferred_changes"]), "excluded_changes": len(plan["excluded_changes"]),
        "review_paths": review_paths[:20], "review_path_count": len(review_paths),
        "additional_review_paths_in_plan": max(0, len(review_paths) - 20),
        "application_modified": False,
        "next_action": "Review and apply this pinned delta in a separate task; produce the new current inventory before verification.",
    }


def save_plan(path: Path, plan: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        json.dump(plan, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    temporary.replace(path)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--config", default="docs/migrations/site-sync.json")
    commands = parser.add_subparsers(dest="command", required=True)
    plan_parser = commands.add_parser("plan", help="Generate a read-only pinned source delta")
    plan_parser.add_argument("--source-repo", type=Path, required=True)
    plan_parser.add_argument("--refresh", action="store_true")
    commands.add_parser("status", help="Print the next incomplete stage without reading source files")
    commands.add_parser("check", help="Check that a saved plan still matches the application and policy")
    args = parser.parse_args(argv)
    try:
        repo = args.repo.resolve()
        context = read_context(repo, args.config)
        path = context["plan_path"]
        if args.command == "plan" and args.refresh and path.exists():
            existing = json.loads(path.read_bytes())
            if not isinstance(existing, dict) or existing.get("kind") != "site-sync-plan":
                raise SyncError("Refusing to overwrite an existing file that is not a synchronization plan")
        if args.command == "plan" and (args.refresh or not path.exists()):
            plan = make_plan(repo, args.source_repo.resolve(), context)
            save_plan(path, plan)
        elif path.exists():
            plan = json.loads(path.read_bytes())
            validate_plan(repo, context, plan)
        elif args.command == "status":
            require_clean_application(repo, context["prefix"])
            print(json.dumps({"status": "pending", "stage": "plan", "target_version": context["config"]["target"]["site_version"],
                              "plan": context["config"]["target"]["plan_path"], "application_modified": False,
                              "next_action": "Open the source repository at the pinned commits, run plan, commit the plan and stop."}, indent=2))
            return 0
        else:
            raise SyncError("No saved plan; run plan with the pinned source repository first")
        print(json.dumps(summary(context, plan), ensure_ascii=False, indent=2))
        return 0
    except (SyncError, OSError, ValueError, KeyError, TypeError) as error:
        print(json.dumps({"status": "error", "error": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
