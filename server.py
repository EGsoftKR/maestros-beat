#!/usr/bin/env python3
"""LINKBEAT local server.

- Serves the web game from ./public
- /api/extract : link → audio file (yt-dlp if installed, otherwise direct audio links only)
- /api/scores  : per-song / per-level leaderboard, /api/ranking : overall player ranking

Personal/local use only. Binds to 127.0.0.1 by default.
    python3 server.py [--port 8765] [--host 127.0.0.1]
"""
import argparse
import hashlib
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(ROOT, "public")
CACHE = os.path.join(ROOT, "cache")
DATA = os.path.join(ROOT, "data")
SCORES_FILE = os.path.join(DATA, "scores.json")
MAX_DIRECT_BYTES = 80 * 1024 * 1024
AUDIO_EXT = {".mp3", ".m4a", ".ogg", ".opus", ".wav", ".flac", ".aac", ".webm", ".mp4"}

os.makedirs(CACHE, exist_ok=True)
os.makedirs(DATA, exist_ok=True)
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("audio/mp4", ".m4a")
mimetypes.add_type("audio/ogg", ".opus")
mimetypes.add_type("application/manifest+json", ".webmanifest")


def find_ytdlp():
    exe = shutil.which("yt-dlp")
    if exe:
        return [exe]
    try:
        import yt_dlp  # noqa: F401
        return [sys.executable, "-m", "yt_dlp"]
    except ImportError:
        return None


def tool_status():
    return {"ytdlp": find_ytdlp() is not None, "ffmpeg": shutil.which("ffmpeg") is not None}


# ------------------------------------------------------------------ extraction jobs

JOBS = {}
JOBS_LOCK = threading.Lock()


def set_job(job_id, **kw):
    with JOBS_LOCK:
        JOBS[job_id].update(kw)


def safe_name(s):
    return re.sub(r"[^A-Za-z0-9_.-]", "_", s)[:80]


def run_direct(job_id, url):
    """Download a direct audio link without yt-dlp."""
    key = hashlib.sha1(url.encode()).hexdigest()[:16]
    path_ext = os.path.splitext(urllib.parse.urlparse(url).path)[1].lower()
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 LINKBEAT"})
    with urllib.request.urlopen(req, timeout=30) as r:
        ctype = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if not (ctype.startswith("audio/") or ctype == "video/mp4" or path_ext in AUDIO_EXT):
            raise RuntimeError("오디오 파일 링크가 아닙니다. (yt-dlp를 설치하면 동영상 페이지 링크도 지원됩니다)")
        ext = path_ext if path_ext in AUDIO_EXT else (mimetypes.guess_extension(ctype) or ".mp3")
        total = int(r.headers.get("Content-Length") or 0)
        out = os.path.join(CACHE, f"direct_{key}{ext}")
        done = 0
        with open(out + ".part", "wb") as f:
            while True:
                chunk = r.read(65536)
                if not chunk:
                    break
                done += len(chunk)
                if done > MAX_DIRECT_BYTES:
                    raise RuntimeError("파일이 너무 큽니다 (80MB 초과)")
                f.write(chunk)
                if total:
                    set_job(job_id, progress=done / total, stage="download")
        os.replace(out + ".part", out)
    title = urllib.parse.unquote(os.path.basename(urllib.parse.urlparse(url).path)) or "audio"
    title = os.path.splitext(title)[0]
    return os.path.basename(out), title


def run_ytdlp(job_id, url, cmd):
    has_ffmpeg = shutil.which("ffmpeg") is not None
    args = cmd + [
        "--no-playlist", "--newline", "--progress", "--no-simulate", "--no-mtime",
        "--max-filesize", "150M", "--match-filter", "!is_live & duration<?1500",
        "-o", os.path.join(CACHE, "yt_%(id)s.%(ext)s"),
        "--print", "after_move:LBDONE\t%(title)s\t%(filepath)s",
    ]
    if has_ffmpeg:
        args += ["-f", "bestaudio/best", "-x", "--audio-format", "mp3", "--audio-quality", "0"]
    else:
        # without ffmpeg we can't transcode; browsers decode m4a/webm(opus) directly
        args += ["-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best"]
    args += ["--", url]
    proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    set_job(job_id, pid=proc.pid)
    result, tail = None, []
    pct = re.compile(r"\[download\]\s+([\d.]+)%")
    for line in proc.stdout:
        line = line.rstrip("\n")
        tail = (tail + [line])[-12:]
        m = pct.search(line)
        if m:
            set_job(job_id, progress=float(m.group(1)) / 100, stage="download")
        elif line.startswith("[ExtractAudio]"):
            set_job(job_id, stage="convert", progress=1)
        elif line.startswith("LBDONE\t"):
            _, title, fp = line.split("\t", 2)
            result = (os.path.basename(fp), title)
    code = proc.wait(timeout=1800)
    if code != 0 or not result:
        err = next((l for l in reversed(tail) if "ERROR" in l), tail[-1] if tail else "unknown error")
        if "does not pass filter" in " ".join(tail):
            err = "라이브 스트림이거나 25분을 넘는 영상은 지원하지 않습니다."
        raise RuntimeError(err)
    return result


def extract_worker(job_id, url):
    try:
        cmd = find_ytdlp()
        if cmd:
            fname, title = run_ytdlp(job_id, url, cmd)
        else:
            fname, title = run_direct(job_id, url)
        set_job(job_id, status="done", progress=1, stage="done",
                file="/media/" + urllib.parse.quote(fname), title=title, source=url)
    except Exception as e:  # noqa: BLE001
        set_job(job_id, status="error", error=str(e))


# ------------------------------------------------------------------ scores

SCORES_LOCK = threading.Lock()


def load_scores():
    try:
        with open(SCORES_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {"entries": []}


def save_scores(db):
    tmp = SCORES_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(db, f, ensure_ascii=False)
    os.replace(tmp, SCORES_FILE)


def clean_entry(p):
    name = str(p.get("name", "")).strip()[:16]
    if not name:
        raise ValueError("이름을 입력하세요")
    score = int(p.get("score", 0))
    if not 0 <= score <= 1_000_000:
        raise ValueError("잘못된 점수")
    level = int(p.get("level", 0))
    if level not in (1, 2, 3):
        raise ValueError("잘못된 레벨")
    song = re.sub(r"[^a-f0-9]", "", str(p.get("song", "")))[:64]
    if not song:
        raise ValueError("잘못된 곡 ID")
    counts = p.get("counts") or {}
    return {
        "id": uuid.uuid4().hex[:12],
        "song": song,
        "songTitle": str(p.get("songTitle", ""))[:120],
        "level": level,
        "name": name,
        "score": score,
        "acc": round(float(p.get("acc", 0)), 2),
        "maxCombo": int(p.get("maxCombo", 0)),
        "grade": str(p.get("grade", ""))[:3],
        "fc": bool(p.get("fc", False)),
        "counts": {k: int(counts.get(k, 0)) for k in ("perfect", "great", "good", "miss")},
        "custom": bool(p.get("custom", False)),
        "time": int(time.time()),
    }


def song_board(db, song, level, limit=50):
    """Best entry per player for one song/level, ranked."""
    best = {}
    for e in db["entries"]:
        if e["song"] == song and e["level"] == level:
            cur = best.get(e["name"])
            if not cur or (e["score"], e["acc"]) > (cur["score"], cur["acc"]):
                best[e["name"]] = e
    rows = sorted(best.values(), key=lambda e: (-e["score"], -e["acc"], e["time"]))
    return rows[:limit]


def overall_ranking(db, limit=100):
    best = {}
    plays = {}
    titles = {}
    for e in db["entries"]:
        k = (e["name"], e["song"], e["level"])
        plays[e["name"]] = plays.get(e["name"], 0) + 1
        titles[e["song"]] = e["songTitle"]
        if k not in best or e["score"] > best[k]["score"]:
            best[k] = e
    players = {}
    for (name, _song, level), e in best.items():
        p = players.setdefault(name, {"name": name, "total": 0, "charts": 0, "fc": 0, "accSum": 0.0, "sss": 0})
        # rating: level-weighted sum of best scores
        p["total"] += int(e["score"] * (1 + 0.25 * (level - 1)))
        p["charts"] += 1
        p["accSum"] += e["acc"]
        p["fc"] += 1 if e["fc"] else 0
    rows = []
    for p in players.values():
        rows.append({"name": p["name"], "total": p["total"], "charts": p["charts"], "fc": p["fc"],
                     "avgAcc": round(p["accSum"] / p["charts"], 2), "plays": plays[p["name"]]})
    rows.sort(key=lambda r: (-r["total"], -r["avgAcc"]))
    return rows[:limit]


# ------------------------------------------------------------------ HTTP

class Handler(SimpleHTTPRequestHandler):
    server_version = "LINKBEAT/1.0"

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=PUBLIC, **kw)

    def log_message(self, fmt, *args):
        if "/api/jobs/" in (args[0] if args else ""):
            return
        sys.stderr.write("%s - %s\n" % (self.log_date_time_string(), fmt % args))

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 1_000_000:
            raise ValueError("request too large")
        return json.loads(self.rfile.read(n) or b"{}")

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        if u.path == "/api/status":
            return self.send_json(tool_status())
        if u.path.startswith("/api/jobs/"):
            job_id = u.path.rsplit("/", 1)[-1]
            with JOBS_LOCK:
                job = dict(JOBS.get(job_id) or {})
            if not job:
                return self.send_json({"error": "no such job"}, 404)
            job.pop("pid", None)
            return self.send_json(job)
        if u.path == "/api/scores":
            song = q.get("song", [""])[0]
            level = int(q.get("level", ["0"])[0] or 0)
            with SCORES_LOCK:
                db = load_scores()
            return self.send_json({"rows": song_board(db, song, level)})
        if u.path == "/api/ranking":
            with SCORES_LOCK:
                db = load_scores()
            return self.send_json({"rows": overall_ranking(db)})
        if u.path.startswith("/media/"):
            return self.serve_media(urllib.parse.unquote(u.path[len("/media/"):]))
        if u.path == "/download" or u.path == "/download/":
            return self.serve_download_index()
        if u.path.startswith("/download/"):
            return self.serve_build(urllib.parse.unquote(u.path[len("/download/"):]))
        return super().do_GET()

    def serve_media(self, name):
        if "/" in name or "\\" in name or name.startswith("."):
            return self.send_error(HTTPStatus.BAD_REQUEST)
        path = os.path.join(CACHE, name)
        if not os.path.isfile(path):
            return self.send_error(HTTPStatus.NOT_FOUND)
        ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
        size = os.path.getsize(path)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.end_headers()
        with open(path, "rb") as f:
            shutil.copyfileobj(f, self.wfile)

    DOWNLOAD_TYPES = {
        ".apk": "application/vnd.android.package-archive",
        ".dmg": "application/x-apple-diskimage",
        ".zip": "application/zip",
        ".exe": "application/vnd.microsoft.portable-executable",
    }

    def serve_download_index(self):
        dist = os.path.join(ROOT, "dist")
        files = sorted(f for f in os.listdir(dist)) if os.path.isdir(dist) else []
        rows = "".join(
            f'<li><a href="/download/{urllib.parse.quote(f)}">{f}</a> '
            f'<small>{os.path.getsize(os.path.join(dist, f)) / 1048576:.0f} MB</small></li>'
            for f in files if os.path.splitext(f)[1] in self.DOWNLOAD_TYPES
        )
        html = (
            "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
            "<title>LINKBEAT 설치 파일</title>"
            "<style>body{font-family:-apple-system,system-ui,sans-serif;background:#07060d;color:#f3f1ff;padding:32px;line-height:1.7}"
            "a{color:#3ef0ff}li{margin:10px 0}small{color:#9a96b8;margin-left:8px}</style>"
            f"<h1>LINKBEAT 설치 파일</h1><ul>{rows or '<li>아직 빌드된 파일이 없습니다</li>'}</ul>"
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(html)))
        self.end_headers()
        self.wfile.write(html)

    def serve_build(self, name):
        ext = os.path.splitext(name)[1]
        if "/" in name or "\\" in name or ext not in self.DOWNLOAD_TYPES:
            return self.send_error(HTTPStatus.NOT_FOUND)
        path = os.path.join(ROOT, "dist", name)
        if not os.path.isfile(path):
            return self.send_error(HTTPStatus.NOT_FOUND, "not built yet")
        self.send_response(200)
        self.send_header("Content-Type", self.DOWNLOAD_TYPES[ext])
        self.send_header("Content-Disposition", f'attachment; filename="{name}"')
        self.send_header("Content-Length", str(os.path.getsize(path)))
        self.end_headers()
        with open(path, "rb") as f:
            shutil.copyfileobj(f, self.wfile)

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        try:
            payload = self.read_json()
        except (ValueError, json.JSONDecodeError):
            return self.send_json({"error": "잘못된 요청"}, 400)
        if u.path == "/api/extract":
            url = str(payload.get("url", "")).strip()
            if not re.match(r"^https?://", url, re.I) or len(url) > 2000:
                return self.send_json({"error": "http(s) 링크를 입력하세요"}, 400)
            job_id = uuid.uuid4().hex[:10]
            with JOBS_LOCK:
                JOBS[job_id] = {"status": "running", "progress": 0, "stage": "start"}
            threading.Thread(target=extract_worker, args=(job_id, url), daemon=True).start()
            return self.send_json({"job": job_id})
        if u.path == "/api/scores":
            try:
                entry = clean_entry(payload)
            except (ValueError, TypeError) as e:
                return self.send_json({"error": str(e)}, 400)
            with SCORES_LOCK:
                db = load_scores()
                db["entries"].append(entry)
                save_scores(db)
                board = song_board(db, entry["song"], entry["level"])
            rank = next((i + 1 for i, r in enumerate(board) if r["name"] == entry["name"]), None)
            best = next((r for r in board if r["name"] == entry["name"]), None)
            return self.send_json({"ok": True, "rank": rank, "total": len(board),
                                   "personalBest": best["id"] == entry["id"] if best else False, "rows": board})
        return self.send_json({"error": "not found"}, 404)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    a = ap.parse_args()
    st = tool_status()
    print(f"LINKBEAT → http://{a.host}:{a.port}")
    print(f"  yt-dlp: {'OK' if st['ytdlp'] else '없음 (직접 오디오 링크/파일만 가능)'}   ffmpeg: {'OK' if st['ffmpeg'] else '없음'}")
    ThreadingHTTPServer((a.host, a.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
