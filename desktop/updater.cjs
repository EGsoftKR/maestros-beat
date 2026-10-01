// Update on launch (Windows installer builds): before the game opens, compare this build with the
// latest release of the public demo repo (yunch0315/maestros-beats-demo, set in package.json
// "build.publish"). If a newer one exists it is downloaded — only the changed blocks when possible —
// installed silently and the game restarts on the new version. Offline, slow or failing checks never
// block play: the game just starts on the current version.
const { BrowserWindow } = require('electron');
const { autoUpdater } = require('electron-updater');
const { tr, lang } = require('./i18n.cjs');

const CHECK_TIMEOUT = 8000;  // ms to find out whether there is an update at all

const SPLASH = () => `<!doctype html><html lang="${lang()}"><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;background:#0a0710;color:#f7f1e6;font:14px "Pretendard Variable",system-ui,sans-serif;-webkit-user-select:none;user-select:none}
  body{display:grid;place-items:center;-webkit-app-region:drag}
  .c{width:300px;text-align:center}
  h1{font-size:17px;margin:0 0 4px;letter-spacing:.04em}
  h1 b{color:#ffcf6b}
  p{margin:10px 0 0;color:#aaa1b3;font-size:13px;min-height:18px}
  .bar{height:6px;border-radius:3px;background:rgba(255,255,255,.1);overflow:hidden;margin-top:14px}
  .bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,#ffe7ad,#ffcf6b 40%,#ff7fa3);transition:width .2s}
  .bar.wait i{width:30%;animation:w 1.1s ease-in-out infinite alternate}
  @keyframes w{to{margin-left:70%}}
</style><div class="c"><h1>MAESTRO'S <b>BEATS</b></h1><p id="t">${tr('checking')}</p><div class="bar wait" id="b"><i id="i"></i></div></div>`;

function splash() {
  const w = new BrowserWindow({
    width: 380, height: 170, frame: false, resizable: false, show: false, center: true,
    backgroundColor: '#0a0710', skipTaskbar: false, title: "Maestro's Beats",
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(SPLASH()));
  w.once('ready-to-show', () => w.show());
  const set = (text, pct) => {
    if (w.isDestroyed()) return;
    const js = `document.getElementById('t').textContent=${JSON.stringify(text)};` +
      (pct === undefined ? '' : `document.getElementById('b').className='bar';document.getElementById('i').style.width='${pct}%';`);
    w.webContents.executeJavaScript(js).catch(() => {});
  };
  return { set, close: () => { if (!w.isDestroyed()) w.close(); } };
}

// Resolves when the game should start (no update, or the update failed). When an update is
// installed the app quits and the installer relaunches it, so this never resolves in that case.
async function updateBeforeLaunch() {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.logger = null;
  const ui = splash();
  try {
    const result = await Promise.race([
      autoUpdater.checkForUpdates(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), CHECK_TIMEOUT)),
    ]);
    if (!result || !result.isUpdateAvailable) { ui.close(); return; }
    const next = result.updateInfo.version;
    ui.set(tr('downloading', { v: next }), 0);
    autoUpdater.on('download-progress', (p) => {
      const mb = (n) => (n / 1048576).toFixed(0);
      ui.set(tr('downloadingMb', { v: next, done: mb(p.transferred), total: mb(p.total) }), Math.round(p.percent));
    });
    await autoUpdater.downloadUpdate();
    ui.set(tr('installing', { v: next }), 100);
    // silent install into the same folder, then start the game again; saves live in the app data
    // folder, which the installer does not touch
    setTimeout(() => autoUpdater.quitAndInstall(true, true), 600);
    await new Promise(() => {}); // the app is quitting
  } catch (e) {
    console.warn('update check skipped:', e && e.message);
    ui.close();
  }
}

module.exports = { updateBeforeLaunch };
