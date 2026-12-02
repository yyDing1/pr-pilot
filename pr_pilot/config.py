from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import yaml

PROJECT_ROOT = Path(__file__).resolve().parent.parent
PROFILES_DIR = PROJECT_ROOT / "profiles"
REPOS_CONFIG = PROJECT_ROOT / "config" / "repos.yaml"
WEB_DIST_DIR = PROJECT_ROOT / "web" / "dist"


def get_data_dir() -> Path:
    base = Path(os.environ.get("PR_PILOT_DATA_DIR") or (Path.home() / ".cache" / "pr-pilot")).expanduser()
    base.mkdir(parents=True, exist_ok=True, mode=0o700)
    base.chmod(0o700)
    return base


def load_seed_repos() -> list[dict[str, Any]]:
    if not REPOS_CONFIG.exists():
        return []
    raw = yaml.safe_load(REPOS_CONFIG.read_text(encoding="utf-8")) or {}
    return [r for r in (raw.get("repositories") or []) if isinstance(r, dict) and r.get("repo")]
