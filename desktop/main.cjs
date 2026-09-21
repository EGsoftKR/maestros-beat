// LINKBEAT desktop shell (Windows / macOS). Runs the game entirely on this machine.
const { app, BrowserWindow, shell, Menu } = require('electron');
const path = require('path');
const { startServer } = require('./server.cjs');
const { checkForUpdate } = require('./updater.cjs');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// low-latency audio matters for a rhythm game
app.commandLine.appendSwitch('enable-features', 'AudioServiceOutOfProcess');

const isWindows = process.platform === 'win32';
let win = null;
let updateChecked = false; // once per launch, not per window (macOS re-activate)

async function boot() {
  const resources = app.isPackaged ? process.resourcesPath : __dirname;
  const publicDir = app.isPackaged ? path.join(resources, 'public') : path.join(__dirname, '..', 'public');

  const { port } = await startServer({ publicDir, dataDir: app.getPath('userData') });

  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 420, minHeight: 520,
    backgroundColor: '#07060d', title: 'LINKBEAT', autoHideMenuBar: true, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isWindows ? [] : [{ role: 'appMenu' }]),
    { label: '보기', submenu: [
      { label: '전체 화면', accelerator: isWindows ? 'F11' : 'Ctrl+Cmd+F', click: () => win.setFullScreen(!win.isFullScreen()) },
      { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' },
    ] },
  ]));

  win.once('ready-to-show', () => { win.show(); if (!updateChecked) { updateChecked = true; checkForUpdate(win); } });
  win.loadURL(`http://127.0.0.1:${port}/`);

  // F11 full screen, Esc leaves full screen (the game uses Esc for pause, so only when full screen)
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

app.whenReady().then(boot);
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) boot(); });
