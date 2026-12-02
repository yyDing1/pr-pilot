const { app, BrowserWindow, ipcMain, nativeTheme, session, shell } = require('electron');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const BACKEND_URL = process.env.PR_PILOT_URL || 'http://127.0.0.1:8765';
let backendProc = null;
let mainWindow = null;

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

ipcMain.handle('set-theme', (_event, mode) => {
  const valid = mode === 'light' ? 'light' : 'dark';
  nativeTheme.themeSource = valid;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(valid === 'light' ? '#f8fafc' : '#020617');
  }
  return valid;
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
  backendProc = spawn(runScript, [], {
    env: { ...process.env, PR_PILOT_HOST: '127.0.0.1', PR_PILOT_PORT: '8765' },
    stdio: 'ignore',
  });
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

app.on('before-quit', () => {
  if (backendProc) backendProc.kill();
});
