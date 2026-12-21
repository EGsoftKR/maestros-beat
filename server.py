#!/usr/bin/env python3
"""Maestro's Beats: Conquer Classic — local development server.

- Serves the web game from ./public (the desktop build uses desktop/server.cjs instead)
- /api/scores  : per-song / per-level leaderboard, /api/ranking : overall player ranking

Binds to 127.0.0.1 by default.
    python3 server.py [--port 8765] [--host 127.0.0.1]
"""
import argparse
import json
import mimetypes
import os
import re
import sys
import threading
import time
import urllib.parse
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(ROOT, "public")
DATA = os.path.join(ROOT, "data")
SCORES_FILE = os.path.join(DATA, "scores.json")
SAVE_FILE = os.path.join(DATA, "save.json")  # player save (settings, story progress, personal bests)
SAVE_KEYS = ("settings", "bests")
os.makedirs(DATA, exist_ok=True)
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("audio/mp4", ".m4a")
mimetypes.add_type("audio/ogg", ".opus")
mimetypes.add_type("application/manifest+json", ".webmanifest")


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
    if level not in LEVEL_WEIGHT:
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


# level ids: 1 = 3 keys, 4 = 4 keys (added later, hence the id), 2 = 5 keys, 3 = 7 keys
LEVEL_WEIGHT = {1: 1.0, 4: 1.125, 2: 1.25, 3: 1.5}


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
        p["total"] += int(e["score"] * LEVEL_WEIGHT.get(level, 1))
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
    server_version = "MaestrosBeats/1.0"

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=PUBLIC, **kw)

    def log_message(self, fmt, *args):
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
            return self.send_json({"ok": True})
        if u.path == "/api/save":
            with SCORES_LOCK:
                try:
                    with open(SAVE_FILE, encoding="utf-8") as f:
                        return self.send_json(json.load(f))
                except (OSError, ValueError):
                    return self.send_json({})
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
        return super().do_GET()

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        try:
            payload = self.read_json()
        except (ValueError, json.JSONDecodeError):
            return self.send_json({"error": "잘못된 요청"}, 400)
        if u.path == "/api/save":
            key = str(payload.get("key", ""))
            if key not in SAVE_KEYS:
                return self.send_json({"error": "잘못된 저장 항목"}, 400)
            with SCORES_LOCK:
                try:
                    with open(SAVE_FILE, encoding="utf-8") as f:
                        db = json.load(f)
                except (OSError, ValueError):
                    db = {}
                db[key] = payload.get("value")
                tmp = SAVE_FILE + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(db, f, ensure_ascii=False)
                os.replace(tmp, SAVE_FILE)
            return self.send_json({"ok": True})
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
    print(f"Maestro's Beats → http://{a.host}:{a.port}")
    ThreadingHTTPServer((a.host, a.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
