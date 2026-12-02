# PR Pilot

A lightweight, customizable PR review desktop workbench for open-source maintainers.

## Features

- **Resizable PR Triage Sidebar**: Multi-repo switching, GraphQL sync, collapsible module tags, star pinning, sort by `Updated / Smallest / Newest`, and automatic delta badges (`NEW`, `NEW COMMIT`, `+N` comments, `Conflict`, `Approved`, CI status).
- **Embedded Native GitHub View**: Headerless Electron `<webview>` with persistent GitHub login session (`persist:github`) so native PR discussions, inline comments, CI logs, approvals, and merges work out of the box.
- **Multi-Session Interactive Agent Terminal**: Embedded `xterm.js` + real POSIX PTY sessions automatically checked out into isolated per-PR `git worktree` directories—run `Codex`, `Cursor Agent`, or interactive shells concurrently with persistent scrollback across PR switches.
- **Dual Layouts & Global Theme Sync**: Switch between side-by-side (`Right`) and `60:40` top-bottom (`Bottom`) resizable layouts, with one-click Light/Dark mode synchronized across the app, GitHub webview, and terminal.
- **Customizable Quick Prompts**: Built-in and user-editable one-click maintainer prompt templates (`Summary`, `Deep Review`, `Draft Comments`, `Test Check`, `Recent Commits`, `API & Docs`).
- **Decoupled Repo Profiles**: Core code (`pr_pilot/`, `web/`, `desktop/`) is 100% repository-agnostic; repository-specific module mappings and review guidelines live in `profiles/*.yaml`.

## Quickstart

```bash
# 1. Backend setup
uv venv .venv
uv pip install --python .venv/bin/python -e ".[dev]"

# 2. Frontend & Electron setup
npm install --prefix web
npm run build --prefix web

# 3. Launch Desktop App (auto-starts backend if not already running)
./desktop.sh
```
