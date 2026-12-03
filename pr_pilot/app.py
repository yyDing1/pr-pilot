from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from pr_pilot.config import WEB_DIST_DIR, get_data_dir, load_seed_repos
from pr_pilot.db import Database
from pr_pilot.git_ops import GitCache, fetch_github_prs
from pr_pilot.profiles import load_profile
from pr_pilot.pty_manager import PTYManager


class AddRepoBody(BaseModel):
    repo: str
    default_branch: str = "main"


class PinBody(BaseModel):
    pinned: bool


class NewSessionBody(BaseModel):
    cmd: str = ""


class PromptTemplate(BaseModel):
    id: str
    label: str
    prompt: str


class SavePromptsBody(BaseModel):
    prompts: list[PromptTemplate]


DEFAULT_PROMPTS: list[dict[str, str]] = [
    {
        "id": "summary",
        "label": "Summary",
        "prompt": (
            "请先阅读 {{context_file}} 并查看 `git diff origin/{{base_branch}}...HEAD`，用中文给出精炼的 PR 导读："
            "(1) 解决的问题与背景动机；(2) 核心设计与代码改动（按逻辑模块归类，不要逐文件流水账）；"
            "(3) 最值得人工重点细看的 3~5 个高风险位置（标明具体 `file:line`）。"
        ),
    },
    {
        "id": "review",
        "label": "Deep Review",
        "prompt": (
            "请阅读 {{context_file}}，对照仓库规范深度审阅 `git diff origin/{{base_branch}}...HEAD`，用中文输出。"
            "只报告真实的 Bug、并发/异步竞态、超时或异常分支下的资源泄漏、边界条件遗漏、兼容性破坏或模块职责越界"
            "（标明精确的 `file:line`、影响分析与最小修复建议），忽略纯代码风格或排版小问题。"
        ),
    },
    {
        "id": "comments",
        "label": "Draft Comments",
        "prompt": (
            "请基于 PR #{{pr_number}}（`git diff origin/{{base_branch}}...HEAD`）的审阅结论，先用中文简述各问题的要点，"
            "再生成可直接复制粘贴到 GitHub 的礼貌、专业的英文 Review 评论草稿："
            "(1) 英文整体 Review 总结；(2) 按 `File: path:line` 组织的英文行级评论与修改建议。"
        ),
    },
    {
        "id": "tests",
        "label": "Test Check",
        "prompt": (
            "请检查 PR #{{pr_number}}（`git diff origin/{{base_branch}}...HEAD`）的测试覆盖情况，用中文评估："
            "(1) 异常、超时与边界路径是否覆盖充分；(2) 新增测试是否会被 CI 实际执行（例如 pytest marker 或 workflow 触发路径）；"
            "(3) 最建议作者补充的回归测试用例。"
        ),
    },
    {
        "id": "delta",
        "label": "Recent Commits",
        "prompt": (
            "请查看 PR #{{pr_number}} 的提交记录（`git log --oneline origin/{{base_branch}}..HEAD` 及 `git log -p -n 3`），"
            "用中文总结最近几次提交具体修改了什么、修复是否完整、是否引入新隐患，以及当前是否可以合入。"
        ),
    },
    {
        "id": "breaking",
        "label": "API & Docs",
        "prompt": (
            "请检查 PR #{{pr_number}}（`git diff origin/{{base_branch}}...HEAD`）是否改动了公共接口、配置 Schema 或默认行为，"
            "用中文指出是否存在未标注的破坏性变更（是否需要 `[BREAKING]` 与迁移说明），并核对文档与示例是否同步更新。"
        ),
    },
]


def _write_pr_context_file(wt_dir: Path, repo_id: str, pr: dict[str, Any], default_branch: str, review_prompt: str) -> Path:
    ctx_file = wt_dir.parent / f"pr-{pr['number']}.context.md"
    lines = [
        f"# PR #{pr['number']}: {pr.get('title', '')}",
        f"- Repository: `{repo_id}`",
        f"- Author: @{pr.get('author_login', '')}",
        f"- Base branch: `origin/{default_branch}` (run `git diff origin/{default_branch}...HEAD` to inspect full diff)",
        f"- GitHub CLI (`gh`): Authenticated — use `gh pr comment {pr['number']} --repo {repo_id} --body ...` or `gh pr view {pr['number']} --repo {repo_id} --comments` when requested.",
        f"- URL: {pr.get('url', '')}",
    ]
    if pr.get("body"):
        lines.append("\n## PR Description\n" + pr["body"])
    if review_prompt:
        lines.append("\n## Repository Review Guidelines\n" + review_prompt)
    ctx_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return ctx_file


def _is_trusted_local_origin(origin: str | None) -> bool:
    if not origin:
        return True
    parsed = urlparse(origin)
    return parsed.hostname in ("127.0.0.1", "localhost", "::1")


def create_app(data_dir: Path | None = None) -> FastAPI:
    root = data_dir or get_data_dir()
    db = Database(root / "pr_pilot.sqlite3")
    git = GitCache(root / "git-cache")
    ptys = PTYManager()

    for r in load_seed_repos():
        db.upsert_repo(r["repo"], r.get("default_branch", "main"), r.get("local_seed_paths") or [])

    app = FastAPI(title="PR Pilot")

    @app.middleware("http")
    async def check_csrf_origin(request: Request, call_next: Any) -> Any:
        if request.method in ("POST", "PUT", "DELETE", "PATCH") and not _is_trusted_local_origin(
            request.headers.get("origin")
        ):
            return JSONResponse(status_code=403, content={"detail": "Cross-origin request blocked"})
        return await call_next(request)

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/repos")
    def list_repos() -> dict[str, Any]:
        return {"repos": db.list_repos()}

    @app.post("/api/repos")
    def add_repo(body: AddRepoBody) -> dict[str, Any]:
        if "/" not in body.repo.strip("/"):
            raise HTTPException(status_code=400, detail="Expected owner/name")
        repo_id = body.repo.strip().strip("/")
        db.upsert_repo(repo_id, body.default_branch)
        return {"repo": db.get_repo(repo_id)}

    @app.post("/api/repos/{owner}/{name}/sync")
    async def sync_repo(owner: str, name: str) -> dict[str, Any]:
        repo_id = f"{owner}/{name}"

        def _sync() -> dict[str, Any]:
            default_branch, prs = fetch_github_prs(repo_id)
            db.save_open_prs(repo_id, default_branch, prs)
            return {"repo_id": repo_id, "open_pr_count": len(prs)}

        try:
            return await asyncio.to_thread(_sync)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.get("/api/repos/{owner}/{name}/prs")
    def list_prs(owner: str, name: str) -> dict[str, Any]:
        repo_id = f"{owner}/{name}"
        profile = load_profile(repo_id)
        prs = db.get_open_prs(repo_id)
        active_set = set(ptys.list_active_prs(repo_id))
        user_states = db.get_user_states(repo_id)

        items = []
        for p in prs:
            num = int(p["number"])
            paths = [f["path"] for f in p.get("files", []) if f.get("path")]
            ustate = user_states.get(num)
            head_sha = p.get("head_sha") or ""
            total_comments = int(p.get("comments_count") or 0)

            if not ustate or not ustate["seen_head_sha"]:
                delta_status = "new_pr"
                new_comments = 0
            elif ustate["seen_head_sha"] != head_sha:
                delta_status = "new_commit"
                new_comments = max(0, total_comments - ustate["seen_comments_count"])
            else:
                delta_status = "seen"
                new_comments = max(0, total_comments - ustate["seen_comments_count"])

            items.append(
                {
                    "number": num,
                    "title": p["title"],
                    "body": p["body"],
                    "url": p["url"],
                    "is_draft": p["is_draft"],
                    "author": p["author_login"],
                    "base_ref": p["base_ref"],
                    "head_ref": p["head_ref"],
                    "head_sha": head_sha,
                    "additions": p["additions"],
                    "deletions": p["deletions"],
                    "changed_files_count": p["changed_files_count"],
                    "mergeable": p.get("mergeable") or "UNKNOWN",
                    "review_decision": p.get("review_decision") or "",
                    "ci_state": p["ci_state"],
                    "comments_count": total_comments,
                    "created_at": p.get("created_at") or "",
                    "updated_at": p["updated_at"],
                    "areas": profile.classify_areas(paths, p["title"]),
                    "has_pty": num in active_set,
                    "pinned": bool(ustate["pinned"]) if ustate else False,
                    "delta_status": delta_status,  # "new_pr" | "new_commit" | "seen"
                    "new_comments": new_comments,
                }
            )
        return {"repo": db.get_repo(repo_id), "items": items}

    @app.post("/api/repos/{owner}/{name}/prs/{number}/seen")
    def mark_seen(owner: str, name: str, number: int) -> dict[str, bool]:
        db.mark_pr_seen(f"{owner}/{name}", number)
        return {"ok": True}

    @app.post("/api/repos/{owner}/{name}/prs/seen-all")
    def mark_seen_all(owner: str, name: str) -> dict[str, bool]:
        db.mark_all_open_seen(f"{owner}/{name}")
        return {"ok": True}

    @app.post("/api/repos/{owner}/{name}/prs/{number}/pin")
    def toggle_pin(owner: str, name: str, number: int, body: PinBody) -> dict[str, bool]:
        db.set_pr_pinned(f"{owner}/{name}", number, body.pinned)
        return {"ok": True}

    @app.get("/api/prompts")
    def get_prompts() -> dict[str, Any]:
        saved = db.get_setting("quick_prompts")
        return {"prompts": saved if isinstance(saved, list) and saved else DEFAULT_PROMPTS}

    @app.put("/api/prompts")
    def save_prompts(body: SavePromptsBody) -> dict[str, Any]:
        cleaned = [p.model_dump() for p in body.prompts if p.label.strip() and p.prompt.strip()]
        db.set_setting("quick_prompts", cleaned)
        return {"prompts": cleaned}

    @app.post("/api/prompts/reset")
    def reset_prompts() -> dict[str, Any]:
        db.set_setting("quick_prompts", DEFAULT_PROMPTS)
        return {"prompts": DEFAULT_PROMPTS}

    # -------- Multi-Session Interactive PTY Endpoints --------

    @app.get("/api/repos/{owner}/{name}/prs/{number}/pty/sessions")
    def list_pty_sessions(owner: str, name: str, number: int) -> dict[str, Any]:
        repo_id = f"{owner}/{name}"
        repo_meta = db.get_repo(repo_id) or {"default_branch": "main"}
        return {
            "sessions": ptys.list_sessions(repo_id, number),
            "default_branch": repo_meta.get("default_branch", "main"),
        }

    @app.post("/api/repos/{owner}/{name}/prs/{number}/pty/sessions")
    def allocate_pty_session(owner: str, name: str, number: int, body: NewSessionBody) -> dict[str, Any]:
        repo_id = f"{owner}/{name}"
        sid, title = ptys.next_session_meta(repo_id, number, body.cmd)
        return {"id": sid, "title": title, "cmd": body.cmd}

    @app.delete("/api/repos/{owner}/{name}/prs/{number}/pty/{session_id}")
    def kill_single_pty(owner: str, name: str, number: int, session_id: str) -> dict[str, Any]:
        repo_id = f"{owner}/{name}"
        ptys.kill_session(repo_id, number, session_id)
        return {"ok": True, "sessions": ptys.list_sessions(repo_id, number)}

    @app.websocket("/api/repos/{owner}/{name}/prs/{number}/pty/{session_id}")
    async def pty_ws(
        websocket: WebSocket,
        owner: str,
        name: str,
        number: int,
        session_id: str,
        cmd: str = Query(""),
        title: str = Query(""),
        rows: int = Query(32),
        cols: int = Query(90),
    ) -> None:
        if not _is_trusted_local_origin(websocket.headers.get("origin")):
            await websocket.close(code=1008)
            return
        await websocket.accept()
        repo_id = f"{owner}/{name}"
        pr = db.get_pr(repo_id, number)
        if not pr:
            await websocket.send_bytes(f"\r\n[PR #{number} not found in local cache]\r\n".encode())
            await websocket.close()
            return

        repo_meta = db.get_repo(repo_id) or {"default_branch": "main", "local_seed_paths": []}
        default_branch = repo_meta.get("default_branch", "main")
        profile = load_profile(repo_id)

        existing_ids = {s["id"] for s in ptys.list_sessions(repo_id, number)}
        if session_id not in existing_ids:
            await websocket.send_bytes(f"\x1b[90mPreparing isolated git worktree for PR #{number}...\x1b[0m\r\n".encode())

        try:
            wt_dir = await asyncio.to_thread(
                git.ensure_worktree,
                repo_id,
                default_branch,
                number,
                repo_meta.get("local_seed_paths") or [],
            )
            ctx_file = await asyncio.to_thread(
                _write_pr_context_file, wt_dir, repo_id, pr, default_branch, profile.review_prompt
            )
        except Exception as exc:  # noqa: BLE001
            await websocket.send_bytes(f"\r\n\x1b[31mWorktree error: {exc}\x1b[0m\r\n".encode())
            await websocket.close()
            return

        sess, _created = ptys.get_or_create(
            repo_id=repo_id,
            pr_number=number,
            session_id=session_id,
            title=title,
            worktree_dir=wt_dir,
            context_file=ctx_file,
            init_cmd=cmd,
            rows=rows,
            cols=cols,
        )

        if sess.buffer:
            await websocket.send_bytes(bytes(sess.buffer))

        sess.clients.add(websocket)
        sess.resize(rows, cols)

        try:
            while True:
                raw = await websocket.receive_text()
                msg = json.loads(raw)
                mtype = msg.get("type")
                if mtype == "input":
                    sess.write(msg.get("data", ""))
                elif mtype == "resize":
                    sess.resize(int(msg.get("rows", 32)), int(msg.get("cols", 90)))
        except WebSocketDisconnect:
            pass
        finally:
            sess.clients.discard(websocket)

    if WEB_DIST_DIR.is_dir() and (WEB_DIST_DIR / "index.html").is_file():
        assets = WEB_DIST_DIR / "assets"
        if assets.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets)), name="assets")

        @app.get("/{full_path:path}")
        def spa(full_path: str) -> FileResponse:
            cand = (WEB_DIST_DIR / full_path).resolve()
            if full_path and cand.is_file() and str(cand).startswith(str(WEB_DIST_DIR.resolve())):
                return FileResponse(str(cand))
            return FileResponse(str(WEB_DIST_DIR / "index.html"))

    return app


app = create_app()
