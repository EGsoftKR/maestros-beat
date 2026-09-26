// LINKBEAT update check: on launch, compare this build with the latest GitHub release and,
// if a newer one exists, offer to download it into the user's Downloads folder.
const { app, dialog, net, shell } = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

// Maestro's Beat releases (the old LINKBEAT repo is a separate, earlier app and must not be offered as an update)
const REPO = 'yunch0315/maestros-beat';
const ASSET = process.platform === 'win32' ? 'MaestrosBeat-win-x64-setup.exe' : 'MaestrosBeat-mac-arm64.dmg';

const parseVersion = (v) => String(v).trim().replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
function isNewer(latest, current) {
  const a = parseVersion(latest), b = parseVersion(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

async function fetchLatest() {
  const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': `LINKBEAT/${app.getVersion()}` },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}`);
  const rel = await res.json();
  return { tag: rel.tag_name, page: rel.html_url, notes: String(rel.body || '').trim(), asset: (rel.assets || []).find(a => a.name === ASSET) };
}

async function download(win, asset, dest) {
  const part = dest + '.part';
  const res = await net.fetch(asset.browser_download_url);
  if (!res.ok || !res.body) throw new Error(`다운로드 실패 (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length')) || asset.size || 0;
  let got = 0, shown = -1;
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      got += chunk.length;
      const pct = total ? Math.floor(got / total * 100) : 0;
      if (pct !== shown && !win.isDestroyed()) {
        shown = pct;
        win.setProgressBar(total ? got / total : 2);
        win.setTitle(`LINKBEAT — 업데이트 다운로드 중 ${pct}%`);
      }
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(part));
    if (total && got !== total) throw new Error('다운로드가 중간에 끊겼습니다');
    await fsp.rename(part, dest);
  } catch (e) {
    await fsp.rm(part, { force: true });
    throw e;
  } finally {
    if (!win.isDestroyed()) { win.setProgressBar(-1); win.setTitle('LINKBEAT'); }
  }
}

async function checkForUpdate(win, currentVersion = app.getVersion()) {
  let latest;
  try { latest = await fetchLatest(); } catch { return; } // offline or rate-limited: just play
  if (!latest.tag || !latest.asset || !isNewer(latest.tag, currentVersion) || win.isDestroyed()) return;

  const ask = await dialog.showMessageBox(win, {
    type: 'info', title: 'LINKBEAT 업데이트', buttons: ['다운로드', '나중에'], defaultId: 0, cancelId: 1,
    message: `새 버전 ${latest.tag}이(가) 있습니다. (현재 v${currentVersion})`,
    detail: (latest.notes ? latest.notes.slice(0, 600) + '\n\n' : '') + '지금 다운로드할까요? 게임은 계속 즐길 수 있습니다.',
  });
  if (ask.response !== 0) return;

  const ext = path.extname(ASSET);
  const dest = path.join(app.getPath('downloads'), `${path.basename(ASSET, ext)}-${latest.tag}${ext}`);
  try {
    const have = await fsp.stat(dest).catch(() => null);
    if (!have || have.size !== latest.asset.size) await download(win, latest.asset, dest);
  } catch (e) {
    if (win.isDestroyed()) return;
    const fail = await dialog.showMessageBox(win, {
      type: 'error', title: 'LINKBEAT 업데이트', buttons: ['릴리스 페이지 열기', '닫기'], defaultId: 0, cancelId: 1,
      message: '업데이트를 다운로드하지 못했습니다.', detail: e.message,
    });
    if (fail.response === 0) shell.openExternal(latest.page);
    return;
  }
  if (win.isDestroyed()) return shell.showItemInFolder(dest);

  const isWin = process.platform === 'win32';
  const done = await dialog.showMessageBox(win, {
    type: 'info', title: 'LINKBEAT 업데이트', buttons: [isWin ? '폴더 열기' : '설치 파일 열기', '닫기'], defaultId: 0, cancelId: 1,
    message: `${latest.tag} 다운로드 완료`,
    detail: `${dest}\n\n` + (isWin
      ? 'LINKBEAT를 종료한 뒤 압축을 풀고 새 LINKBEAT.exe를 실행하세요. 기록과 설정은 그대로 유지됩니다.'
      : 'LINKBEAT를 종료한 뒤 DMG를 열어 응용 프로그램 폴더의 앱을 교체하세요. 기록과 설정은 그대로 유지됩니다.'),
  });
  if (done.response === 0) { if (isWin) shell.showItemInFolder(dest); else shell.openPath(dest); }
}

module.exports = { checkForUpdate, isNewer };
