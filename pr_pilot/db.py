from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Database:
    """Minimal SQLite store for repositories, open PRs, and per-PR user state (seen/pinned)."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self._lock = threading.RLock()
        with self._lock, self._conn() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS repos (
                    repo_id TEXT PRIMARY KEY,
                    default_branch TEXT NOT NULL DEFAULT 'main',
                    local_seed_paths_json TEXT NOT NULL DEFAULT '[]',
                    viewer_login TEXT NOT NULL DEFAULT '',
                    last_synced_at TEXT,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS pull_requests (
                    repo_id TEXT NOT NULL,
                    number INTEGER NOT NULL,
                    title TEXT NOT NULL,
                    body TEXT NOT NULL DEFAULT '',
                    url TEXT NOT NULL,
                    state TEXT NOT NULL DEFAULT 'OPEN',
                    is_draft INTEGER NOT NULL DEFAULT 0,
                    author_login TEXT NOT NULL,
                    author_name TEXT NOT NULL DEFAULT '',
                    base_ref TEXT NOT NULL,
                    base_sha TEXT NOT NULL DEFAULT '',
                    head_ref TEXT NOT NULL,
                    head_sha TEXT NOT NULL,
                    additions INTEGER NOT NULL DEFAULT 0,
                    deletions INTEGER NOT NULL DEFAULT 0,
                    changed_files_count INTEGER NOT NULL DEFAULT 0,
                    mergeable TEXT NOT NULL DEFAULT 'UNKNOWN',
                    review_decision TEXT NOT NULL DEFAULT '',
                    ci_state TEXT NOT NULL DEFAULT 'NONE',
                    labels_json TEXT NOT NULL DEFAULT '[]',
                    files_json TEXT NOT NULL DEFAULT '[]',
                    commits_json TEXT NOT NULL DEFAULT '[]',
                    reviews_json TEXT NOT NULL DEFAULT '[]',
                    comments_count INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (repo_id, number)
                );
                CREATE TABLE IF NOT EXISTS viewed_blobs (
                    repo_id TEXT NOT NULL,
                    pr_number INTEGER NOT NULL,
                    file_path TEXT NOT NULL,
                    blob_sha TEXT NOT NULL,
                    viewed_at TEXT NOT NULL,
                    PRIMARY KEY (repo_id, pr_number, file_path)
                );
                CREATE TABLE IF NOT EXISTS pr_user_state (
                    repo_id TEXT NOT NULL,
                    pr_number INTEGER NOT NULL,
                    pinned INTEGER NOT NULL DEFAULT 0,
                    seen_head_sha TEXT NOT NULL DEFAULT '',
                    seen_comments_count INTEGER NOT NULL DEFAULT 0,
                    seen_at TEXT,
                    PRIMARY KEY (repo_id, pr_number)
                );
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL
                );
                """
            )

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        return conn

    def upsert_repo(self, repo_id: str, default_branch: str = "main", seed_paths: list[str] | None = None) -> None:
        with self._lock, self._conn() as conn:
            row = conn.execute("SELECT repo_id FROM repos WHERE repo_id = ?", (repo_id,)).fetchone()
            if row is None:
                conn.execute(
                    "INSERT INTO repos (repo_id, default_branch, local_seed_paths_json, created_at) VALUES (?, ?, ?, ?)",
                    (repo_id, default_branch, json.dumps(seed_paths or []), now_iso()),
                )
            elif seed_paths is not None:
                conn.execute(
                    "UPDATE repos SET local_seed_paths_json = ? WHERE repo_id = ?",
                    (json.dumps(seed_paths), repo_id),
                )

    def list_repos(self) -> list[dict[str, Any]]:
        with self._lock, self._conn() as conn:
            rows = conn.execute(
                """
                SELECT r.repo_id, r.default_branch, r.local_seed_paths_json, r.last_synced_at,
                       (SELECT COUNT(*) FROM pull_requests p WHERE p.repo_id = r.repo_id AND p.state = 'OPEN') AS open_pr_count
                FROM repos r ORDER BY r.created_at ASC
                """
            ).fetchall()
        return [
            {
                "repo_id": r["repo_id"],
                "default_branch": r["default_branch"],
                "local_seed_paths": json.loads(r["local_seed_paths_json"] or "[]"),
                "last_synced_at": r["last_synced_at"],
                "open_pr_count": r["open_pr_count"],
            }
            for r in rows
        ]

    def get_repo(self, repo_id: str) -> dict[str, Any] | None:
        for r in self.list_repos():
            if r["repo_id"] == repo_id:
                return r
        return None

    def save_open_prs(self, repo_id: str, default_branch: str, prs: list[dict[str, Any]]) -> None:
        nums = [int(p["number"]) for p in prs]
        with self._lock, self._conn() as conn:
            conn.execute(
                "UPDATE repos SET default_branch = ?, last_synced_at = ? WHERE repo_id = ?",
                (default_branch, now_iso(), repo_id),
            )
            if nums:
                ph = ",".join("?" for _ in nums)
                conn.execute(
                    f"UPDATE pull_requests SET state = 'CLOSED' WHERE repo_id = ? AND number NOT IN ({ph})",
                    [repo_id, *nums],
                )
            else:
                conn.execute("UPDATE pull_requests SET state = 'CLOSED' WHERE repo_id = ?", (repo_id,))

            for p in prs:
                conn.execute(
                    """
                    INSERT INTO pull_requests (
                        repo_id, number, title, body, url, state, is_draft, author_login,
                        base_ref, head_ref, head_sha, additions, deletions, changed_files_count,
                        mergeable, review_decision, ci_state, comments_count, files_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(repo_id, number) DO UPDATE SET
                        title=excluded.title, body=excluded.body, url=excluded.url, state='OPEN',
                        is_draft=excluded.is_draft, author_login=excluded.author_login,
                        base_ref=excluded.base_ref, head_ref=excluded.head_ref, head_sha=excluded.head_sha,
                        additions=excluded.additions, deletions=excluded.deletions,
                        changed_files_count=excluded.changed_files_count,
                        mergeable=excluded.mergeable, review_decision=excluded.review_decision,
                        ci_state=excluded.ci_state, comments_count=excluded.comments_count,
                        files_json=excluded.files_json, updated_at=excluded.updated_at
                    """,
                    (
                        repo_id,
                        int(p["number"]),
                        p["title"],
                        p.get("body", ""),
                        p["url"],
                        1 if p.get("is_draft") else 0,
                        p["author"],
                        p["base_ref"],
                        p["head_ref"],
                        p["head_sha"],
                        int(p["additions"]),
                        int(p["deletions"]),
                        int(p["changed_files_count"]),
                        p.get("mergeable", "UNKNOWN") or "UNKNOWN",
                        p.get("review_decision", "") or "",
                        p.get("ci_state", "NONE") or "NONE",
                        int(p.get("comments_count", 0)),
                        json.dumps(p.get("files", [])),
                        p.get("created_at", ""),
                        p.get("updated_at", ""),
                    ),
                )

    def get_open_prs(self, repo_id: str) -> list[dict[str, Any]]:
        with self._lock, self._conn() as conn:
            rows = conn.execute(
                "SELECT * FROM pull_requests WHERE repo_id = ? AND state = 'OPEN' ORDER BY updated_at DESC",
                (repo_id,),
            ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["is_draft"] = bool(d["is_draft"])
            d["files"] = json.loads(d.get("files_json") or "[]")
            out.append(d)
        return out

    def get_pr(self, repo_id: str, number: int) -> dict[str, Any] | None:
        with self._lock, self._conn() as conn:
            r = conn.execute(
                "SELECT * FROM pull_requests WHERE repo_id = ? AND number = ?", (repo_id, number)
            ).fetchone()
        if not r:
            return None
        d = dict(r)
        d["is_draft"] = bool(d["is_draft"])
        d["files"] = json.loads(d.get("files_json") or "[]")
        return d

    def get_user_states(self, repo_id: str) -> dict[int, dict[str, Any]]:
        with self._lock, self._conn() as conn:
            rows = conn.execute(
                "SELECT pr_number, pinned, seen_head_sha, seen_comments_count, seen_at FROM pr_user_state WHERE repo_id = ?",
                (repo_id,),
            ).fetchall()
        return {
            int(r["pr_number"]): {
                "pinned": bool(r["pinned"]),
                "seen_head_sha": r["seen_head_sha"] or "",
                "seen_comments_count": int(r["seen_comments_count"] or 0),
                "seen_at": r["seen_at"],
            }
            for r in rows
        }

    def mark_pr_seen(self, repo_id: str, pr_number: int) -> None:
        ts = now_iso()
        with self._lock, self._conn() as conn:
            pr = conn.execute(
                "SELECT head_sha, comments_count FROM pull_requests WHERE repo_id = ? AND number = ?",
                (repo_id, pr_number),
            ).fetchone()
            if not pr:
                return
            conn.execute(
                """
                INSERT INTO pr_user_state (repo_id, pr_number, pinned, seen_head_sha, seen_comments_count, seen_at)
                VALUES (?, ?, 0, ?, ?, ?)
                ON CONFLICT(repo_id, pr_number) DO UPDATE SET
                    seen_head_sha=excluded.seen_head_sha,
                    seen_comments_count=excluded.seen_comments_count,
                    seen_at=excluded.seen_at
                """,
                (repo_id, pr_number, pr["head_sha"], int(pr["comments_count"] or 0), ts),
            )

    def mark_all_open_seen(self, repo_id: str) -> None:
        ts = now_iso()
        with self._lock, self._conn() as conn:
            rows = conn.execute(
                "SELECT number, head_sha, comments_count FROM pull_requests WHERE repo_id = ? AND state = 'OPEN'",
                (repo_id,),
            ).fetchall()
            for r in rows:
                conn.execute(
                    """
                    INSERT INTO pr_user_state (repo_id, pr_number, pinned, seen_head_sha, seen_comments_count, seen_at)
                    VALUES (?, ?, 0, ?, ?, ?)
                    ON CONFLICT(repo_id, pr_number) DO UPDATE SET
                        seen_head_sha=excluded.seen_head_sha,
                        seen_comments_count=excluded.seen_comments_count,
                        seen_at=excluded.seen_at
                    """,
                    (repo_id, int(r["number"]), r["head_sha"], int(r["comments_count"] or 0), ts),
                )

    def set_pr_pinned(self, repo_id: str, pr_number: int, pinned: bool) -> None:
        with self._lock, self._conn() as conn:
            conn.execute(
                """
                INSERT INTO pr_user_state (repo_id, pr_number, pinned)
                VALUES (?, ?, ?)
                ON CONFLICT(repo_id, pr_number) DO UPDATE SET pinned=excluded.pinned
                """,
                (repo_id, pr_number, 1 if pinned else 0),
            )

    def get_setting(self, key: str, default: Any = None) -> Any:
        with self._lock, self._conn() as conn:
            row = conn.execute("SELECT value_json FROM settings WHERE key = ?", (key,)).fetchone()
        return json.loads(row["value_json"]) if row else default

    def set_setting(self, key: str, value: Any) -> None:
        with self._lock, self._conn() as conn:
            conn.execute(
                "INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json",
                (key, json.dumps(value)),
            )
