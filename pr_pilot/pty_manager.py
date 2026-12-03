from __future__ import annotations

import asyncio
import contextlib
import fcntl
import os
import pty
import select
import signal
import struct
import subprocess
import termios
import threading
from pathlib import Path
from typing import Any

from fastapi import WebSocket

MAX_BUFFER_BYTES = 2 * 1024 * 1024  # 2 MB terminal scrollback replay per session


def resolve_agent_command(cmd_alias: str) -> str:
    alias = cmd_alias.strip()
    if alias == "codex":
        return "codex --no-alt-screen"
    if alias in ("cursor", "agent"):
        return "agent --trust"
    return alias


def _build_pty_env(repo_id: str = "") -> dict[str, str]:
    extra_paths = [
        str(Path.home() / ".local" / "bin"),
        "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin",
        "/Applications/ChatGPT.app/Contents/Resources/codex-cli/codex-path",
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
    ]
    cur_path = os.environ.get("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
    merged_path = ":".join([p for p in extra_paths if Path(p).is_dir()] + [cur_path])
    env = {
        **os.environ,
        "TERM": "xterm-256color",
        "COLORTERM": "truecolor",
        "BASH_SILENCE_DEPRECATION_WARNING": "1",
        "LANG": os.environ.get("LANG", "en_US.UTF-8"),
        "PATH": merged_path,
    }
    if repo_id:
        env["GH_REPO"] = repo_id
    env.pop("CURSOR_AGENT", None)
    return env


def _set_winsize(fd: int, rows: int, cols: int) -> None:
    winsize = struct.pack("HHHH", max(rows, 5), max(cols, 20), 0, 0)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)


class PTYSession:
    def __init__(
        self,
        session_id: str,
        title: str,
        worktree_dir: Path,
        context_file: Path,
        repo_id: str = "",
        rows: int = 32,
        cols: int = 90,
    ) -> None:
        self.session_id = session_id
        self.title = title
        self.worktree_dir = worktree_dir
        self.context_file = context_file
        self.buffer = bytearray()
        self.clients: set[WebSocket] = set()
        self._closed = False
        self._loop = asyncio.get_running_loop()

        master_fd, slave_fd = pty.openpty()
        _set_winsize(slave_fd, rows, cols)

        shell = "/bin/zsh" if Path("/bin/zsh").exists() else (os.environ.get("SHELL") or "/bin/bash")

        def _child_setup() -> None:
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        self.master_fd = master_fd
        self.proc = subprocess.Popen(
            [shell, "-i"],
            stdin=slave_fd,
            stdout=slave_fd,
            stderr=slave_fd,
            cwd=str(worktree_dir),
            env=_build_pty_env(repo_id),
            preexec_fn=_child_setup,  # noqa: PLW1509
            close_fds=True,
        )
        os.close(slave_fd)

        self._reader_thread = threading.Thread(target=self._read_loop, daemon=True)
        self._reader_thread.start()

    def is_alive(self) -> bool:
        return not self._closed and self.proc.poll() is None

    def _read_loop(self) -> None:
        while not self._closed:
            try:
                ready, _, _ = select.select([self.master_fd], [], [], 0.2)
                if not ready:
                    if self.proc.poll() is not None:
                        break
                    continue
                data = os.read(self.master_fd, 16384)
                if not data:
                    break
            except (OSError, ValueError):
                break
            self._loop.call_soon_threadsafe(self._dispatch_chunk, data)
        with contextlib.suppress(RuntimeError):
            self._loop.call_soon_threadsafe(self.close)

    def _dispatch_chunk(self, data: bytes) -> None:
        self.buffer.extend(data)
        if len(self.buffer) > MAX_BUFFER_BYTES:
            excess = len(self.buffer) - MAX_BUFFER_BYTES
            # Trim at the next newline boundary so UTF-8 / ANSI sequences are never split mid-character
            nl_idx = self.buffer.find(b"\n", excess)
            cut = (nl_idx + 1) if (nl_idx != -1 and nl_idx < excess + 4096) else excess
            del self.buffer[:cut]

        for ws in list(self.clients):
            self._loop.create_task(self._safe_send(ws, data))

    async def _safe_send(self, ws: WebSocket, data: bytes) -> None:
        try:
            await ws.send_bytes(data)
        except Exception:  # noqa: BLE001
            self.clients.discard(ws)

    def write(self, data: str) -> None:
        if self._closed:
            return
        try:
            os.write(self.master_fd, data.encode("utf-8"))
        except OSError:
            self.close()

    def resize(self, rows: int, cols: int) -> None:
        if self._closed:
            return
        with contextlib.suppress(OSError):
            _set_winsize(self.master_fd, rows, cols)

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        if self.proc.poll() is None:
            try:
                os.killpg(os.getpgid(self.proc.pid), signal.SIGKILL)
            except OSError:
                self.proc.kill()
        with contextlib.suppress(OSError):
            os.close(self.master_fd)


class PTYManager:
    """Manages multiple concurrent interactive PTY sessions per (repo_id, pr_number)."""

    def __init__(self) -> None:
        # pr_key -> {session_id: PTYSession}
        self._by_pr: dict[str, dict[str, PTYSession]] = {}
        self._seq: dict[str, int] = {}

    @staticmethod
    def _pr_key(repo_id: str, pr_number: int) -> str:
        return f"{repo_id.strip('/').replace('/', '__')}__pr-{pr_number}"

    def _clean_dead(self, pr_key: str) -> dict[str, PTYSession]:
        bucket = self._by_pr.get(pr_key)
        if not bucket:
            return {}
        for sid, sess in list(bucket.items()):
            if not sess.is_alive():
                bucket.pop(sid, None)
        return bucket

    def list_sessions(self, repo_id: str, pr_number: int) -> list[dict[str, Any]]:
        bucket = self._clean_dead(self._pr_key(repo_id, pr_number))
        return [{"id": s.session_id, "title": s.title} for s in bucket.values()]

    def list_active_prs(self, repo_id: str) -> list[int]:
        prefix = f"{repo_id.strip('/').replace('/', '__')}__pr-"
        nums: list[int] = []
        for pr_key in list(self._by_pr.keys()):
            bucket = self._clean_dead(pr_key)
            if bucket and pr_key.startswith(prefix):
                tail = pr_key[len(prefix) :]
                if tail.isdigit():
                    nums.append(int(tail))
        return nums

    def next_session_meta(self, repo_id: str, pr_number: int, cmd_alias: str) -> tuple[str, str]:
        pr_key = self._pr_key(repo_id, pr_number)
        idx = self._seq.get(pr_key, 0) + 1
        self._seq[pr_key] = idx
        base_name = {"codex": "Codex", "cursor": "Cursor"}.get(cmd_alias.strip(), "Shell")
        return str(idx), f"{base_name} #{idx}"

    def get_or_create(
        self,
        repo_id: str,
        pr_number: int,
        session_id: str,
        title: str,
        worktree_dir: Path,
        context_file: Path,
        init_cmd: str = "",
        rows: int = 32,
        cols: int = 90,
    ) -> tuple[PTYSession, bool]:
        pr_key = self._pr_key(repo_id, pr_number)
        bucket = self._clean_dead(pr_key)
        self._by_pr[pr_key] = bucket

        resolved_cmd = resolve_agent_command(init_cmd) if init_cmd else ""
        existing = bucket.get(session_id)
        if existing and existing.is_alive():
            existing.resize(rows, cols)
            if resolved_cmd:
                existing.write(resolved_cmd + "\r")
            return existing, False

        sess = PTYSession(
            session_id,
            title or f"Session #{session_id}",
            worktree_dir,
            context_file,
            repo_id=repo_id,
            rows=rows,
            cols=cols,
        )
        bucket[session_id] = sess
        if resolved_cmd:
            asyncio.get_running_loop().call_later(0.25, sess.write, resolved_cmd + "\r")
        return sess, True

    def kill_session(self, repo_id: str, pr_number: int, session_id: str | None = None) -> None:
        pr_key = self._pr_key(repo_id, pr_number)
        bucket = self._by_pr.get(pr_key)
        if not bucket:
            return
        if session_id is None:
            for s in list(bucket.values()):
                s.close()
            bucket.clear()
        else:
            sess = bucket.pop(session_id, None)
            if sess:
                sess.close()
