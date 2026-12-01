#!/usr/bin/env python3
"""Verify the committed Part 1 inventory without the Site checkout or dependencies."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import subprocess
import sys


def main() -> int:
    manifest_path = Path(__file__).resolve().with_name("manifest.json")
    root = manifest_path.parents[3]
    manifest = json.loads(manifest_path.read_text())
    groups = (
        "file_mappings",
        "additional_application_files",
        "preserved_files",
        "preservation_artifacts",
    )
    checked: dict[str, str] = {}
    errors: list[str] = []
    for group in groups:
        for entry in manifest[group]:
            relative = entry["destination_path"]
            path = root / relative
            if Path(relative).is_absolute() or ".." in Path(relative).parts:
                errors.append(f"Invalid repository-relative path: {relative}")
                continue
            expected = entry["destination_sha256"]
            if relative in checked and checked[relative] != expected:
                errors.append(f"Conflicting inventory hashes: {relative}")
                continue
            checked[relative] = expected
            if not path.is_file() or path.is_symlink():
                errors.append(f"Missing regular file: {relative}")
                continue
            if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
                errors.append(f"SHA-256 mismatch: {relative}")
            actual_mode = "100755" if path.stat().st_mode & 0o111 else "100644"
            if actual_mode != entry["destination_mode"]:
                errors.append(f"Executable mode mismatch: {relative}")

    tracked = set(subprocess.check_output(
        ["git", "ls-files", "-z", "--", "prototype-v0"], cwd=root
    ).decode().rstrip("\0").split("\0"))
    expected_app = {path for path in checked if path.startswith("prototype-v0/")}
    for path in sorted(tracked - expected_app):
        errors.append(f"Application file not inventoried: {path}")
    for path in sorted(expected_app - tracked):
        errors.append(f"Application file not tracked: {path}")

    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print(json.dumps({
        "status": "verified",
        "files": len(checked),
        "application_files": len(expected_app),
        "source_commit": manifest["source"]["commit_sha"],
        "base_commit": manifest["destination"]["base_commit_sha"],
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
