// Text shown by the desktop shell itself (menu, recovery dialogs, update splash), in the same
// language as the game: the player's saved choice (save.json), else the OS language, else English.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const STRINGS = {
  ko: {
    view: '보기', fullscreen: '전체 화면',
    crashTitle: '게임 화면이 계속 종료되고 있습니다.', crashDetail: '그래픽 드라이버나 메모리 문제일 수 있습니다. 진행 상황은 저장되어 있습니다.',
    retry: '다시 시도', quit: '종료',
    hangTitle: '게임이 응답하지 않습니다.', hangDetail: '다시 불러와도 스토리 진행과 설정은 그대로 남아 있습니다.',
    reload: '다시 불러오기', wait: '기다리기',
    checking: '업데이트 확인 중…', downloading: '새 버전 {v} 내려받는 중…', downloadingMb: '새 버전 {v} 내려받는 중… {done} / {total} MB', installing: '{v} 설치 후 다시 시작합니다…',
  },
  en: {
    view: 'View', fullscreen: 'Full Screen',
    crashTitle: 'The game screen keeps closing.', crashDetail: 'This may be a graphics driver or memory problem. Your progress is saved.',
    retry: 'Try Again', quit: 'Quit',
    hangTitle: 'The game is not responding.', hangDetail: 'Your story progress and settings stay as they are if you reload.',
    reload: 'Reload', wait: 'Wait',
    checking: 'Checking for updates…', downloading: 'Downloading version {v}…', downloadingMb: 'Downloading version {v}… {done} / {total} MB', installing: 'Installing {v} and restarting…',
  },
  ja: {
    view: '表示', fullscreen: 'フルスクリーン',
    crashTitle: 'ゲーム画面が繰り返し終了しています。', crashDetail: 'グラフィックドライバーまたはメモリの問題の可能性があります。進行状況は保存されています。',
    retry: '再試行', quit: '終了',
    hangTitle: 'ゲームが応答していません。', hangDetail: '再読み込みしても、ストーリーの進行状況と設定はそのまま残ります。',
    reload: '再読み込み', wait: '待つ',
    checking: 'アップデートを確認中…', downloading: '新しいバージョン {v} をダウンロード中…', downloadingMb: '新しいバージョン {v} をダウンロード中… {done} / {total} MB', installing: '{v} をインストールして再起動します…',
  },
  'zh-CN': {
    view: '视图', fullscreen: '全屏',
    crashTitle: '游戏画面反复关闭。', crashDetail: '可能是显卡驱动或内存问题。游戏进度已保存。',
    retry: '重试', quit: '退出',
    hangTitle: '游戏没有响应。', hangDetail: '重新加载后，剧情进度和设置都会保留。',
    reload: '重新加载', wait: '等待',
    checking: '正在检查更新…', downloading: '正在下载新版本 {v}…', downloadingMb: '正在下载新版本 {v}… {done} / {total} MB', installing: '正在安装 {v} 并重新启动…',
  },
};

function pick(code) {
  const l = String(code || '').toLowerCase();
  if (l.startsWith('ko')) return 'ko';
  if (l.startsWith('ja')) return 'ja';
  if (l.startsWith('zh')) return 'zh-CN';
  if (l.startsWith('en')) return 'en';
  return null;
}

let cached = null;
function lang() {
  if (cached) return cached;
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'save.json'), 'utf8')).settings?.lang; } catch { /* first run */ }
  cached = (saved && STRINGS[saved] && saved) || pick(app.getLocale()) || 'en';
  return cached;
}

function tr(key, params) {
  let s = STRINGS[lang()][key] ?? STRINGS.en[key] ?? key;
  if (params) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
  return s;
}

module.exports = { tr, lang };
