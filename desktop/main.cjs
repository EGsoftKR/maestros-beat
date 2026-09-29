// Maestro's Beats: Conquer Classic — desktop shell (Windows / macOS). Runs the game entirely on this machine.
const { app, BrowserWindow, shell, Menu, ipcMain } = require('electron');
const path = require('path');
const { startServer } = require('./server.cjs');

const TITLE = "Maestro's Beats: Conquer Classic";

app.setName("Maestro's Beats");
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// low-latency audio matters for a rhythm game
app.commandLine.appendSwitch('enable-features', 'AudioServiceOutOfProcess');

const isWindows = process.platform === 'win32';
let win = null;

// one copy at a time: a second launch just brings the running window forward
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

async function boot() {
  const resources = app.isPackaged ? process.resourcesPath : __dirname;
  const publicDir = app.isPackaged ? path.join(resources, 'public') : path.join(__dirname, '..', 'public');

  const { port } = await startServer({ publicDir, dataDir: app.getPath('userData') });

  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 960, minHeight: 600,
    backgroundColor: '#0a0710', title: TITLE, autoHideMenuBar: true, show: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  // the page's <title> must not replace the game name in the task bar
  win.on('page-title-updated', (e) => e.preventDefault());

  const devTools = app.isPackaged ? [] : [{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }];
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isWindows ? [] : [{ role: 'appMenu' }]),
    { label: '보기', submenu: [
      { label: '전체 화면', accelerator: isWindows ? 'F11' : 'Ctrl+Cmd+F', click: () => win.setFullScreen(!win.isFullScreen()) },
      ...devTools,
    ] },
  ]));

  win.once('ready-to-show', () => win.show());
  win.loadURL(`http://127.0.0.1:${port}/`);

  // F11 / Alt+Enter toggle full screen on every platform
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11' || (input.key === 'Enter' && input.alt)) { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

ipcMain.on('app:quit', () => app.quit());
ipcMain.on('app:fullscreen', () => { if (win) win.setFullScreen(!win.isFullScreen()); });

app.whenReady().then(boot);
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) boot(); });
