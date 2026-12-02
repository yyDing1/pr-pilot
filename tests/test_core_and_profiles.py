from __future__ import annotations

import subprocess
from pathlib import Path

from pr_pilot.config import PROFILES_DIR, PROJECT_ROOT
from pr_pilot.git_ops import GitCache
from pr_pilot.profiles import load_profile


def test_core_has_no_repo_hardcoding() -> None:
    for py_file in (PROJECT_ROOT / "pr_pilot").glob("*.py"):
        text = py_file.read_text(encoding="utf-8")
        assert "uni-agent" not in text and "uni_agent" not in text


def test_profile_area_mapping() -> None:
    prof = load_profile("verl-project/uni-agent", PROFILES_DIR)
    assert prof.classify_areas(["uni_agent/agent_aware_router/balancer.py"]) == ["router"]


def test_git_diff_against_main_and_base_pr(tmp_path: Path) -> None:
    work = tmp_path / "work"
    work.mkdir()
    subprocess.run(["git", "-C", str(work), "init", "-b", "main"], check=True, capture_output=True)

    def gw(*args: str) -> None:
        subprocess.run(
            ["git", "-C", str(work), "-c", "user.name=Dev", "-c", "user.email=d@e.com", *args],
            check=True,
            capture_output=True,
        )

    (work / "a.py").write_text("a = 1\n", encoding="utf-8")
    gw("add", ".")
    gw("commit", "-m", "init")

    gw("checkout", "-b", "pr1")
    (work / "a.py").write_text("a = 1\nb = 2\n", encoding="utf-8")
    gw("add", ".")
    gw("commit", "-m", "pr1")

    gw("checkout", "-b", "pr2")
    (work / "c.py").write_text("c = 3\n", encoding="utf-8")
    gw("add", ".")
    gw("commit", "-m", "pr2")

    cache = GitCache(tmp_path / "cache")
    cache.ensure_repo("org/repo", [])
    subprocess.run(
        [
            "git",
            f"--git-dir={cache.git_dir('org/repo')}",
            "fetch",
            str(work),
            "+refs/heads/main:refs/remotes/origin/main",
            "+refs/heads/pr1:refs/pr/1",
            "+refs/heads/pr2:refs/pr/2",
        ],
        check=True,
        capture_output=True,
    )

    full = cache.compute_diff("org/repo", "main", pr_number=2)
    assert [f["path"] for f in full["files"]] == ["a.py", "c.py"]

    incremental = cache.compute_diff("org/repo", "main", pr_number=2, base_pr=1)
    assert [f["path"] for f in incremental["files"]] == ["c.py"]
