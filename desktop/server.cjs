// Maestro's Beats desktop backend: the same HTTP API as server.py, served from inside the Electron app
// on 127.0.0.1 with a random port. Nothing leaves the machine.
const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
};

function startServer({ publicDir, dataDir }) {
  const scoresFile = path.join(dataDir, 'scores.json');
  // player save (story progress, settings, personal bests): kept as a file so it survives any change
  // of the page's origin, which is where browser storage lives
  const saveFile = path.join(dataDir, 'save.json');
  const SAVE_KEYS = ['settings', 'bests'];
  const readSave = () => { try { return JSON.parse(fs.readFileSync(saveFile, 'utf8')); } catch { return {}; } };
  const writeSave = (key, value) => {
    if (!SAVE_KEYS.includes(key)) throw new Error('잘못된 저장 항목');
    const all = readSave(); all[key] = value;
    fs.writeFileSync(saveFile + '.tmp', JSON.stringify(all)); fs.renameSync(saveFile + '.tmp', saveFile);
    return { ok: true };
  };
  fs.mkdirSync(dataDir, { recursive: true });

  // ---------------------------------------------------------------- scores
  const readScores = () => { try { return JSON.parse(fs.readFileSync(scoresFile, 'utf8')).entries || []; } catch { return []; } };
  const writeScores = (entries) => { fs.writeFileSync(scoresFile + '.tmp', JSON.stringify({ entries })); fs.renameSync(scoresFile + '.tmp', scoresFile); };

  function songBoard(all, song, level, limit = 50) {
    const best = new Map();
    for (const e of all) {
      if (e.song !== song || e.level !== level) continue;
      const cur = best.get(e.name);
      if (!cur || e.score > cur.score || (e.score === cur.score && e.acc > cur.acc)) best.set(e.name, e);
    }
    return [...best.values()].sort((a, b) => b.score - a.score || b.acc - a.acc || a.time - b.time).slice(0, limit);
  }

  function overallRanking(all, limit = 100) {
    const best = new Map(), plays = new Map();
    for (const e of all) {
      plays.set(e.name, (plays.get(e.name) || 0) + 1);
      const k = `${e.name}|${e.song}|${e.level}`;
      if (!best.has(k) || best.get(k).score < e.score) best.set(k, e);
    }
    const players = new Map();
    for (const [k, e] of best) {
      const name = k.split('|')[0];
      const p = players.get(name) || { name, total: 0, charts: 0, fc: 0, accSum: 0 };
      p.total += Math.round(e.score * (1 + 0.25 * (e.level - 1)));
      p.charts++; p.accSum += e.acc; p.fc += e.fc ? 1 : 0;
      players.set(name, p);
    }
    return [...players.values()]
      .map(p => ({ name: p.name, total: p.total, charts: p.charts, fc: p.fc, avgAcc: Math.round(p.accSum / p.charts * 100) / 100, plays: plays.get(p.name) }))
      .sort((a, b) => b.total - a.total || b.avgAcc - a.avgAcc).slice(0, limit);
  }

  function submitScore(p) {
    const name = String(p.name || '').trim().slice(0, 16);
    if (!name) throw new Error('이름을 입력하세요');
    const score = Number(p.score);
    if (!(score >= 0 && score <= 1000000)) throw new Error('잘못된 점수');
    const level = Number(p.level);
    if (![1, 2, 3].includes(level)) throw new Error('잘못된 레벨');
    const song = String(p.song || '').replace(/[^a-f0-9]/g, '').slice(0, 64);
    if (!song) throw new Error('잘못된 곡 ID');
    const counts = p.counts || {};
    const entry = {
      id: crypto.randomBytes(6).toString('hex'), song, songTitle: String(p.songTitle || '').slice(0, 120), level, name,
      score: Math.round(score), acc: Math.round(Number(p.acc || 0) * 100) / 100, maxCombo: Number(p.maxCombo) || 0,
      grade: String(p.grade || '').slice(0, 3), fc: !!p.fc,
      counts: { perfect: +counts.perfect || 0, great: +counts.great || 0, good: +counts.good || 0, miss: +counts.miss || 0 },
      time: Math.floor(Date.now() / 1000),
    };
    const all = readScores();
    all.push(entry);
    writeScores(all);
    const rows = songBoard(all, song, level);
    const rank = rows.findIndex(r => r.name === name) + 1 || null;
    return { ok: true, rank, total: rows.length, personalBest: rows.find(r => r.name === name)?.id === entry.id, rows };
  }

  // ---------------------------------------------------------------- http
  const send = (res, code, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = decodeURIComponent(u.pathname);
    try {
      if (p.startsWith('/api/')) {
        let body = {};
        if (req.method === 'POST') {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        }
        if (p === '/api/status') return send(res, 200, { desktop: true });
        if (p === '/api/save' && req.method === 'GET') return send(res, 200, readSave());
        if (p === '/api/save') return send(res, 200, writeSave(String(body.key), body.value));
        if (p === '/api/scores' && req.method === 'GET') {
          return send(res, 200, { rows: songBoard(readScores(), u.searchParams.get('song') || '', Number(u.searchParams.get('level')) || 0) });
        }
        if (p === '/api/scores') return send(res, 200, submitScore(body));
        if (p === '/api/ranking') return send(res, 200, { rows: overallRanking(readScores()) });
        return send(res, 404, { error: 'not found' });
      }

      const file = path.join(publicDir, p === '/' ? 'index.html' : p.slice(1));
      if (!file.startsWith(publicDir)) { res.writeHead(400); return res.end(); }
      const stat = await fsp.stat(file).catch(() => null);
      if (!stat || !stat.isFile()) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      send(res, 500, { error: e.message });
    }
  });

  // a fixed port keeps the page's origin (and so its browser storage) the same on every launch;
  // if it is taken, fall back to a random one — the save file above still carries the progress
  const FIXED_PORT = 47815;
  return new Promise((resolve) => {
    const ready = () => resolve({ port: server.address().port, server });
    server.once('error', () => server.listen(0, '127.0.0.1', ready));
    server.listen(FIXED_PORT, '127.0.0.1', ready);
  });
}

module.exports = { startServer };
