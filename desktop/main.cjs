// Maestro's Beats: Conquer Classic — desktop shell (Windows / macOS). Runs the game entirely on this machine.
const { app, BrowserWindow, shell, Menu, ipcMain, dialog } = require('electron');
const path = require('path');
const { startServer } = require('./server.cjs');
const { updateBeforeLaunch } = require('./updater.cjs');
const { tr } = require('./i18n.cjs');

const TITLE = "Maestro's Beats: Conquer Classic";

app.setName("Maestro's Beats");
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// low-latency audio matters for a rhythm game
app.commandLine.appendSwitch('enable-features', 'AudioServiceOutOfProcess');

const isWindows = process.platform === 'win32';
let win = null;
let gameUrl = null;
let hung = false;      // the page stopped responding (Electron 'unresponsive')
let crashes = [];      // times of recent renderer crashes, to stop an endless reload loop
let killing = false;   // we are killing a frozen page ourselves: not a crash

// one copy at a time: a second launch brings the running window forward. If that window is gone
// or frozen, the second launch is the player asking for the game back, so it is restored.
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', async () => {
  if (!gameUrl) return;                         // still starting up
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  // Electron only flags a hang once input goes unanswered, so ask the page directly
  if (hung || win.webContents.isCrashed() || !(await pageAnswers(2000))) recoverPage('second-launch');
});

function pageAnswers(ms) {
  return Promise.race([
    win.webContents.executeJavaScript('1', true).then(() => true, () => false),
    new Promise(r => setTimeout(() => r(false), ms)),
  ]);
}

// Reload the game page in the same window. A frozen page is killed first (reload would queue
// behind the stuck script). Progress is safe: every save already went to save.json.
function recoverPage(why) {
  if (!win || win.isDestroyed()) return createWindow();
  console.warn(`recovering game page (${why})`);
  hung = false;
  // a live (frozen) page is killed first and reloaded once it is gone (render-process-gone below);
  // loading right away would be cancelled by the teardown of the dying page
  if (!win.webContents.isCrashed()) {
    try { killing = true; win.webContents.forcefullyCrashRenderer(); return; } catch { killing = false; }
  }
  win.webContents.loadURL(gameUrl);
}

async function boot() {
  // installed Windows builds update themselves before the game opens (see updater.cjs)
  if (app.isPackaged && isWindows && !process.argv.includes('--no-update')) await updateBeforeLaunch();
  const resources = app.isPackaged ? process.resourcesPath : __dirname;
  const publicDir = app.isPackaged ? path.join(resources, 'public') : path.join(__dirname, '..', 'public');

  const { port } = await startServer({ publicDir, dataDir: app.getPath('userData') });
  gameUrl = `http://127.0.0.1:${port}/`;
  createWindow();
}

function createWindow() {
  hung = false;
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
    { label: tr('view'), submenu: [
      { label: tr('fullscreen'), accelerator: isWindows ? 'F11' : 'Ctrl+Cmd+F', click: () => win.setFullScreen(!win.isFullScreen()) },
      ...devTools,
    ] },
  ]));

  win.once('ready-to-show', () => win.show());
  win.loadURL(gameUrl);

  // ---- self-healing
  // the page process died (GPU driver reset, out of memory…): reload it, unless it keeps dying
  win.webContents.on('render-process-gone', (_e, details) => {
    if (killing) { killing = false; win.webContents.loadURL(gameUrl); return; }
    if (details.reason === 'clean-exit') return;
    const now = Date.now();
    crashes = [...crashes.filter(t => now - t < 60000), now];
    if (crashes.length <= 3) { recoverPage(`renderer ${details.reason}`); return; }
    const choice = dialog.showMessageBoxSync(win, {
      type: 'error', title: TITLE, buttons: [tr('retry'), tr('quit')], defaultId: 0, cancelId: 1,
      message: tr('crashTitle'),
      detail: tr('crashDetail'),
    });
    if (choice === 0) { crashes = []; recoverPage('user retry'); } else app.quit();
  });
  // the page froze (Electron notices ~15 s after input goes unanswered): wait a little more in case
  // a long song analysis is just finishing, then offer a reload
  let hangTimer = null;
  win.on('unresponsive', () => {
    hung = true;
    clearTimeout(hangTimer);
    hangTimer = setTimeout(() => {
      if (!hung || win.isDestroyed()) return;
      const choice = dialog.showMessageBoxSync(win, {
        type: 'warning', title: TITLE, buttons: [tr('reload'), tr('wait')], defaultId: 0, cancelId: 1,
        message: tr('hangTitle'),
        detail: tr('hangDetail'),
      });
      if (choice === 0 && hung) recoverPage('unresponsive');
    }, 3000);
  });
  win.on('responsive', () => { hung = false; clearTimeout(hangTimer); });
  win.on('closed', () => { win = null; });

  // F11 / Alt+Enter toggle full screen on every platform
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11' || (input.key === 'Enter' && input.alt)) { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

ipcMain.on('app:quit', () => app.quit());
ipcMain.on('app:fullscreen', () => { if (win && !win.isDestroyed()) win.setFullScreen(!win.isFullScreen()); });

app.whenReady().then(boot);
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0 && gameUrl) createWindow(); });
