import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Columns2,
  LogIn,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Rows2,
  SquareTerminal,
  Star,
  Sun,
  UserCheck,
} from 'lucide-react';
import { AgentPanel } from './components/AgentPanel';
import type { PRItem, RepoItem, ThemeMode } from './types';

declare global {
  interface Window {
    electronAPI?: {
      setTheme: (mode: ThemeMode) => Promise<string>;
      getGhStatus: () => Promise<{ loggedIn: boolean; user: string }>;
      ensureGhLogin: (forceWeb?: boolean) => Promise<{ loggedIn: boolean; user: string; launchedWeb?: boolean }>;
    };
  }
  namespace React.JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        src?: string;
        partition?: string;
        allowpopups?: string;
      };
    }
  }
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `HTTP ${res.status}`);
  }
  return res.json();
}

function formatAge(iso: string): string {
  if (!iso) return '';
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return 'now';
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h`;
  return `${Math.floor(sec / 86400)}d`;
}

const isElectron = navigator.userAgent.toLowerCase().includes('electron');

export const App: React.FC = () => {
  const [theme, setTheme] = useState<ThemeMode>(() =>
    localStorage.getItem('pr_pilot_theme') === 'light' ? 'light' : 'dark',
  );
  const [repos, setRepos] = useState<RepoItem[]>([]);
  const [repoId, setRepoId] = useState('');
  const [prs, setPrs] = useState<PRItem[]>([]);
  const [syncing, setSyncing] = useState(false);

  // Filters & sorting
  const [query, setQuery] = useState('');
  const [area, setArea] = useState<string | null>(null);
  const [tagsExpanded, setTagsExpanded] = useState(false);
  const [onlyUpdated, setOnlyUpdated] = useState(false);
  const [hideDrafts, setHideDrafts] = useState(false);
  const [sortBy, setSortBy] = useState<'updated' | 'smallest' | 'newest'>('updated');

  // Layout & sizing
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [leftWidth, setLeftWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('pr_pilot_left_width'));
    return saved >= 240 && saved <= 700 ? saved : 370;
  });
  const [leftDragging, setLeftDragging] = useState(false);
  const [agentLayout, setAgentLayout] = useState<'right' | 'bottom'>(() =>
    localStorage.getItem('pr_pilot_layout') === 'bottom' ? 'bottom' : 'right',
  );

  // Center GitHub webview state
  const [selectedPR, setSelectedPR] = useState<number | null>(null);
  const [customUrl, setCustomUrl] = useState<string | null>(null);
  const [ghUser, setGhUser] = useState<string | null>(null);
  const [ghCli, setGhCli] = useState<{ loggedIn: boolean; user: string } | null>(null);
  const webviewRef = useRef<any>(null);
  const ghPollRef = useRef<number | null>(null);

  const refreshGhCli = useCallback(async (tryAutoSync = false) => {
    if (!window.electronAPI) return null;
    const st = tryAutoSync
      ? await window.electronAPI.ensureGhLogin(false)
      : await window.electronAPI.getGhStatus();
    setGhCli({ loggedIn: st.loggedIn, user: st.user });
    return st;
  }, []);

  const triggerGhWebAuth = useCallback(async () => {
    if (!window.electronAPI) return;
    const synced = await window.electronAPI.ensureGhLogin(false);
    if (synced.loggedIn) {
      setGhCli({ loggedIn: true, user: synced.user });
      return;
    }
    await window.electronAPI.ensureGhLogin(true);
    if (ghPollRef.current) window.clearInterval(ghPollRef.current);
    let ticks = 0;
    ghPollRef.current = window.setInterval(async () => {
      ticks += 1;
      const cur = await refreshGhCli(false);
      if (cur?.loggedIn || ticks >= 24) {
        if (ghPollRef.current) window.clearInterval(ghPollRef.current);
      }
    }, 3000);
  }, [refreshGhCli]);

  const syncWebviewColorScheme = useCallback((mode: ThemeMode) => {
    const wv = webviewRef.current;
    if (!wv || !isElectron) return;
    wv.executeJavaScript?.(
      `(() => {
        const root = document.documentElement;
        if (!root) return;
        root.setAttribute('data-color-mode', '${mode}');
        root.setAttribute('data-light-theme', 'light');
        root.setAttribute('data-dark-theme', 'dark');
      })();`,
    ).catch(() => {});
  }, []);

  // Sync global Light / Dark across HTML root, Electron nativeTheme, and GitHub <webview>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('pr_pilot_theme', theme);
    window.electronAPI?.setTheme(theme).catch(() => {});
    syncWebviewColorScheme(theme);
  }, [theme, syncWebviewColorScheme]);

  const toggleAgentLayout = (next?: 'right' | 'bottom') => {
    setAgentLayout((prev) => {
      const target = next ?? (prev === 'right' ? 'bottom' : 'right');
      localStorage.setItem('pr_pilot_layout', target);
      return target;
    });
  };

  const loadRepos = async () => {
    const data = await api<{ repos: RepoItem[] }>('/api/repos');
    setRepos(data.repos);
    if (!repoId && data.repos.length > 0) setRepoId(data.repos[0].repo_id);
  };

  const loadPRs = async (targetRepo: string) => {
    if (!targetRepo) return;
    const data = await api<{ items: PRItem[] }>(`/api/repos/${targetRepo}/prs`);
    setPrs(data.items);
    if (data.items.length > 0) {
      setSelectedPR((prev) =>
        prev && data.items.some((p) => p.number === prev) ? prev : data.items[0].number,
      );
    } else {
      setSelectedPR(null);
    }
  };

  useEffect(() => {
    loadRepos();
    refreshGhCli(true);
    return () => {
      if (ghPollRef.current) window.clearInterval(ghPollRef.current);
    };
  }, [refreshGhCli]);

  useEffect(() => {
    if (repoId) {
      setArea(null);
      setCustomUrl(null);
      loadPRs(repoId);
    }
  }, [repoId]);

  useEffect(() => {
    if (!repoId || selectedPR === null) return;
    const cur = prs.find((p) => p.number === selectedPR);
    if (!cur || (cur.delta_status === 'seen' && cur.new_comments === 0)) return;

    const timer = window.setTimeout(() => {
      api(`/api/repos/${repoId}/prs/${selectedPR}/seen`, { method: 'POST' })
        .then(() => {
          setPrs((prev) =>
            prev.map((p) =>
              p.number === selectedPR ? { ...p, delta_status: 'seen', new_comments: 0 } : p,
            ),
          );
        })
        .catch(() => {});
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [repoId, selectedPR, prs]);

  const prUrl = repoId && selectedPR !== null ? `https://github.com/${repoId}/pull/${selectedPR}` : '';
  const targetUrl = customUrl || prUrl;

  useEffect(() => {
    const wv = webviewRef.current;
    if (!wv || !isElectron) return;

    const onWebviewReady = async () => {
      syncWebviewColorScheme(theme);
      try {
        const login: string = await wv.executeJavaScript(
          `document.querySelector('meta[name="user-login"]')?.getAttribute('content') || ''`,
        );
        setGhUser(login.trim());
        const currentWvUrl: string = wv.getURL?.() || '';
        if (login.trim() && customUrl && !currentWvUrl.includes('/login') && !currentWvUrl.includes('/logout')) {
          setCustomUrl(null);
        }
      } catch {
        // ignore transient navigation errors
      }
    };

    wv.addEventListener('dom-ready', onWebviewReady);
    wv.addEventListener('did-navigate', onWebviewReady);
    wv.addEventListener('did-navigate-in-page', onWebviewReady);
    return () => {
      wv.removeEventListener('dom-ready', onWebviewReady);
      wv.removeEventListener('did-navigate', onWebviewReady);
      wv.removeEventListener('did-navigate-in-page', onWebviewReady);
    };
  }, [targetUrl, customUrl, theme, syncWebviewColorScheme]);

  const syncRepo = async () => {
    if (!repoId || syncing) return;
    setSyncing(true);
    try {
      await api(`/api/repos/${repoId}/sync`, { method: 'POST' });
      await loadRepos();
      await loadPRs(repoId);
    } finally {
      setSyncing(false);
    }
  };

  const addRepo = async () => {
    const input = window.prompt('Enter GitHub repo (owner/name):', 'verl-project/verl-omni');
    if (!input || !input.includes('/')) return;
    const res = await api<{ repo: RepoItem }>('/api/repos', {
      method: 'POST',
      body: JSON.stringify({ repo: input.trim() }),
    });
    await loadRepos();
    setRepoId(res.repo.repo_id);
  };

  const togglePin = async (pr: PRItem, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextPinned = !pr.pinned;
    setPrs((prev) => prev.map((p) => (p.number === pr.number ? { ...p, pinned: nextPinned } : p)));
    await api(`/api/repos/${repoId}/prs/${pr.number}/pin`, {
      method: 'POST',
      body: JSON.stringify({ pinned: nextPinned }),
    });
  };

  const markAllSeen = async () => {
    if (!repoId) return;
    await api(`/api/repos/${repoId}/prs/seen-all`, { method: 'POST' });
    setPrs((prev) => prev.map((p) => ({ ...p, delta_status: 'seen', new_comments: 0 })));
  };

  const openGitHubLogin = () => {
    const returnPath = repoId && selectedPR !== null ? `/${repoId}/pull/${selectedPR}` : '/';
    setCustomUrl(`https://github.com/login?return_to=${encodeURIComponent(returnPath)}`);
    // Simultaneously authenticate `gh` CLI so Agents can post PR comments/reviews
    triggerGhWebAuth();
  };

  const areaCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    prs.forEach((p) => p.areas.forEach((a) => (counts[a] = (counts[a] || 0) + 1)));
    return Object.entries(counts).sort((a, b) => b[1] - a[1]);
  }, [prs]);

  const updatedCount = useMemo(
    () => prs.filter((p) => p.delta_status !== 'seen' || p.new_comments > 0).length,
    [prs],
  );

  const filteredPRs = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = prs.filter((p) => {
      if (hideDrafts && p.is_draft) return false;
      if (onlyUpdated && p.delta_status === 'seen' && p.new_comments === 0) return false;
      if (area && !p.areas.includes(area)) return false;
      if (q && !`#${p.number} ${p.title} ${p.author}`.toLowerCase().includes(q)) return false;
      return true;
    });

    return [...base].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (sortBy === 'smallest') {
        return a.additions + a.deletions - (b.additions + b.deletions);
      }
      if (sortBy === 'newest') {
        return b.number - a.number;
      }
      return b.updated_at.localeCompare(a.updated_at);
    });
  }, [prs, query, area, hideDrafts, onlyUpdated, sortBy]);

  const startLeftResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setLeftDragging(true);
    const onMove = (ev: MouseEvent) => {
      const next = Math.min(Math.max(ev.clientX, 250), 680);
      setLeftWidth(next);
      localStorage.setItem('pr_pilot_left_width', String(next));
    };
    const onUp = () => {
      setLeftDragging(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div className="h-screen w-screen flex bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-hidden">
      {leftDragging && <div className="fixed inset-0 z-50 cursor-col-resize select-none" />}

      {/* Left Sidebar: Resizable PR List */}
      {leftCollapsed ? (
        <aside className="w-10 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex flex-col items-center py-3">
          <button
            onClick={() => setLeftCollapsed(false)}
            title="Expand PR List"
            className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-900 text-slate-500 dark:text-slate-400 cursor-pointer"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        </aside>
      ) : (
        <aside
          style={{ width: `${leftWidth}px` }}
          className="relative shrink-0 border-r border-slate-200 dark:border-slate-800 flex flex-col bg-slate-50/50 dark:bg-slate-950"
        >
          <div
            onMouseDown={startLeftResize}
            onDoubleClick={() => {
              setLeftWidth(370);
              localStorage.setItem('pr_pilot_left_width', '370');
            }}
            title="Drag to resize (double-click to reset)"
            className={`absolute -right-1 top-0 bottom-0 w-2 z-20 cursor-col-resize transition-colors ${
              leftDragging ? 'bg-indigo-500' : 'hover:bg-indigo-500/60'
            }`}
          />

          {/* Top Controls */}
          <div className="p-3 border-b border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <img
                  src="/logo.png"
                  alt="PR Pilot"
                  className="w-6 h-6 rounded-md shrink-0 select-none"
                />
                <select
                  value={repoId}
                  onChange={(e) => setRepoId(e.target.value)}
                  className="flex-1 min-w-0 px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100"
                >
                  {repos.map((r) => (
                    <option key={r.repo_id} value={r.repo_id}>
                      {r.repo_id} ({r.open_pr_count})
                    </option>
                  ))}
                </select>
                <button
                  onClick={addRepo}
                  title="Add repository"
                  className="p-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>

              <button
                onClick={syncRepo}
                disabled={syncing}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white disabled:opacity-50 cursor-pointer shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Syncing' : 'Sync'}
              </button>

              <button
                onClick={() => setLeftCollapsed(true)}
                title="Collapse PR List"
                className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-900 text-slate-500 dark:text-slate-400 cursor-pointer shrink-0"
              >
                <PanelLeftClose className="w-3.5 h-3.5" />
              </button>
            </div>

            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search #PR, title, @author..."
              className="w-full px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500"
            />

            {/* Quick Filter & Sort Bar */}
            <div className="flex items-center justify-between gap-1.5 text-[11px]">
              <div className="flex items-center gap-1 flex-wrap">
                <button
                  onClick={() => setOnlyUpdated((v) => !v)}
                  className={`px-2 py-0.5 rounded border cursor-pointer ${
                    onlyUpdated
                      ? 'bg-indigo-600 text-white border-indigo-600 dark:bg-indigo-600/30 dark:border-indigo-500/60 dark:text-indigo-200 font-medium'
                      : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  Updated {updatedCount > 0 ? `(${updatedCount})` : ''}
                </button>
                <button
                  onClick={() => setHideDrafts((v) => !v)}
                  className={`px-2 py-0.5 rounded border cursor-pointer ${
                    hideDrafts
                      ? 'bg-indigo-600 text-white border-indigo-600 dark:bg-indigo-600/30 dark:border-indigo-500/60 dark:text-indigo-200 font-medium'
                      : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  No Drafts
                </button>
                {updatedCount > 0 && (
                  <button
                    onClick={markAllSeen}
                    title="Mark all current PRs as seen"
                    className="p-1 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-300 cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 text-slate-700 dark:text-slate-300 text-[11px]"
              >
                <option value="updated">Updated</option>
                <option value="smallest">Smallest</option>
                <option value="newest">Newest</option>
              </select>
            </div>

            {/* Collapsible Area Tags */}
            {areaCounts.length > 0 &&
              (() => {
                const PREVIEW_LIMIT = 3;
                const hasMore = areaCounts.length > PREVIEW_LIMIT;
                const visibleTags = tagsExpanded
                  ? areaCounts
                  : [
                      ...areaCounts.slice(0, PREVIEW_LIMIT),
                      ...(area && !areaCounts.slice(0, PREVIEW_LIMIT).some(([n]) => n === area)
                        ? areaCounts.filter(([n]) => n === area)
                        : []),
                    ];
                const hiddenCount = areaCounts.length - visibleTags.length;

                return (
                  <div className="flex items-center gap-1 flex-wrap max-h-36 overflow-y-auto">
                    <button
                      onClick={() => setArea(null)}
                      className={`px-1.5 py-0.5 rounded text-[11px] cursor-pointer ${
                        area === null
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-200/70 dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      All
                    </button>
                    {visibleTags.map(([name, cnt]) => (
                      <button
                        key={name}
                        onClick={() => setArea(area === name ? null : name)}
                        className={`px-1.5 py-0.5 rounded text-[11px] font-mono cursor-pointer ${
                          area === name
                            ? 'bg-indigo-600 text-white'
                            : 'bg-slate-200/70 dark:bg-slate-900 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        {name} {cnt}
                      </button>
                    ))}
                    {hasMore && (
                      <button
                        onClick={() => setTagsExpanded((v) => !v)}
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] bg-white dark:bg-slate-900/80 border border-slate-300 dark:border-slate-800 text-slate-600 dark:text-slate-400 cursor-pointer"
                      >
                        {tagsExpanded ? (
                          <>
                            Less <ChevronUp className="w-3 h-3" />
                          </>
                        ) : (
                          <>
                            +{hiddenCount} more <ChevronDown className="w-3 h-3" />
                          </>
                        )}
                      </button>
                    )}
                  </div>
                );
              })()}
          </div>

          {/* PR Cards List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800/70">
            {filteredPRs.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                {prs.length === 0 ? 'Click Sync to load PRs.' : 'No matching PRs.'}
              </div>
            ) : (
              filteredPRs.map((pr) => {
                const active = customUrl === null && pr.number === selectedPR;
                const isUnread = pr.delta_status !== 'seen' || pr.new_comments > 0;
                const ciColor =
                  pr.ci_state === 'SUCCESS'
                    ? 'bg-emerald-500 dark:bg-emerald-400'
                    : pr.ci_state === 'FAILURE' || pr.ci_state === 'ERROR'
                      ? 'bg-rose-500 dark:bg-rose-400'
                      : pr.ci_state === 'PENDING' || pr.ci_state === 'EXPECTED'
                        ? 'bg-amber-500 dark:bg-amber-400'
                        : 'bg-slate-400 dark:bg-slate-600';

                return (
                  <div
                    key={pr.number}
                    onClick={() => {
                      setCustomUrl(null);
                      setSelectedPR(pr.number);
                    }}
                    className={`group px-3 py-2.5 cursor-pointer transition-colors ${
                      active
                        ? 'bg-indigo-50 dark:bg-indigo-600/15 border-l-2 border-l-indigo-600 dark:border-l-indigo-500'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-900/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        <button
                          onClick={(e) => togglePin(pr, e)}
                          title={pr.pinned ? 'Unpin PR' : 'Pin PR to top'}
                          className={`shrink-0 cursor-pointer ${
                            pr.pinned
                              ? 'text-amber-500 dark:text-amber-400'
                              : 'text-slate-300 dark:text-slate-700 hover:text-slate-500 opacity-0 group-hover:opacity-100'
                          }`}
                        >
                          <Star className={`w-3.5 h-3.5 ${pr.pinned ? 'fill-amber-400' : ''}`} />
                        </button>

                        <span title={`CI: ${pr.ci_state}`} className={`w-2 h-2 rounded-full shrink-0 ${ciColor}`} />
                        <span className="font-mono text-xs text-indigo-600 dark:text-indigo-400 shrink-0">
                          #{pr.number}
                        </span>
                        <span
                          className={`text-xs truncate ${
                            isUnread
                              ? 'font-semibold text-slate-950 dark:text-white'
                              : 'font-normal text-slate-600 dark:text-slate-300/80'
                          }`}
                        >
                          {pr.title}
                        </span>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {pr.delta_status === 'new_pr' && (
                          <span className="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-sky-100 dark:bg-sky-500/20 text-sky-700 dark:text-sky-300 border border-sky-300 dark:border-sky-500/30">
                            NEW
                          </span>
                        )}
                        {pr.delta_status === 'new_commit' && (
                          <span className="px-1.5 py-0.2 rounded text-[10px] font-semibold bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-500/30">
                            NEW COMMIT
                          </span>
                        )}
                        {pr.new_comments > 0 && (
                          <span
                            title={`${pr.new_comments} new comment(s) since last viewed`}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[10px] font-mono bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-300 dark:border-indigo-500/30"
                          >
                            <MessageSquare className="w-2.5 h-2.5" />+{pr.new_comments}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="mt-1 pl-5 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <div className="flex items-center gap-1.5 min-w-0 truncate">
                        <span className="truncate max-w-[95px]">@{pr.author}</span>
                        {pr.updated_at && <span className="opacity-75 shrink-0">· {formatAge(pr.updated_at)}</span>}

                        {pr.is_draft && (
                          <span className="px-1 rounded text-[10px] bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400 shrink-0">
                            Draft
                          </span>
                        )}
                        {pr.mergeable === 'CONFLICTING' && (
                          <span className="px-1 rounded text-[10px] bg-rose-100 dark:bg-rose-950/80 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-700/40 shrink-0">
                            Conflict
                          </span>
                        )}
                        {pr.review_decision === 'APPROVED' && (
                          <span className="px-1 rounded text-[10px] bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700/40 shrink-0">
                            Approved
                          </span>
                        )}
                        {pr.review_decision === 'CHANGES_REQUESTED' && (
                          <span className="px-1 rounded text-[10px] bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700/40 shrink-0">
                            Changes req
                          </span>
                        )}
                        {pr.has_pty && (
                          <span title="Active Agent session running" className="text-emerald-600 dark:text-emerald-400 shrink-0">
                            <SquareTerminal className="w-3 h-3" />
                          </span>
                        )}
                      </div>

                      <div className="font-mono text-[11px] shrink-0 flex items-center gap-2">
                        {pr.changed_files_count > 0 && (
                          <span className="text-slate-400 dark:text-slate-500">{pr.changed_files_count}f</span>
                        )}
                        <span>
                          <span className="text-emerald-600 dark:text-emerald-400">+{pr.additions}</span>{' '}
                          <span className="text-rose-600 dark:text-rose-400">-{pr.deletions}</span>
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* Right Workspace */}
      <div
        className={`flex-1 flex min-w-0 min-h-0 ${
          agentLayout === 'bottom' ? 'flex-col' : 'flex-row'
        }`}
      >
        <main className="flex-1 flex flex-col min-w-0 min-h-0 bg-white dark:bg-slate-950">
          <div
            className={`h-11 px-4 border-b flex items-center justify-between gap-3 shrink-0 text-xs ${
              ghUser
                ? 'bg-slate-50 dark:bg-slate-900/70 border-slate-200 dark:border-slate-800'
                : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-700/40'
            }`}
          >
            {ghUser ? (
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-emerald-500 dark:bg-emerald-400 shrink-0" />
                <img
                  src={`https://github.com/${ghUser}.png?size=40`}
                  alt={ghUser}
                  className="w-5 h-5 rounded-full border border-slate-300 dark:border-slate-700 shrink-0"
                />
                <span className="text-slate-800 dark:text-slate-200 font-medium flex items-center gap-1 truncate">
                  Signed in as <span className="font-mono text-emerald-700 dark:text-emerald-300">@{ghUser}</span>
                  <UserCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 ml-0.5 shrink-0" />
                </span>
                {isElectron &&
                  (ghCli?.loggedIn ? (
                    <span
                      title={`gh CLI authenticated as @${ghCli.user} (Agents can post PR comments)`}
                      className="px-1.5 py-0.5 rounded text-[11px] font-mono bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700/50 shrink-0"
                    >
                      gh CLI ✓
                    </span>
                  ) : (
                    <button
                      onClick={triggerGhWebAuth}
                      title="Authenticate gh CLI so Agents can comment on PRs"
                      className="px-2 py-0.5 rounded text-[11px] font-medium bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700/50 hover:brightness-105 cursor-pointer shrink-0"
                    >
                      Auth gh CLI
                    </button>
                  ))}
              </div>
            ) : (
              <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200 min-w-0">
                <span className="w-2 h-2 rounded-full bg-amber-500 dark:bg-amber-400 animate-pulse shrink-0" />
                <span className="font-medium truncate">
                  {ghUser === null
                    ? 'Checking GitHub session...'
                    : 'Not signed in to GitHub — sign in to comment, approve, and merge'}
                </span>
              </div>
            )}

            <div className="flex items-center gap-2 shrink-0">
              {customUrl && selectedPR !== null && (
                <button
                  onClick={() => setCustomUrl(null)}
                  className="px-2.5 py-1 rounded bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                  Back to PR #{selectedPR}
                </button>
              )}
              {ghUser ? (
                <button
                  onClick={() => setCustomUrl('https://github.com/logout')}
                  className="px-2.5 py-1 rounded bg-white dark:bg-slate-800/80 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  Sign out
                </button>
              ) : (
                !customUrl && (
                  <button
                    onClick={openGitHubLogin}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    Sign in to GitHub
                  </button>
                )
              )}

              {/* Global Light / Dark Theme Toggle (syncs UI + GitHub browser + Terminal) */}
              <button
                onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
                title={theme === 'dark' ? 'Switch to Light mode' : 'Switch to Dark mode'}
                className="p-1.5 rounded-md border border-slate-300 dark:border-slate-700/80 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              </button>

              {/* Layout Switcher */}
              <div
                title="Switch Agent window layout (Right vs Bottom)"
                className="inline-flex rounded-md border border-slate-300 dark:border-slate-700/80 bg-white dark:bg-slate-900 overflow-hidden"
              >
                <button
                  onClick={() => toggleAgentLayout('right')}
                  title="Dock Agent Right"
                  className={`p-1.5 cursor-pointer ${
                    agentLayout === 'right'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Columns2 className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => toggleAgentLayout('bottom')}
                  title="Dock Agent Bottom"
                  className={`p-1.5 cursor-pointer ${
                    agentLayout === 'bottom'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  <Rows2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {!targetUrl ? (
            <div className="flex-1 flex items-center justify-center text-xs text-slate-400 dark:text-slate-500">
              Select a PR from the left list
            </div>
          ) : isElectron ? (
            <webview
              ref={webviewRef}
              src={targetUrl}
              partition="persist:github"
              allowpopups="true"
              className="flex-1 w-full h-full bg-white dark:bg-slate-950"
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center text-xs text-slate-500">
              <p>Please view inside the PR Pilot Desktop window.</p>
            </div>
          )}
        </main>

        <AgentPanel
          repoId={repoId}
          prNumber={selectedPR}
          theme={theme}
          layout={agentLayout}
          onToggleLayout={() => toggleAgentLayout()}
          onSessionsChange={(num, hasActive) =>
            setPrs((prev) => prev.map((p) => (p.number === num ? { ...p, has_pty: hasActive } : p)))
          }
        />
      </div>
    </div>
  );
};

export default App;
