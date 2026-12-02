from __future__ import annotations

import os
import re
import subprocess
import time
from pathlib import Path
from typing import Any

import httpx

HUNK_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$")

GRAPHQL_QUERY = """
query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequests(states: OPEN, first: 25, after: $cursor, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title body url isDraft createdAt updatedAt
        mergeable reviewDecision
        baseRefName headRefName headRefOid additions deletions changedFiles
        author { login }
        comments { totalCount }
        reviewThreads { totalCount }
        files(first: 100) { nodes { path } }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}
"""


def _resolve_github_token() -> str:
    if os.environ.get("GITHUB_TOKEN"):
        return os.environ["GITHUB_TOKEN"]
    gh_tok = subprocess.run(["gh", "auth", "token"], check=False, capture_output=True, text=True)
    if gh_tok.returncode == 0 and gh_tok.stdout.strip():
        return gh_tok.stdout.strip()
    cred = subprocess.run(
        ["git", "credential", "fill"],
        input="protocol=https\nhost=github.com\n\n",
        check=False,
        capture_output=True,
        text=True,
    )
    if cred.returncode == 0:
        for line in cred.stdout.splitlines():
            if line.startswith("password="):
                return line.split("=", 1)[1].strip()
    return ""


def _fetch_github_prs_graphql_http(repo_id: str, token: str) -> tuple[str, list[dict[str, Any]]]:
    owner, name = repo_id.strip("/").split("/", 1)
    cursor: str | None = None
    default_branch = "main"
    prs: list[dict[str, Any]] = []
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "pr-pilot",
    }

    with httpx.Client(timeout=45.0, headers=headers) as client:
        for _ in range(10):
            variables: dict[str, Any] = {"owner": owner, "name": name, "cursor": cursor}
            data: dict[str, Any] = {}
            for attempt in range(3):
                resp = client.post(
                    "https://api.github.com/graphql",
                    json={"query": GRAPHQL_QUERY, "variables": variables},
                )
                if resp.status_code < 500:
                    resp.raise_for_status()
                    payload = resp.json()
                    if payload.get("errors"):
                        raise RuntimeError(str(payload["errors"]))
                    data = payload.get("data") or {}
                    break
                if attempt == 2:
                    resp.raise_for_status()
                time.sleep(1.2 * (attempt + 1))

            repo = data.get("repository") or {}
            default_branch = ((repo.get("defaultBranchRef") or {}).get("name")) or default_branch
            conn = repo.get("pullRequests") or {}
            for n in conn.get("nodes") or []:
                if not n:
                    continue
                c_nodes = ((n.get("commits") or {}).get("nodes")) or []
                ci_state = "NONE"
                if c_nodes:
                    ci_state = (((c_nodes[-1].get("commit") or {}).get("statusCheckRollup") or {}).get("state")) or "NONE"
                files = [{"path": f["path"]} for f in (((n.get("files") or {}).get("nodes")) or []) if f and f.get("path")]
                issue_comments = int(((n.get("comments") or {}).get("totalCount")) or 0)
                review_threads = int(((n.get("reviewThreads") or {}).get("totalCount")) or 0)
                prs.append(
                    {
                        "number": int(n["number"]),
                        "title": n.get("title") or "",
                        "body": n.get("body") or "",
                        "url": n.get("url") or "",
                        "is_draft": bool(n.get("isDraft")),
                        "author": ((n.get("author") or {}).get("login")) or "ghost",
                        "base_ref": n.get("baseRefName") or default_branch,
                        "head_ref": n.get("headRefName") or "",
                        "head_sha": n.get("headRefOid") or "",
                        "additions": int(n.get("additions") or 0),
                        "deletions": int(n.get("deletions") or 0),
                        "changed_files_count": int(n.get("changedFiles") or len(files)),
                        "mergeable": n.get("mergeable") or "UNKNOWN",
                        "review_decision": n.get("reviewDecision") or "",
                        "ci_state": ci_state,
                        "comments_count": issue_comments + review_threads,
                        "files": files,
                        "created_at": n.get("createdAt") or "",
                        "updated_at": n.get("updatedAt") or "",
                    }
                )
            if not (conn.get("pageInfo") or {}).get("hasNextPage"):
                break
            cursor = conn["pageInfo"]["endCursor"]

    return default_branch, prs


def _fetch_github_prs_rest(repo_id: str) -> tuple[str, list[dict[str, Any]]]:
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "pr-pilot"}
    with httpx.Client(timeout=30.0, headers=headers) as client:
        r_repo = client.get(f"https://api.github.com/repos/{repo_id}")
        r_repo.raise_for_status()
        default_branch = r_repo.json().get("default_branch") or "main"

        prs: list[dict[str, Any]] = []
        for page in range(1, 5):
            r = client.get(
                f"https://api.github.com/repos/{repo_id}/pulls",
                params={"state": "open", "sort": "updated", "direction": "desc", "per_page": 100, "page": page},
            )
            r.raise_for_status()
            batch = r.json()
            if not batch:
                break
            for n in batch:
                prs.append(
                    {
                        "number": int(n["number"]),
                        "title": n.get("title") or "",
                        "body": n.get("body") or "",
                        "url": n.get("html_url") or "",
                        "is_draft": bool(n.get("draft")),
                        "author": ((n.get("user") or {}).get("login")) or "ghost",
                        "base_ref": ((n.get("base") or {}).get("ref")) or default_branch,
                        "head_ref": ((n.get("head") or {}).get("ref")) or "",
                        "head_sha": ((n.get("head") or {}).get("sha")) or "",
                        "additions": 0,
                        "deletions": 0,
                        "changed_files_count": 0,
                        "mergeable": "UNKNOWN",
                        "review_decision": "",
                        "ci_state": "NONE",
                        "comments_count": int(n.get("comments") or 0),
                        "files": [],
                        "created_at": n.get("created_at") or "",
                        "updated_at": n.get("updated_at") or "",
                    }
                )
            if len(batch) < 100:
                break
    return default_branch, prs


def fetch_github_prs(repo_id: str) -> tuple[str, list[dict[str, Any]]]:
    token = _resolve_github_token()
    if token:
        return _fetch_github_prs_graphql_http(repo_id, token)
    return _fetch_github_prs_rest(repo_id)


class GitCache:
    """Minimal bare git cache for fast local PR worktrees & diffs."""

    def __init__(self, cache_root: Path) -> None:
        self.cache_root = cache_root
        self.cache_root.mkdir(parents=True, exist_ok=True)

    def git_dir(self, repo_id: str) -> Path:
        return self.cache_root / f"{repo_id.strip('/').replace('/', '__')}.git"

    def _run(self, repo_id: str, args: list[str], check: bool = True) -> subprocess.CompletedProcess[str]:
        proc = subprocess.run(
            ["git", f"--git-dir={self.git_dir(repo_id)}", *args],
            check=False,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=240,
        )
        if check and proc.returncode != 0:
            raise RuntimeError(proc.stderr.strip())
        return proc

    def ensure_repo(self, repo_id: str, seed_paths: list[str]) -> None:
        gd = self.git_dir(repo_id)
        url = f"https://github.com/{repo_id}.git"
        if not (gd / "HEAD").exists():
            gd.mkdir(parents=True, exist_ok=True)
            subprocess.run(["git", "init", "--bare", str(gd)], check=True, capture_output=True)
            self._run(repo_id, ["remote", "add", "origin", url], check=False)

        alt_dirs = [
            str((Path(p).expanduser() / ".git" / "objects").resolve())
            for p in seed_paths
            if (Path(p).expanduser() / ".git" / "objects").is_dir()
        ]
        if alt_dirs:
            alt_file = gd / "objects" / "info" / "alternates"
            alt_file.parent.mkdir(parents=True, exist_ok=True)
            alt_file.write_text("\n".join(alt_dirs) + "\n", encoding="utf-8")

    def fetch_prs(self, repo_id: str, default_branch: str, pr_numbers: list[int], seed_paths: list[str]) -> None:
        self.ensure_repo(repo_id, seed_paths)
        base_spec = f"+refs/heads/{default_branch}:refs/remotes/origin/{default_branch}"
        if not pr_numbers:
            self._run(repo_id, ["fetch", "--no-tags", "--quiet", "origin", base_spec])
            return
        for i in range(0, len(pr_numbers), 60):
            specs = [f"+refs/pull/{n}/head:refs/pr/{n}" for n in pr_numbers[i : i + 60]]
            if i == 0:
                specs.insert(0, base_spec)
            self._run(repo_id, ["fetch", "--no-tags", "--quiet", "origin", *specs], check=False)

    def resolve(self, repo_id: str, rev: str) -> str | None:
        p = self._run(repo_id, ["rev-parse", "--verify", f"{rev}^{{commit}}"], check=False)
        return p.stdout.strip() if p.returncode == 0 else None

    def ensure_worktree(self, repo_id: str, default_branch: str, pr_number: int, seed_paths: list[str]) -> Path:
        right_sha = self.resolve(repo_id, f"refs/pr/{pr_number}")
        if not right_sha:
            self.fetch_prs(repo_id, default_branch, [pr_number], seed_paths)
            right_sha = self.resolve(repo_id, f"refs/pr/{pr_number}")
        if not right_sha:
            raise RuntimeError(f"Cannot fetch git commit for PR #{pr_number}")

        wt_dir = self.cache_root.parent / "worktrees" / repo_id.replace("/", "__") / f"pr-{pr_number}"
        wt_dir.parent.mkdir(parents=True, exist_ok=True)
        if wt_dir.exists() and (wt_dir / ".git").exists():
            cur_head = subprocess.run(
                ["git", "-C", str(wt_dir), "rev-parse", "HEAD"],
                check=False,
                capture_output=True,
                text=True,
            ).stdout.strip()
            if cur_head != right_sha:
                subprocess.run(
                    ["git", "-C", str(wt_dir), "checkout", "--detach", "--force", right_sha],
                    check=True,
                    capture_output=True,
                )
        else:
            self._run(repo_id, ["worktree", "prune"], check=False)
            self._run(repo_id, ["worktree", "add", "--detach", "--force", str(wt_dir), right_sha])

        return wt_dir

    def compute_diff(
        self,
        repo_id: str,
        default_branch: str,
        pr_number: int,
        base_pr: int | None = None,
        seed_paths: list[str] | None = None,
    ) -> dict[str, Any]:
        right_sha = self.resolve(repo_id, f"refs/pr/{pr_number}")
        if not right_sha:
            self.fetch_prs(repo_id, default_branch, [pr_number], seed_paths or [])
            right_sha = self.resolve(repo_id, f"refs/pr/{pr_number}")
        if not right_sha:
            raise RuntimeError(f"Cannot resolve commit for PR #{pr_number}")

        if base_pr:
            left_sha = self.resolve(repo_id, f"refs/pr/{base_pr}")
            if not left_sha:
                self.fetch_prs(repo_id, default_branch, [base_pr], seed_paths or [])
                left_sha = self.resolve(repo_id, f"refs/pr/{base_pr}")
            if not left_sha:
                raise RuntimeError(f"Cannot resolve commit for base PR #{base_pr}")
            left_label = f"PR #{base_pr} ({left_sha[:7]})"
        else:
            mb = self._run(
                repo_id, ["merge-base", f"refs/remotes/origin/{default_branch}", right_sha], check=False
            ).stdout.strip()
            left_sha = mb or f"refs/remotes/origin/{default_branch}"
            left_label = f"{default_branch} ({left_sha[:7]})"

        raw_out = self._run(repo_id, ["diff", "--raw", "--numstat", "--find-renames", "--no-color", left_sha, right_sha]).stdout
        patch_out = self._run(repo_id, ["diff", "-U3", "--find-renames", "--no-color", left_sha, right_sha]).stdout
        files = _parse_diff(raw_out, patch_out)

        return {
            "left_label": left_label,
            "right_label": f"PR #{pr_number} ({right_sha[:7]})",
            "right_sha": right_sha,
            "total_additions": sum(f["additions"] for f in files),
            "total_deletions": sum(f["deletions"] for f in files),
            "files": files,
        }


def _parse_diff(raw_out: str, patch_out: str) -> list[dict[str, Any]]:
    meta: dict[str, dict[str, Any]] = {}
    order: list[str] = []

    for line in raw_out.splitlines():
        if line.startswith(":"):
            tabs = line.split("\t")
            toks = tabs[0][1:].split()
            if len(toks) >= 5 and len(tabs) >= 2:
                status = toks[4][0]
                old_path, path = (tabs[1], tabs[2]) if status in ("R", "C") and len(tabs) >= 3 else (None, tabs[1])
                meta[path] = {
                    "path": path,
                    "old_path": old_path,
                    "status": status,
                    "old_blob": toks[2],
                    "new_blob": toks[3],
                    "additions": 0,
                    "deletions": 0,
                    "is_binary": False,
                }
                order.append(path)
        else:
            parts = line.split("\t")
            if len(parts) >= 3:
                p = parts[-1]
                if p not in meta and order:
                    for c in reversed(order):
                        if meta[c]["old_path"] and c in p:
                            p = c
                            break
                if p in meta:
                    if parts[0] == "-" or parts[1] == "-":
                        meta[p]["is_binary"] = True
                    else:
                        meta[p]["additions"] = int(parts[0])
                        meta[p]["deletions"] = int(parts[1])

    hunks_by_path: dict[str, list[dict[str, Any]]] = {}
    cur_lines: list[str] = []
    cur_path: str | None = None

    def flush() -> None:
        if cur_lines and cur_path:
            hunks_by_path[cur_path] = _parse_hunks(cur_lines)

    for line in patch_out.splitlines():
        if line.startswith("diff --git "):
            flush()
            cur_lines = [line]
            m = re.match(r"^diff --git a/(.+) b/(.+)$", line)
            cur_path = m.group(2) if m else None
        elif cur_lines:
            cur_lines.append(line)
            if line.startswith("+++ b/"):
                cur_path = line[6:]
            elif line.startswith("rename to "):
                cur_path = line[10:]
    flush()

    return [{**meta[p], "hunks": hunks_by_path.get(p, [])} for p in order]


def _parse_hunks(lines: list[str]) -> list[dict[str, Any]]:
    hunks: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None
    old_ln = new_ln = 0
    for ln in lines:
        if ln.startswith("@@ "):
            m = HUNK_RE.match(ln)
            if not m:
                continue
            old_ln, new_ln = int(m.group(1)), int(m.group(3))
            cur = {"header": ln, "lines": []}
            hunks.append(cur)
        elif cur is not None:
            if ln.startswith("+") and not ln.startswith("+++"):
                cur["lines"].append({"type": "add", "old_no": None, "new_no": new_ln, "content": ln[1:]})
                new_ln += 1
            elif ln.startswith("-") and not ln.startswith("---"):
                cur["lines"].append({"type": "del", "old_no": old_ln, "new_no": None, "content": ln[1:]})
                old_ln += 1
            elif ln.startswith(" "):
                cur["lines"].append({"type": "context", "old_no": old_ln, "new_no": new_ln, "content": ln[1:]})
                old_ln += 1
                new_ln += 1
    return hunks
