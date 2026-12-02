from __future__ import annotations

import fnmatch
import re
from pathlib import Path

import yaml

from pr_pilot.config import PROFILES_DIR


class RepoProfile:
    """Minimal repo-specific config: maps file path globs or `[area]` title tags -> module tags."""

    def __init__(self, area_rules: list[tuple[str, list[str]]] | None = None, review_prompt: str = "") -> None:
        self.area_rules = area_rules or []
        self.review_prompt = review_prompt

    def classify_areas(self, file_paths: list[str], title: str = "") -> list[str]:
        if file_paths and self.area_rules:
            counts: dict[str, int] = {}
            for fp in file_paths:
                for area, patterns in self.area_rules:
                    if any(fnmatch.fnmatch(fp, pat) or fp.startswith(pat.rstrip("*")) for pat in patterns):
                        counts[area] = counts.get(area, 0) + 1
            if counts:
                return [a for a, _ in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:3]]

        if file_paths:
            areas: list[str] = []
            for fp in file_paths:
                parts = fp.strip("/").split("/")
                tag = parts[1] if len(parts) >= 3 and not parts[0].startswith(".") else parts[0]
                if tag and tag not in areas:
                    areas.append(tag)
            if areas:
                return areas[:3]

        # Fallback: parse `[area1, area2]` tags from PR title
        tags: list[str] = []
        for grp in re.findall(r"\[([^\]]+)\]", title):
            if grp.upper() == "BREAKING" or "/" in grp:
                continue
            for tok in grp.split(","):
                clean = tok.strip().lower()
                if clean and clean not in tags:
                    tags.append(clean)
        return tags[:3]


def load_profile(repo_id: str, profiles_dir: Path = PROFILES_DIR) -> RepoProfile:
    safe_name = repo_id.strip("/").replace("/", "__")
    cfg_file = profiles_dir / f"{safe_name}.yaml"
    if not cfg_file.is_file():
        return RepoProfile()
    raw = yaml.safe_load(cfg_file.read_text(encoding="utf-8")) or {}
    rules: list[tuple[str, list[str]]] = []
    for item in raw.get("areas") or []:
        if isinstance(item, dict) and item.get("name") and item.get("paths"):
            rules.append((str(item["name"]), [str(p) for p in item["paths"]]))
    return RepoProfile(rules, str(raw.get("review_prompt") or "").strip())
