// LINKBEAT desktop backend: the same HTTP API as server.py, served from inside the Electron app
// on 127.0.0.1 with a random port. Nothing leaves the machine except the yt-dlp download itself.
const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.webm': 'audio/webm', '.opus': 'audio/ogg', '.ogg': 'audio/ogg',
  '.wav': 'audio/wav', '.flac': 'audio/flac', '.mp4': 'audio/mp4',
};

function startServer({ publicDir, binDir, dataDir, isWindows }) {
  const mediaDir = path.join(dataDir, 'media');
  const scoresFile = path.join(dataDir, 'scores.json');
  fs.mkdirSync(mediaDir, { recursive: true });

  const ytdlp = path.join(binDir, isWindows ? 'yt-dlp.exe' : 'yt-dlp');
  const qjs = path.join(binDir, isWindows ? 'qjs.exe' : 'qjs');
  const hasYtdlp = fs.existsSync(ytdlp);
  if (!isWindows && hasYtdlp) { try { fs.chmodSync(ytdlp, 0o755); fs.chmodSync(qjs, 0o755); } catch { /* read-only install */ } }

  const jobs = new Map();
  const newJob = () => {
    const id = crypto.randomBytes(5).toString('hex');
    jobs.set(id, { status: 'running', progress: 0, stage: 'start' });
    return id;
  };
  const setJob = (id, kv) => { const j = jobs.get(id); if (j) Object.assign(j, kv); };

  // ---------------------------------------------------------------- extraction
  function extract(id, url) {
    const args = [
      '--no-playlist', '--newline', '--progress', '--no-simulate', '--no-mtime',
      '--no-js-runtimes', '--js-runtimes', `quickjs:${qjs}`,
      '--max-filesize', '150M', '--match-filter', '!is_live & duration<?1500',
      // no ffmpeg is bundled: take a container the browser decodes natively instead of transcoding
      '-f', 'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best',
      '-o', path.join(mediaDir, 'yt_%(id)s.%(ext)s'),
      '--print', 'after_move:LBDONE\t%(title)s\t%(filepath)s',
      '--', url,
    ];
    const p = spawn(ytdlp, args, { windowsHide: true });
    let done = null;
    const tail = [];
    const onLine = (line) => {
      tail.push(line);
      if (tail.length > 12) tail.shift();
      const m = /\[download\]\s+([\d.]+)%/.exec(line);
      if (m) setJob(id, { stage: 'download', progress: Math.min(1, Number(m[1]) / 100) });
      else if (line.startsWith('LBDONE\t')) done = line.split('\t');
    };
    let buf = '';
    const feed = (chunk) => {
      buf += chunk.toString();
      const lines = buf.split(/\r?\n|\r/);
      buf = lines.pop();
      lines.forEach(l => onLine(l.trim()));
    };
    p.stdout.on('data', feed);
    p.stderr.on('data', feed);
    p.on('error', (e) => setJob(id, { status: 'error', error: `추출 엔진을 실행할 수 없습니다: ${e.message}` }));
    p.on('close', (code) => {
      if (done) {
        const file = done[2];
        setJob(id, { status: 'done', progress: 1, stage: 'done', file: '/media/' + encodeURIComponent(path.basename(file)), title: done[1], source: url });
      } else if (jobs.get(id)?.status === 'running') {
        let err = tail.filter(l => l.includes('ERROR')).pop() || tail[tail.length - 1] || `yt-dlp exited with ${code}`;
        if (tail.join(' ').includes('does not pass filter')) err = '라이브 스트림이거나 25분을 넘는 영상은 지원하지 않습니다.';
        setJob(id, { status: 'error', error: String(err).slice(0, 400) });
      }
    });
  }

  function updateEngine(id) {
    const p = spawn(ytdlp, ['-U'], { windowsHide: true });
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { out += d; });
    p.on('error', e => setJob(id, { status: 'error', error: e.message }));
    p.on('close', () => setJob(id, { status: 'done', progress: 1, title: /up.to.date/i.test(out) ? '추출 엔진이 이미 최신입니다' : '추출 엔진을 업데이트했습니다' }));
  }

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
        if (p === '/api/status') return send(res, 200, { desktop: true, ytdlp: hasYtdlp, ffmpeg: false, ready: hasYtdlp });
        if (p === '/api/extract') {
          if (!hasYtdlp) return send(res, 500, { error: '추출 엔진이 설치되어 있지 않습니다' });
          if (!/^https?:\/\//i.test(body.url || '')) return send(res, 400, { error: 'http(s) 링크를 입력하세요' });
          const id = newJob();
          extract(id, body.url);
          return send(res, 200, { job: id });
        }
        if (p === '/api/engine-update') { const id = newJob(); updateEngine(id); return send(res, 200, { job: id }); }
        if (p.startsWith('/api/jobs/')) {
          const job = jobs.get(p.split('/').pop());
          return job ? send(res, 200, job) : send(res, 404, { error: 'no such job' });
        }
        if (p === '/api/media-release') {
          const name = path.basename(decodeURIComponent(String(body.file || '').replace('/media/', '')));
          await fsp.rm(path.join(mediaDir, name), { force: true });
          return send(res, 200, { ok: true });
        }
        if (p === '/api/scores' && req.method === 'GET') {
          return send(res, 200, { rows: songBoard(readScores(), u.searchParams.get('song') || '', Number(u.searchParams.get('level')) || 0) });
        }
        if (p === '/api/scores') return send(res, 200, submitScore(body));
        if (p === '/api/ranking') return send(res, 200, { rows: overallRanking(readScores()) });
        return send(res, 404, { error: 'not found' });
      }

      const root = p.startsWith('/media/') ? mediaDir : publicDir;
      const rel = p.startsWith('/media/') ? p.slice('/media/'.length) : (p === '/' ? 'index.html' : p.slice(1));
      const file = path.join(root, rel);
      if (!file.startsWith(root)) { res.writeHead(400); return res.end(); }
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

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, server, mediaDir }));
  });
}

module.exports = { startServer };
