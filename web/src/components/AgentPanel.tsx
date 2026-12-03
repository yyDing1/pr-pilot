import React, { useEffect, useRef, useState } from 'react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  Columns2,
  PanelBottomClose,
  PanelBottomOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Rows2,
  Send,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react';
import type { PromptTemplate, ThemeMode } from '../types';

interface SessionTab {
  id: string;
  title: string;
  initCmd?: string;
}

interface Props {
  repoId: string;
  prNumber: number | null;
  theme: ThemeMode;
  layout: 'right' | 'bottom';
  onToggleLayout: () => void;
  onSessionsChange?: (prNumber: number, hasActive: boolean) => void;
}

const DARK_TERM_THEME: ITheme = {
  background: '#090d16',
  foreground: '#e2e8f0',
  cursor: '#818cf8',
  selectionBackground: 'rgba(99, 102, 241, 0.35)',
  black: '#1e293b',
  red: '#f87171',
  green: '#4ade80',
  yellow: '#facc15',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#f1f5f9',
};

const LIGHT_TERM_THEME: ITheme = {
  background: '#ffffff',
  foreground: '#0f172a',
  cursor: '#4f46e5',
  selectionBackground: 'rgba(79, 70, 229, 0.2)',
  black: '#0f172a',
  red: '#dc2626',
  green: '#16a34a',
  yellow: '#ca8a04',
  blue: '#2563eb',
  magenta: '#9333ea',
  cyan: '#0891b2',
  white: '#64748b',
  brightBlack: '#475569',
  brightWhite: '#334155',
};

export const AgentPanel: React.FC<Props> = ({
  repoId,
  prNumber,
  theme,
  layout,
  onToggleLayout,
  onSessionsChange,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const [width, setWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('pr_pilot_agent_width'));
    return saved >= 300 && saved <= 1200 ? saved : 520;
  });
  const [bottomRatio, setBottomRatio] = useState<number>(() => {
    const saved = Number(localStorage.getItem('pr_pilot_agent_bottom_ratio'));
    return saved >= 0.15 && saved <= 0.85 ? saved : 0.4;
  });
  const [dragging, setDragging] = useState(false);

  const [sessions, setSessions] = useState<SessionTab[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [showNewMenu, setShowNewMenu] = useState(false);
  const [defaultBranch, setDefaultBranch] = useState('main');

  // Quick prompts & customization modal
  const [prompts, setPrompts] = useState<PromptTemplate[]>([]);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [draftPrompts, setDraftPrompts] = useState<PromptTemplate[]>([]);
  const [draftBySession, setDraftBySession] = useState<Record<string, string>>({});

  const containerRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const themeRef = useRef<ThemeMode>(theme);
  themeRef.current = theme;

  useEffect(() => {
    fetch('/api/prompts')
      .then((r) => r.json())
      .then((d) => setPrompts(d.prompts || []))
      .catch(() => {});
  }, []);

  // Dynamically update live xterm theme when global Light/Dark toggles
  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = theme === 'light' ? LIGHT_TERM_THEME : DARK_TERM_THEME;
    }
  }, [theme]);

  useEffect(() => {
    setShowNewMenu(false);
    if (!repoId || prNumber === null) {
      setSessions([]);
      setActiveSessionId(null);
      return;
    }
    fetch(`/api/repos/${repoId}/prs/${prNumber}/pty/sessions`)
      .then((r) => r.json())
      .then((d) => {
        const list: SessionTab[] = d.sessions || [];
        setSessions(list);
        setActiveSessionId(list.length > 0 ? list[list.length - 1].id : null);
        if (d.default_branch) setDefaultBranch(d.default_branch);
      })
      .catch(() => {
        setSessions([]);
        setActiveSessionId(null);
      });
  }, [repoId, prNumber]);

  const activeTab = sessions.find((s) => s.id === activeSessionId) || null;

  useEffect(() => {
    if (collapsed || !activeTab || !repoId || prNumber === null || !containerRef.current) {
      return;
    }

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12.5,
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, monospace',
      theme: themeRef.current === 'light' ? LIGHT_TERM_THEME : DARK_TERM_THEME,
      scrollback: 50000,
      smoothScrollDuration: 0,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(containerRef.current);
    fitAddon.fit();

    termRef.current = term;
    fitRef.current = fitAddon;

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams({
      rows: String(term.rows || 32),
      cols: String(term.cols || 90),
      title: activeTab.title,
    });
    if (activeTab.initCmd) {
      qs.set('cmd', activeTab.initCmd);
      setSessions((prev) =>
        prev.map((s) => (s.id === activeTab.id ? { ...s, initCmd: undefined } : s)),
      );
    }

    const ws = new WebSocket(
      `${proto}//${window.location.host}/api/repos/${repoId}/prs/${prNumber}/pty/${activeTab.id}?${qs.toString()}`,
    );
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;

    ws.onopen = () => {
      fitAddon.fit();
      ws.send(JSON.stringify({ type: 'resize', rows: term.rows, cols: term.cols }));
    };

    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(ev.data));
      } else {
        term.write(ev.data);
      }
    };

    const dataDisp = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    // Support Shift+Enter / Option+Enter / Cmd+Enter to insert a newline (\n) without submitting
    term.attachCustomKeyEventHandler((ev) => {
      if (
        ev.type === 'keydown' &&
        ev.key === 'Enter' &&
        !ev.isComposing &&
        (ev.shiftKey || ev.altKey || ev.metaKey)
      ) {
        ev.preventDefault();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'input', data: '\n' }));
        }
        return false;
      }
      return true;
    });

    const osc11Disp = term.parser.registerOscHandler(11, (payload) => {
      if (payload === '?' && ws.readyState === WebSocket.OPEN) {
        const rgb =
          themeRef.current === 'light' ? 'rgb:ffff/ffff/ffff' : 'rgb:0909/0d0d/1616';
        ws.send(JSON.stringify({ type: 'input', data: `\x1b]11;${rgb}\x07` }));
        return true;
      }
      return false;
    });

    // Block CSI 3 J (Erase Scrollback Buffer) emitted by TUI redraws so history is never wiped
    const csi3jDisp = term.parser.registerCsiHandler({ final: 'J' }, (params) => {
      if (params[0] === 3) {
        return true;
      }
      return false;
    });

    const resizeObs = new ResizeObserver(() => {
      try {
        fitAddon.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', rows: term.rows, cols: term.cols }));
        }
      } catch {
        // ignore transient layout resize errors
      }
    });
    resizeObs.observe(containerRef.current);
    composerRef.current?.focus();

    return () => {
      resizeObs.disconnect();
      csi3jDisp.dispose();
      osc11Disp.dispose();
      dataDisp.dispose();
      ws.close();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      wsRef.current = null;
    };
  }, [collapsed, activeSessionId, repoId, prNumber]);

  const createSession = async (cmd: string) => {
    if (!repoId || prNumber === null) return;
    setShowNewMenu(false);
    const res = await fetch(`/api/repos/${repoId}/prs/${prNumber}/pty/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cmd }),
    });
    if (!res.ok) return;
    const meta = await res.json();
    const tab: SessionTab = { id: meta.id, title: meta.title, initCmd: cmd };
    setSessions((prev) => [...prev, tab]);
    setActiveSessionId(tab.id);
    onSessionsChange?.(prNumber, true);
  };

  const closeSession = async (sid: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!repoId || prNumber === null) return;
    await fetch(`/api/repos/${repoId}/prs/${prNumber}/pty/${sid}`, { method: 'DELETE' });
    setSessions((prev) => {
      const remaining = prev.filter((s) => s.id !== sid);
      if (activeSessionId === sid) {
        setActiveSessionId(remaining.length > 0 ? remaining[remaining.length - 1].id : null);
      }
      onSessionsChange?.(prNumber, remaining.length > 0);
      return remaining;
    });
  };

  const draftKey = `${repoId}::${prNumber ?? ''}::${activeSessionId ?? ''}`;
  const composerText = draftBySession[draftKey] || '';

  const setComposerText = (val: string) => {
    setDraftBySession((prev) => ({ ...prev, [draftKey]: val }));
  };

  const sendTextToPty = (rawText: string) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    // Normalize CRLF -> LF (\n inserts multiline cleanly in both Codex & Cursor Agent without submitting)
    const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd();
    if (!normalized) return;
    wsRef.current.send(JSON.stringify({ type: 'input', data: normalized }));
    window.setTimeout(() => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'input', data: '\r' }));
      }
    }, 80);
  };

  const submitComposer = () => {
    if (!composerText.trim() || wsRef.current?.readyState !== WebSocket.OPEN) return;
    sendTextToPty(composerText);
    setComposerText('');
    if (composerRef.current) {
      composerRef.current.style.height = 'auto';
      composerRef.current.focus();
    }
  };

  const sendInterrupt = () => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'input', data: '\x1b' }));
    }
  };

  const firePromptTemplate = (tpl: PromptTemplate, editOnly = false) => {
    if (!prNumber) return;
    const expanded = tpl.prompt
      .replaceAll('{{pr_number}}', String(prNumber))
      .replaceAll('{{repo}}', repoId)
      .replaceAll('{{base_branch}}', defaultBranch)
      .replaceAll('{{context_file}}', `../pr-${prNumber}.context.md`)
      .trim();

    if (editOnly) {
      setComposerText(expanded);
      window.setTimeout(() => {
        if (composerRef.current) {
          composerRef.current.style.height = 'auto';
          composerRef.current.style.height = `${Math.min(composerRef.current.scrollHeight, 180)}px`;
          composerRef.current.focus();
        }
      }, 0);
      return;
    }
    sendTextToPty(expanded);
  };

  const openCustomizeModal = () => {
    setDraftPrompts(prompts.map((p) => ({ ...p })));
    setCustomizeOpen(true);
  };

  const saveCustomPrompts = async () => {
    const res = await fetch('/api/prompts', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompts: draftPrompts }),
    });
    if (res.ok) {
      const d = await res.json();
      setPrompts(d.prompts || []);
      setCustomizeOpen(false);
    }
  };

  const resetDefaultPrompts = async () => {
    const res = await fetch('/api/prompts/reset', { method: 'POST' });
    if (res.ok) {
      const d = await res.json();
      setPrompts(d.prompts || []);
      setDraftPrompts((d.prompts || []).map((p: PromptTemplate) => ({ ...p })));
    }
  };

  const isBottom = layout === 'bottom';

  if (collapsed) {
    return isBottom ? (
      <aside className="h-9 w-full shrink-0 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 flex items-center justify-between text-xs">
        <span className="text-slate-600 dark:text-slate-400 font-medium flex items-center gap-1.5">
          <SquareTerminal className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400" />
          {prNumber ? `PR #${prNumber} Agent (${sessions.length})` : 'Agent'}
        </span>
        <div className="flex items-center gap-1">
          <button
            onClick={onToggleLayout}
            title="Dock Agent to Right"
            className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-900 text-slate-500 dark:text-slate-400 cursor-pointer"
          >
            <Columns2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setCollapsed(false)}
            title="Expand Agent Terminal"
            className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-900 text-slate-500 dark:text-slate-400 cursor-pointer"
          >
            <PanelBottomOpen className="w-3.5 h-3.5" />
          </button>
        </div>
      </aside>
    ) : (
      <aside className="w-10 shrink-0 border-l border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex flex-col items-center py-3 gap-2">
        <button
          onClick={() => setCollapsed(false)}
          title="Expand Agent Terminal"
          className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-900 text-slate-500 dark:text-slate-400 cursor-pointer"
        >
          <PanelRightOpen className="w-4 h-4" />
        </button>
        <button
          onClick={onToggleLayout}
          title="Dock Agent to Bottom"
          className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-900 text-slate-500 dark:text-slate-400 cursor-pointer"
        >
          <Rows2 className="w-3.5 h-3.5" />
        </button>
      </aside>
    );
  }

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setDragging(true);
    const onMove = (ev: MouseEvent) => {
      if (isBottom) {
        const ratio = (window.innerHeight - ev.clientY) / Math.max(window.innerHeight, 1);
        const clamped = Math.min(Math.max(ratio, 0.15), 0.82);
        setBottomRatio(clamped);
        localStorage.setItem('pr_pilot_agent_bottom_ratio', clamped.toFixed(4));
      } else {
        const maxW = Math.max(window.innerWidth - 360, 480);
        const nextW = Math.min(Math.max(window.innerWidth - ev.clientX, 300), maxW);
        setWidth(nextW);
        localStorage.setItem('pr_pilot_agent_width', String(nextW));
      }
    };
    const onUp = () => {
      setDragging(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <>
      {dragging && (
        <div
          className={`fixed inset-0 z-50 select-none ${
            isBottom ? 'cursor-row-resize' : 'cursor-col-resize'
          }`}
        />
      )}

      <aside
        style={isBottom ? { height: `${(bottomRatio * 100).toFixed(2)}%` } : { width: `${width}px` }}
        className={`relative shrink-0 bg-white dark:bg-[#090d16] flex flex-col min-h-0 ${
          isBottom
            ? 'w-full border-t border-slate-200 dark:border-slate-800'
            : 'border-l border-slate-200 dark:border-slate-800'
        }`}
      >
        <div
          onMouseDown={startResize}
          onDoubleClick={() => {
            if (isBottom) {
              setBottomRatio(0.4);
              localStorage.setItem('pr_pilot_agent_bottom_ratio', '0.4');
            } else {
              setWidth(520);
              localStorage.setItem('pr_pilot_agent_width', '520');
            }
          }}
          title="Drag to resize (double-click to reset 6:4)"
          className={`absolute z-20 transition-colors ${
            isBottom
              ? '-top-1 left-0 right-0 h-2 cursor-row-resize'
              : '-left-1 top-0 bottom-0 w-2 cursor-col-resize'
          } ${dragging ? 'bg-indigo-500' : 'hover:bg-indigo-500/60'}`}
        />

        {/* Row 1: Multi-Session Tab Bar */}
        <div className="h-10 px-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex items-center justify-between gap-2 shrink-0 text-xs">
          <div className="flex items-center gap-1 min-w-0 overflow-x-auto py-1">
            {sessions.length === 0 ? (
              <div className="flex items-center gap-1.5 px-1.5 text-slate-700 dark:text-slate-300 font-semibold">
                <SquareTerminal className="w-4 h-4 text-indigo-500 dark:text-indigo-400 shrink-0" />
                <span className="truncate">{prNumber ? `PR #${prNumber} Agent` : 'Agent'}</span>
              </div>
            ) : (
              sessions.map((tab) => {
                const active = tab.id === activeSessionId;
                return (
                  <div
                    key={tab.id}
                    onClick={() => setActiveSessionId(tab.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md cursor-pointer shrink-0 border transition-colors ${
                      active
                        ? 'bg-indigo-600/15 dark:bg-indigo-600/25 border-indigo-500/50 text-indigo-700 dark:text-indigo-100 font-medium'
                        : 'bg-white dark:bg-slate-900/70 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    <span className="text-[11px] truncate max-w-[110px]">{tab.title}</span>
                    <button
                      onClick={(e) => closeSession(tab.id, e)}
                      title="Close session"
                      className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700/70 text-slate-400 hover:text-rose-500 dark:hover:text-rose-300 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })
            )}

            {prNumber !== null && sessions.length > 0 && (
              <button
                onClick={() => setShowNewMenu((v) => !v)}
                title="New session"
                className="p-1 rounded-md bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={openCustomizeModal}
              title="Customize Quick Prompts"
              className="inline-flex items-center gap-1 px-2 py-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-900 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Prompts</span>
            </button>
            <button
              onClick={onToggleLayout}
              title={isBottom ? 'Move Agent to Right' : 'Move Agent to Bottom'}
              className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-900 text-slate-500 dark:text-slate-400 cursor-pointer"
            >
              {isBottom ? <Columns2 className="w-3.5 h-3.5" /> : <Rows2 className="w-3.5 h-3.5" />}
            </button>
            <button
              onClick={() => setCollapsed(true)}
              title="Collapse panel"
              className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-900 text-slate-500 dark:text-slate-400 cursor-pointer"
            >
              {isBottom ? (
                <PanelBottomClose className="w-3.5 h-3.5" />
              ) : (
                <PanelRightClose className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Optional + New Session Picker */}
        {showNewMenu && (
          <div className="px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900/90 flex items-center gap-2 text-xs shrink-0">
            <span className="text-[11px] text-slate-500 dark:text-slate-400">New session:</span>
            <button
              onClick={() => createSession('codex')}
              className="px-2.5 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium cursor-pointer"
            >
              + Codex
            </button>
            <button
              onClick={() => createSession('cursor')}
              className="px-2.5 py-0.5 rounded bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-[11px] font-medium cursor-pointer"
            >
              + Cursor
            </button>
            <button
              onClick={() => createSession('')}
              className="px-2.5 py-0.5 rounded bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-[11px] font-mono cursor-pointer"
            >
              + Shell
            </button>
          </div>
        )}

        {/* Row 2: Quick Agent Prompts Bar (shown whenever a session is running) */}
        {activeTab && prompts.length > 0 && (
          <div className="px-2.5 py-1.5 border-b border-slate-200 dark:border-slate-800/80 bg-slate-50/70 dark:bg-slate-900/40 flex items-center gap-1.5 overflow-x-auto shrink-0">
            <Sparkles className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400 shrink-0" />
            {prompts.map((tpl) => (
              <button
                key={tpl.id}
                onClick={(e) => firePromptTemplate(tpl, e.altKey || e.metaKey)}
                title={`${tpl.prompt}\n\n(Click to send · Option/Cmd+Click to edit in input box)`}
                className="px-2 py-0.5 rounded-md text-[11px] font-medium shrink-0 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-500/30 transition-colors cursor-pointer"
              >
                {tpl.label}
              </button>
            ))}
          </div>
        )}

        {/* Body */}
        {prNumber === null ? (
          <div className="flex-1 flex items-center justify-center text-xs text-slate-400 dark:text-slate-500">
            Select a PR first
          </div>
        ) : !activeTab ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center text-xs">
            <p className="text-slate-500 dark:text-slate-400 leading-relaxed max-w-md">
              Launch concurrent Agent / Shell sessions inside an isolated `git worktree` of{' '}
              <strong className="text-slate-800 dark:text-slate-200">PR #{prNumber}</strong>.
            </p>
            <div className="flex items-center gap-2.5 flex-wrap justify-center">
              <button
                onClick={() => createSession('codex')}
                className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer"
              >
                Start Codex
              </button>
              <button
                onClick={() => createSession('cursor')}
                className="px-4 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 font-medium cursor-pointer"
              >
                Start Cursor
              </button>
              <button
                onClick={() => createSession('')}
                className="px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 font-mono cursor-pointer"
              >
                Shell
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Terminal Viewport */}
            <div className="flex-1 w-full min-h-0 p-2 flex overflow-hidden">
              <div ref={containerRef} className="flex-1 w-full h-full min-w-0 min-h-0 overflow-hidden" />
            </div>

            {/* Native Multiline Input Composer (full cursor movement, Backspace across lines, IME & Undo) */}
            <div className="p-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/90 flex items-end gap-1.5 shrink-0">
              <textarea
                ref={composerRef}
                rows={2}
                value={composerText}
                onChange={(e) => {
                  setComposerText(e.target.value);
                  e.target.style.height = 'auto';
                  e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`;
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !e.altKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    submitComposer();
                  }
                }}
                placeholder={`Type message for ${activeTab.title}... (Enter to send, Shift+Enter for newline)`}
                className="flex-1 max-h-45 resize-none px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700/80 text-xs text-slate-900 dark:text-slate-100 leading-relaxed focus:outline-none focus:border-indigo-500"
              />
              <button
                type="button"
                onClick={sendInterrupt}
                title="Interrupt / Esc"
                className="p-2 rounded-lg bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer shrink-0"
              >
                <Square className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={submitComposer}
                disabled={!composerText.trim()}
                title="Send message (Enter)"
                className="p-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40 cursor-pointer shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </div>
          </>
        )}
      </aside>

      {/* Customize Quick Prompts Modal */}
      {customizeOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl text-xs">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Customize Quick Agent Prompts
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Supported variables: <code className="font-mono text-indigo-600 dark:text-indigo-300">{'{{pr_number}}'}</code>,{' '}
                  <code className="font-mono text-indigo-600 dark:text-indigo-300">{'{{repo}}'}</code>,{' '}
                  <code className="font-mono text-indigo-600 dark:text-indigo-300">{'{{base_branch}}'}</code>,{' '}
                  <code className="font-mono text-indigo-600 dark:text-indigo-300">{'{{context_file}}'}</code>
                </p>
              </div>
              <button
                onClick={() => setCustomizeOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {draftPrompts.map((item, idx) => (
                <div
                  key={item.id}
                  className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <input
                      type="text"
                      value={item.label}
                      onChange={(e) =>
                        setDraftPrompts((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, label: e.target.value } : p)),
                        )
                      }
                      placeholder="Button label (e.g. Summary)"
                      className="w-56 px-2.5 py-1 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-medium text-slate-900 dark:text-slate-100"
                    />
                    <button
                      onClick={() => setDraftPrompts((prev) => prev.filter((_, i) => i !== idx))}
                      title="Remove prompt"
                      className="p-1 rounded hover:bg-rose-500/10 text-slate-400 hover:text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <textarea
                    rows={3}
                    value={item.prompt}
                    onChange={(e) =>
                      setDraftPrompts((prev) =>
                        prev.map((p, i) => (i === idx ? { ...p, prompt: e.target.value } : p)),
                      )
                    }
                    placeholder="Enter prompt instructions sent to Codex / Cursor..."
                    className="w-full p-2 rounded bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-mono text-[11px] text-slate-800 dark:text-slate-200 leading-relaxed"
                  />
                </div>
              ))}

              <button
                onClick={() =>
                  setDraftPrompts((prev) => [
                    ...prev,
                    { id: `custom_${Date.now()}`, label: 'Custom Prompt', prompt: '' },
                  ])
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-indigo-500 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add Prompt Button
              </button>
            </div>

            <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <button
                onClick={resetDefaultPrompts}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Reset Defaults
              </button>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setCustomizeOpen(false)}
                  className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={saveCustomPrompts}
                  className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer"
                >
                  Save Prompts
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
