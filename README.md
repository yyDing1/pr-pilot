<p align="center">
  <img src="./assets/logo.png" width="96" alt="PR Pilot Logo">
</p>

<h1 align="center">PR Pilot</h1>

<p align="center">
  A lightweight desktop workbench for open-source maintainers to triage pull requests, review on native GitHub, and run concurrent local coding agents (<code>Codex</code>, <code>Cursor Agent</code>, <code>Shell</code>) in isolated per-PR Git worktrees.
</p>

<p align="center">
  <img src="./assets/overview-dark.png" width="100%" alt="PR Pilot side-by-side dark mode overview">
</p>

## Quickstart

**Prerequisites:** Python 3.10+, Node.js 20+, `git`, and a GitHub credential (`gh auth login`, macOS Git Keychain, or `GITHUB_TOKEN`).

```bash
# 1. Backend environment
uv venv .venv
uv pip install --python .venv/bin/python -e ".[dev]"

# 2. Frontend & Electron shell
npm install --prefix web
npm run build --prefix web

# 3. Launch Desktop App (auto-starts local backend on 127.0.0.1:8765)
./desktop.sh
```

---

## Usage Guide

### 1. PR Triage & Delta Tracking (Left Sidebar)
- **Switch & Add Repos**: Use the top-left selector to switch repositories, `+` to add any `owner/name` repo, and **Sync** to pull fresh PR metadata via GitHub GraphQL.
- **Activity Signals**: Unread PRs and PRs updated since your last visit highlight automatically with **`NEW`**, **`NEW COMMIT`**, and **`+N` comment** badges, alongside CI status dots, `Conflict` / `Approved` / `Draft` tags, file counts, and `+add / -del` stats.
- **Quick Filters & Sort**: Filter to **Updated** (only PRs with new activity) or **No Drafts**, sort by `Updated` / `Smallest` / `Newest`, star (`★`) priority PRs to the top, or click **`✓✓`** to mark the current queue as seen.

### 2. Dual Layouts & Synchronized Light/Dark Mode
Click the top-right **Sun/Moon** button to switch Light/Dark themes across the UI, embedded GitHub view, and terminal simultaneously. Use the **Columns / Rows** toggle next to it to switch between side-by-side and `60:40` top-bottom layouts (all split borders are drag-resizable):

<p align="center">
  <img src="./assets/bottom-light.png" width="100%" alt="PR Pilot 60:40 bottom split in light mode">
</p>

- **First-time GitHub Sign-in**: Click **Sign in to GitHub** in the center top bar once; your session persists locally across restarts so inline comments, approvals, CI logs, and merges work natively.

### 3. Multi-Session Agent Terminal & Custom Prompts
- **Isolated Per-PR Worktrees**: Clicking **Start Codex**, **Start Cursor**, or **Shell** checks out the selected PR into an isolated `~/.cache/pr-pilot/worktrees/` directory (sharing local Git objects via `alternates` with zero extra disk copy).
- **Concurrent Tabs**: Click **`+`** in the Agent tab bar to open multiple parallel sessions per PR (e.g., `Codex #1` for architecture review + `Shell #2` for running `pytest`). Sessions stay alive when switching between PRs.
- **One-Click & Customizable Prompts**: Click `Summary`, `Deep Review`, `Draft Comments`, `Test Check`, `Recent Commits`, or `API & Docs` to inject structured instructions into the active Agent, or click **Prompts** to edit/add your own templates:

<p align="center">
  <img src="./assets/custom-prompts.png" width="85%" alt="Customize Quick Agent Prompts modal">
</p>

---

## Repository Configuration

Core code (`pr_pilot/`, `web/`, `desktop/`) is repository-agnostic. Optional per-repo settings live in two places:
- `config/repos.yaml` — Default repositories and optional `local_seed_paths` (for zero-copy Git object sharing).
- `profiles/<owner>__<repo>.yaml` — Maps file path globs to module filter tags and defines repo-specific `review_prompt` guidelines injected into `{{context_file}}`.
