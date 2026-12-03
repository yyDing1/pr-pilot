const { app, BrowserWindow, ipcMain, nativeTheme, session, shell } = require('electron');
const http = require('http');
const https = require('https');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BACKEND_URL = process.env.PR_PILOT_URL || 'http://127.0.0.1:8765';
let mainWindow = null;

const EXTRA_PATH = [
  path.join(os.homedir(), '.local', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  process.env.PATH || '/usr/bin:/bin',
].join(':');

const CLEAN_GITHUB_CSS = `
  header[role="banner"],
  header.AppHeader,
  header.GlobalNav,
  header[aria-label="Global navigation menu"],
  .Header-old,
  #repository-container-header,
  footer.footer {
    display: none !important;
  }
  #repo-content-pjax-container,
  .repository-content {
    margin-top: 0 !important;
    padding-top: 12px !important;
  }
`;

function runCmd(bin, args, input = '') {
  return new Promise((resolve) => {
    const child = execFile(
      bin,
      args,
      { env: { ...process.env, PATH: EXTRA_PATH }, timeout: 10000 },
      (err, stdout, stderr) => {
        resolve({
          code: err ? err.code || 1 : 0,
          stdout: stdout || '',
          stderr: stderr || '',
        });
      },
    );
    if (input && child.stdin) {
      child.stdin.write(input);
      child.stdin.end();
    }
  });
}

async function queryGhStatus() {
  const res = await runCmd('gh', ['auth', 'status']);
  const combined = `${res.stdout}\n${res.stderr}`;
  const m = combined.match(/Logged in to github\.com account (\S+)/i);
  if (m) {
    return { loggedIn: true, user: m[1].replace(/[()]/g, '') };
  }
  return { loggedIn: false, user: '' };
}

function fetchGitHubUser(token) {
  return new Promise((resolve) => {
    const req = https.get(
      'https://api.github.com/user',
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': 'pr-pilot',
          Accept: 'application/vnd.github+json',
        },
        timeout: 8000,
      },
      (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            resolve(res.statusCode === 200 ? parsed.login || '' : '');
          } catch {
            resolve('');
          }
        });
      },
    );
    req.on('error', () => resolve(''));
  });
}

ipcMain.handle('set-theme', (_event, mode) => {
  const valid = mode === 'light' ? 'light' : 'dark';
  nativeTheme.themeSource = valid;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(valid === 'light' ? '#f8fafc' : '#020617');
  }
  return valid;
});

ipcMain.handle('get-gh-status', async () => queryGhStatus());

ipcMain.handle('ensure-gh-login', async (_event, forceWeb = false) => {
  if (!forceWeb) {
    const cur = await queryGhStatus();
    if (cur.loggedIn) return cur;

    // Try syncing token from GITHUB_TOKEN or git credential helper into ~/.config/gh/hosts.yml
    let token = process.env.GITHUB_TOKEN || '';
    if (!token) {
      const cred = await runCmd('git', ['credential', 'fill'], 'protocol=https\nhost=github.com\n\n');
      if (cred.code === 0) {
        const line = cred.stdout.split('\n').find((l) => l.startsWith('password='));
        if (line) token = line.slice('password='.length).trim();
      }
    }
    if (token) {
      const login = await fetchGitHubUser(token);
      if (login) {
        const ghDir = path.join(os.homedir(), '.config', 'gh');
        fs.mkdirSync(ghDir, { recursive: true, mode: 0o700 });
        const hostsPath = path.join(ghDir, 'hosts.yml');
        const yamlText =
          `github.com:\n` +
          `    user: ${login}\n` +
          `    oauth_token: ${token}\n` +
          `    git_protocol: https\n` +
          `    users:\n` +
          `        ${login}:\n` +
          `            oauth_token: ${token}\n`;
        fs.writeFileSync(hostsPath, yamlText, { mode: 0o600 });
        return queryGhStatus();
      }
    }
  }

  // Launch interactive `gh auth login --web` in macOS Terminal so user gets full OAuth token
  const script = 'tell application "Terminal"\nactivate\ndo script "gh auth login -h github.com -p https --web"\nend tell';
  await runCmd('osascript', ['-e', script]);
  return { loggedIn: false, user: '', launchedWeb: true };
});

function checkBackendReady() {
  return new Promise((resolve) => {
    const req = http.get(`${BACKEND_URL}/api/health`, (res) => {
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureBackend() {
  for (let i = 0; i < 6; i++) {
    if (await checkBackendReady()) return;
    await new Promise((r) => setTimeout(r, 350));
  }
  const runScript = path.resolve(__dirname, '..', 'run.sh');
  const child = spawn(runScript, [], {
    env: { ...process.env, PR_PILOT_HOST: '127.0.0.1', PR_PILOT_PORT: '8765' },
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 300));
    if (await checkBackendReady()) return;
  }
}

function createWindow() {
  const ghSession = session.fromPartition('persist:github');
  const cleanUA = ghSession
    .getUserAgent()
    .replace(/\s*Electron\/[^\s]+/, '')
    .replace(/\s*pr-pilot[^\s]*/i, '');
  ghSession.setUserAgent(cleanUA, 'en-US,en;q=0.9');

  const iconPath = path.resolve(__dirname, '..', 'assets', 'logo.png');
  if (process.platform === 'darwin' && app.dock) {
    app.dock.setIcon(iconPath);
  }

  mainWindow = new BrowserWindow({
    width: 1720,
    height: 980,
    title: 'PR Pilot',
    icon: iconPath,
    backgroundColor: '#020617',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(BACKEND_URL);
}

app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'webview') {
    const injectCleanCSS = () => {
      const url = contents.getURL() || '';
      if (
        url.includes('github.com') &&
        !url.includes('/login') &&
        !url.includes('/session') &&
        !url.includes('/logout')
      ) {
        contents.insertCSS(CLEAN_GITHUB_CSS).catch(() => {});
      }
    };
    contents.on('dom-ready', injectCleanCSS);
    contents.on('did-navigate-in-page', injectCleanCSS);

    contents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https://github.com/') || url.includes('github.com/login')) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 980,
            height: 760,
            webPreferences: { partition: 'persist:github' },
          },
        };
      }
      shell.openExternal(url);
      return { action: 'deny' };
    });
  }
});

app.whenReady().then(async () => {
  await ensureBackend();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
