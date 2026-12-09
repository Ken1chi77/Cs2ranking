"""
CS2 Ranking - gerenciador de ranking e partidas para grupos de amigos.

Backend: Flask + SQLite (API REST em JSON)
Frontend: HTML/CSS/JS puro, servido da pasta /static
"""
import itertools
import json
import os
import random
import secrets
import sqlite3
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from functools import wraps

from flask import Flask, g, jsonify, request, session
from werkzeug.security import check_password_hash, generate_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "data.db")
SECRET_PATH = os.path.join(BASE_DIR, ".secret_key")


def _load_env():
    """Lê o arquivo .env (CHAVE=valor) sem precisar instalar nada."""
    path = os.path.join(BASE_DIR, ".env")
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8-sig") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(
                key.strip(), value.strip().strip('"').strip("'"))


_load_env()
LEETIFY_KEY = os.environ.get("LEETIFY_KEY", "")

# Pool de mapas (Active Duty). Edite aqui se a pool mudar.
MAPS = ["Mirage", "Inferno", "Nuke", "Ancient", "Anubis", "Dust2", "Cache"]

app = Flask(__name__, static_folder="static", static_url_path="")


def _load_secret():
    if not os.path.exists(SECRET_PATH):
        with open(SECRET_PATH, "w") as f:
            f.write(secrets.token_hex(32))
    with open(SECRET_PATH) as f:
        return f.read().strip()


app.secret_key = _load_secret()
app.config.update(SESSION_COOKIE_SAMESITE="Lax", SESSION_COOKIE_HTTPONLY=True)


# ---------------------------------------------------------------- banco ----
SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS players (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    nickname TEXT NOT NULL,
    steam_id TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, nickname)
);
CREATE TABLE IF NOT EXISTS seasons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    podium TEXT
);
CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    season_id INTEGER REFERENCES seasons(id) ON DELETE SET NULL,
    map TEXT NOT NULL,
    score_a INTEGER NOT NULL,
    score_b INTEGER NOT NULL,
    played_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS match_players (
    match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
    team TEXT NOT NULL CHECK (team IN ('A', 'B')),
    kills INTEGER NOT NULL DEFAULT 0,
    deaths INTEGER NOT NULL DEFAULT 0,
    assists INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (match_id, player_id)
);
"""


def get_db():
    if "db" not in g:
        g.db = sqlite3.connect(DB_PATH)
        g.db.row_factory = sqlite3.Row
        g.db.execute("PRAGMA foreign_keys = ON")
    return g.db


@app.teardown_appcontext
def close_db(_exc):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def init_db():
    db = sqlite3.connect(DB_PATH)
    db.executescript(SCHEMA)
    # migração: bancos criados antes das temporadas não têm a coluna season_id
    cols = [r[1] for r in db.execute("PRAGMA table_info(matches)")]
    if "season_id" not in cols:
        db.execute(
            "ALTER TABLE matches ADD COLUMN season_id INTEGER REFERENCES seasons(id)")
    if "steam_id" not in [r[1] for r in db.execute("PRAGMA table_info(players)")]:
        db.execute("ALTER TABLE players ADD COLUMN steam_id TEXT")
    db.commit()
    db.close()


def now_iso():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


# -------------------------------------------------------------- helpers ----
def error(message, status=400):
    return jsonify({"error": message}), status


def login_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if "user_id" not in session:
            return error("Não autenticado.", 401)
        return fn(*args, **kwargs)

    return wrapper


def to_int(value, low, high):
    """Converte para int dentro de [low, high]; devolve None se inválido."""
    try:
        n = int(value)
    except (TypeError, ValueError):
        return None
    return n if low <= n <= high else None


def rating(matches, wins, kills, deaths):
    """
    Nota de 0 a 100 usada no ranking e no equilíbrio dos times.

    - 50% vem da taxa de vitórias
    - 50% vem do K/D (limitado a 2.0, que vale 100 pontos)
    - Com poucas partidas a nota é puxada para 50 (neutra): n / (n + 3)
    """
    if matches == 0:
        return 50.0
    winrate = wins / matches
    kd = kills / deaths if deaths else float(kills)
    raw = 50 * winrate + 50 * (min(kd, 2.0) / 2.0)  # já fica na escala 0-100
    confidence = matches / (matches + 3)
    return round(50 + (raw - 50) * confidence, 1)


def ensure_season(db, user_id):
    """Devolve a temporada ativa (cria a primeira se não existir) e
    coloca nela as partidas antigas que ainda não pertencem a nenhuma temporada."""
    season = db.execute(
        "SELECT * FROM seasons WHERE user_id = ? AND ended_at IS NULL", (
            user_id,)
    ).fetchone()
    if not season:
        n = db.execute(
            "SELECT COUNT(*) FROM seasons WHERE user_id = ?", (user_id,)).fetchone()[0]
        cur = db.execute(
            "INSERT INTO seasons (user_id, name, started_at) VALUES (?, ?, ?)",
            (user_id, f"Temporada {n + 1}", now_iso()),
        )
        season = db.execute(
            "SELECT * FROM seasons WHERE id = ?", (cur.lastrowid,)).fetchone()
    db.execute(
        "UPDATE matches SET season_id = ? WHERE user_id = ? AND season_id IS NULL",
        (season["id"], user_id),
    )
    db.commit()
    return season


def resolve_season(db, user_id):
    """Lê ?season= da URL: 'all' = geral (None), um id válido, ou a temporada ativa."""
    active = ensure_season(db, user_id)
    raw = request.args.get("season")
    if raw == "all":
        return None
    sid = to_int(raw, 1, 10**9)
    if sid and db.execute(
        "SELECT 1 FROM seasons WHERE id = ? AND user_id = ?", (sid, user_id)
    ).fetchone():
        return sid
    return active["id"]


def player_stats(db, user_id, season_id=None):
    """Estatísticas dos jogadores. Com season_id, conta só as partidas daquela temporada."""
    season_filter, params = "", [user_id]
    if season_id is not None:
        season_filter, params = "WHERE m.season_id = ?", [season_id, user_id]
    rows = db.execute(
        f"""
        SELECT p.id, p.nickname, p.steam_id,
               COUNT(x.match_id) AS matches,
               COALESCE(SUM(x.kills), 0)   AS kills,
               COALESCE(SUM(x.deaths), 0)  AS deaths,
               COALESCE(SUM(x.assists), 0) AS assists,
               COALESCE(SUM(CASE WHEN (x.team='A' AND x.score_a > x.score_b)
                                   OR (x.team='B' AND x.score_b > x.score_a)
                                 THEN 1 ELSE 0 END), 0) AS wins,
               COALESCE(SUM(CASE WHEN (x.team='A' AND x.score_a < x.score_b)
                                   OR (x.team='B' AND x.score_b < x.score_a)
                                 THEN 1 ELSE 0 END), 0) AS losses
        FROM players p
        LEFT JOIN (
            SELECT mp.player_id, mp.match_id, mp.team, mp.kills, mp.deaths, mp.assists,
                   m.score_a, m.score_b
            FROM match_players mp JOIN matches m ON m.id = mp.match_id
            {season_filter}
        ) x ON x.player_id = p.id
        WHERE p.user_id = ?
        GROUP BY p.id
        """,
        params,
    ).fetchall()

    # médias por partida: cada jogo vale o mesmo, não importa quantas kills teve
    per_match = {}
    for x in db.execute(
        f"""
        SELECT mp.player_id, mp.team, mp.kills, mp.deaths, m.score_a, m.score_b
        FROM match_players mp JOIN matches m ON m.id = mp.match_id
        {season_filter}
        """,
        [season_id] if season_id is not None else [],
    ).fetchall():
        mine, theirs = ((x["score_a"], x["score_b"]) if x["team"] == "A"
                        else (x["score_b"], x["score_a"]))
        kd = x["kills"] / x["deaths"] if x["deaths"] else float(x["kills"])
        win = 1.0 if mine > theirs else 0.0 if mine < theirs else 0.5
        # nota de UMA partida (0-100): metade resultado, metade K/D, sem o ajuste de confiança
        per_match.setdefault(x["player_id"], []).append(
            (kd, 50 * win + 50 * (min(kd, 2.0) / 2.0)))

    result = []
    for r in rows:
        n, w, k, d = r["matches"], r["wins"], r["kills"], r["deaths"]
        pm = per_match.get(r["id"], [])
        result.append(
            {
                "id": r["id"],
                "nickname": r["nickname"],
                "steam_id": r["steam_id"],
                "matches": n,
                "wins": w,
                "losses": r["losses"],
                "draws": n - w - r["losses"],
                "winrate": round(100 * w / n, 1) if n else 0.0,
                "kills": k,
                "deaths": d,
                "assists": r["assists"],
                "kd": round(k / d, 2) if d else float(k),
                "avg_kd": round(sum(m[0] for m in pm) / len(pm), 2) if pm else 0.0,
                "avg_note": round(sum(m[1] for m in pm) / len(pm), 1) if pm else 0.0,
                "rating": rating(n, w, k, d),
            }
        )
    result.sort(key=lambda p: (-p["rating"], -
                p["wins"], p["nickname"].lower()))
    return result


def season_extras(db, user_id, season_id=None):
    """Sequência de vitórias (atual e melhor) e melhor mapa de cada jogador."""
    query = (
        "SELECT mp.player_id, m.map, m.score_a, m.score_b, mp.team "
        "FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE m.user_id = ?"
    )
    params = [user_id]
    if season_id is not None:
        query += " AND m.season_id = ?"
        params.append(season_id)
    query += " ORDER BY m.played_at, m.id"

    per = {}
    for r in db.execute(query, params):
        win = (r["team"] == "A" and r["score_a"] > r["score_b"]) or (
            r["team"] == "B" and r["score_b"] > r["score_a"]
        )
        e = per.setdefault(r["player_id"], {"cur": 0, "best": 0, "maps": {}})
        e["cur"] = e["cur"] + 1 if win else 0
        e["best"] = max(e["best"], e["cur"])
        mp = e["maps"].setdefault(r["map"], [0, 0])
        mp[1] += 1
        mp[0] += 1 if win else 0

    out = {}
    for pid, e in per.items():
        # melhor mapa = maior % de vitórias entre os mapas com pelo menos 2 jogos
        cands = [(w / g, g, name)
                 for name, (w, g) in e["maps"].items() if g >= 2]
        best_map = max(cands) if cands else None
        out[pid] = {
            "streak": e["cur"],
            "best_streak": e["best"],
            "best_map": best_map[2] if best_map else None,
            "best_map_winrate": round(100 * best_map[0]) if best_map else None,
        }
    return out


# ----------------------------------------------------------------- auth ----
@app.post("/api/register")
def register():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    if not (3 <= len(username) <= 20) or not username.replace("_", "").isalnum():
        return error("Usuário deve ter 3 a 20 caracteres (letras, números ou _).")
    if len(password) < 6:
        return error("A senha deve ter pelo menos 6 caracteres.")

    db = get_db()
    try:
        cur = db.execute(
            "INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
            (username, generate_password_hash(password), now_iso()),
        )
        db.commit()
    except sqlite3.IntegrityError:
        return error("Esse usuário já existe.", 409)

    session["user_id"] = cur.lastrowid
    session["username"] = username
    return jsonify({"username": username}), 201


@app.post("/api/login")
def login():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    user = get_db().execute(
        "SELECT * FROM users WHERE username = ?", (username,)
    ).fetchone()
    if not user or not check_password_hash(user["password_hash"], password):
        return error("Usuário ou senha incorretos.", 401)
    session["user_id"] = user["id"]
    session["username"] = user["username"]
    return jsonify({"username": user["username"]})


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify({"ok": True})


@app.get("/api/me")
def me():
    if "user_id" not in session:
        return error("Não autenticado.", 401)
    return jsonify({"username": session["username"]})


@app.get("/api/maps")
def maps():
    return jsonify(MAPS)


# -------------------------------------------------------------- jogadores ----
@app.get("/api/players")
@login_required
def list_players():
    return jsonify(player_stats(get_db(), session["user_id"]))


@app.post("/api/players")
@login_required
def add_player():
    data = request.get_json(silent=True) or {}
    nickname = (data.get("nickname") or "").strip()
    if not (2 <= len(nickname) <= 20):
        return error("O nickname deve ter de 2 a 20 caracteres.")
    steam_id = (data.get("steam_id") or "").strip() or None
    if steam_id and not valid_steam_id(steam_id):
        return error("SteamID64 inválido (são 17 números e começa com 7656).")
    db = get_db()
    try:
        cur = db.execute(
            "INSERT INTO players (user_id, nickname, steam_id, created_at) VALUES (?, ?, ?, ?)",
            (session["user_id"], nickname, steam_id, now_iso()),
        )
        db.commit()
    except sqlite3.IntegrityError:
        return error("Já existe um jogador com esse nickname.", 409)
    return jsonify({"id": cur.lastrowid, "nickname": nickname}), 201


@app.put("/api/players/<int:player_id>")
@login_required
def update_player(player_id):
    """Edita o nickname e/ou o SteamID64 (vazio = remover). Só muda o que vier no corpo."""
    data = request.get_json(silent=True) or {}
    db = get_db()
    player = db.execute(
        "SELECT * FROM players WHERE id = ? AND user_id = ?",
        (player_id, session["user_id"]),
    ).fetchone()
    if not player:
        return error("Jogador não encontrado.", 404)

    nickname, steam_id = player["nickname"], player["steam_id"]
    if "nickname" in data:
        nickname = (data.get("nickname") or "").strip()
        if not (2 <= len(nickname) <= 20):
            return error("O nickname deve ter de 2 a 20 caracteres.")
    if "steam_id" in data:
        steam_id = (data.get("steam_id") or "").strip() or None
        if steam_id and not valid_steam_id(steam_id):
            return error("SteamID64 inválido (são 17 números e começa com 7656).")
    try:
        db.execute("UPDATE players SET nickname = ?, steam_id = ? WHERE id = ?",
                   (nickname, steam_id, player_id))
        db.commit()
    except sqlite3.IntegrityError:
        return error("Já existe um jogador com esse nickname.", 409)
    return jsonify({"ok": True, "nickname": nickname, "steam_id": steam_id})


@app.delete("/api/players/<int:player_id>")
@login_required
def delete_player(player_id):
    db = get_db()
    player = db.execute(
        "SELECT id FROM players WHERE id = ? AND user_id = ?",
        (player_id, session["user_id"]),
    ).fetchone()
    if not player:
        return error("Jogador não encontrado.", 404)
    used = db.execute(
        "SELECT 1 FROM match_players WHERE player_id = ? LIMIT 1", (player_id,)
    ).fetchone()
    if used:
        return error(
            "Esse jogador já tem partidas registradas. Apague as partidas antes.", 409
        )
    db.execute("DELETE FROM players WHERE id = ?", (player_id,))
    db.commit()
    return jsonify({"ok": True})


@app.get("/api/players/<int:player_id>/history")
@login_required
def player_history(player_id):
    """Nota do jogador depois de cada partida (mesma fórmula do ranking), em ordem de data."""
    db, uid = get_db(), session["user_id"]
    if not db.execute("SELECT 1 FROM players WHERE id = ? AND user_id = ?",
                      (player_id, uid)).fetchone():
        return error("Jogador não encontrado.", 404)
    season_id = resolve_season(db, uid)
    query = (
        "SELECT m.id, m.map, m.played_at, m.score_a, m.score_b, mp.team, mp.kills, mp.deaths "
        "FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE mp.player_id = ?"
    )
    params = [player_id]
    if season_id is not None:
        query += " AND m.season_id = ?"
        params.append(season_id)
    query += " ORDER BY m.played_at, m.id"

    n = w = k = d = 0
    points = []
    for r in db.execute(query, params):
        mine, theirs = ((r["score_a"], r["score_b"]) if r["team"] == "A"
                        else (r["score_b"], r["score_a"]))
        result = "win" if mine > theirs else "loss" if mine < theirs else "draw"
        n += 1
        w += result == "win"
        k += r["kills"]
        d += r["deaths"]
        points.append({
            "match_id": r["id"], "map": r["map"], "date": r["played_at"][:10],
            "result": result, "kills": r["kills"], "deaths": r["deaths"],
            "rating": rating(n, w, k, d),
        })
    return jsonify(points)


# --------------------------------------------------------------- ranking ----
@app.get("/api/ranking")
@login_required
def ranking():
    db, uid = get_db(), session["user_id"]
    season_id = resolve_season(db, uid)
    stats = player_stats(db, uid, season_id)
    extras = season_extras(db, uid, season_id)
    blank = {"streak": 0, "best_streak": 0,
             "best_map": None, "best_map_winrate": None}
    for position, p in enumerate(stats, start=1):
        p["position"] = position
        p.update(extras.get(p["id"], blank))
    return jsonify(stats)


# --------------------------------------------------------------- leetify ----
LEETIFY_URL = "https://api-public.cs-prod.leetify.com/v3/profile"
LEETIFY_TTL_OK = 8 * 3600     # regra do Leetify: cache temporário de no máximo 8 horas
LEETIFY_TTL_MISS = 600        # perfil sem dados / erro: tenta de novo em 10 minutos
# só em memória, nunca vai para o banco (regra do Leetify)
_leetify_cache = {}


def valid_steam_id(value):
    return value.isdigit() and len(value) == 17 and value.startswith("7656")


def _fetch_leetify(steam_id):
    """Busca o perfil no Leetify. Devolve um dict com 'status' (ok / not_found / error)."""
    cached = _leetify_cache.get(steam_id)
    if cached and time.time() < cached[0]:
        return cached[1]

    url = LEETIFY_URL + "?" + urllib.parse.urlencode({"steam64_id": steam_id})
    req = urllib.request.Request(url, headers={"_leetify_key": LEETIFY_KEY})
    ttl = LEETIFY_TTL_MISS
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read())
        rating, ranks = data.get("rating") or {}, data.get("ranks") or {}
        result = {
            "status": "ok",
            "aim": rating.get("aim"),
            "positioning": rating.get("positioning"),
            "utility": rating.get("utility"),
            "clutch": rating.get("clutch"),
            "opening": rating.get("opening"),
            "ct_leetify": rating.get("ct_leetify"),
            "t_leetify": rating.get("t_leetify"),
            "leetify": ranks.get("leetify"),
            "premier": ranks.get("premier"),
            "faceit": ranks.get("faceit"),
            "faceit_elo": ranks.get("faceit_elo"),
            "wingman": ranks.get("wingman"),
            "renown": ranks.get("renown"),
            "total_matches": data.get("total_matches"),
            "recent": [
                {"id": m.get("id"), "map": m.get("map_name"), "date": m.get("finished_at"),
                 "outcome": m.get("outcome"), "score": m.get("score"),
                 "rating": m.get("leetify_rating")}
                for m in (data.get("recent_matches") or []) if m.get("id")
            ],
        }
        ttl = LEETIFY_TTL_OK
    except urllib.error.HTTPError as exc:
        if exc.code in (404, 422):
            status = "not_found"        # perfil inexistente, privado ou sem partidas
        elif exc.code in (401, 403):
            status = "invalid_key"      # chave de API errada ou sem permissão
        elif exc.code == 429:
            status = "rate_limited"     # muitas consultas
        else:
            status = "error"
        result = {"status": status, "code": exc.code}
    except Exception:
        result = {"status": "error"}
    _leetify_cache[steam_id] = (time.time() + ttl, result)
    return result


@app.get("/api/leetify")
@login_required
def leetify():
    """Dados do Leetify dos jogadores que têm SteamID64 cadastrado."""
    if not LEETIFY_KEY:
        return jsonify({"enabled": False, "players": {}})
    rows = get_db().execute(
        "SELECT id, steam_id FROM players WHERE user_id = ? AND steam_id IS NOT NULL",
        (session["user_id"],),
    ).fetchall()
    with ThreadPoolExecutor(max_workers=5) as pool:
        results = list(pool.map(lambda r: _fetch_leetify(r["steam_id"]), rows))
    out = {}
    for r, res in zip(rows, results):
        out[str(r["id"])] = {
            **res, "url": f"https://leetify.com/app/profile/{r['steam_id']}"}
    return jsonify({"enabled": True, "players": out})


LEETIFY_MATCH_URL = "https://api-public.cs-prod.leetify.com/v2/matches/"
LEETIFY_MAX_MATCHES = 20
_match_cache = {}   # id da partida -> (validade, lista de stats dos jogadores | None)


def _fetch_leetify_match(match_id):
    """Detalhes de uma partida (stats de todos os jogadores). Vários amigos na mesma partida = 1 chamada."""
    cached = _match_cache.get(match_id)
    if cached and time.time() < cached[0]:
        return cached[1]
    req = urllib.request.Request(LEETIFY_MATCH_URL + urllib.parse.quote(match_id, safe=""),
                                 headers={"_leetify_key": LEETIFY_KEY})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            stats = json.loads(resp.read()).get("stats") or []
        ttl = LEETIFY_TTL_OK
    except Exception:
        stats, ttl = None, LEETIFY_TTL_MISS
    _match_cache[match_id] = (time.time() + ttl, stats)
    return stats


@app.get("/api/leetify/<int:player_id>/matches")
@login_required
def leetify_matches(player_id):
    """Resumo das últimas partidas do jogador no Leetify: K/D médio, kills totais e rating médio."""
    if not LEETIFY_KEY:
        return error("Leetify não está configurado.", 404)
    row = get_db().execute(
        "SELECT steam_id FROM players WHERE id = ? AND user_id = ?",
        (player_id, session["user_id"]),
    ).fetchone()
    if not row or not row["steam_id"]:
        return error("Jogador sem SteamID64.", 404)
    steam_id = row["steam_id"]
    profile = _fetch_leetify(steam_id)
    if profile.get("status") != "ok":
        return jsonify({"status": profile.get("status", "error")})

    recent = profile.get("recent", [])[:LEETIFY_MAX_MATCHES]
    with ThreadPoolExecutor(max_workers=5) as pool:
        details = list(pool.map(lambda m: _fetch_leetify_match(m["id"]), recent))

    matches = []
    for m, stats in zip(recent, details):
        mine = next((s for s in (stats or []) if str(s.get("steam64_id")) == steam_id), None)
        matches.append({
            "map": m["map"], "date": m["date"], "outcome": m["outcome"], "score": m["score"],
            "rating": (mine or {}).get("leetify_rating", m["rating"]),
            "kills": mine.get("total_kills") if mine else None,
            "deaths": mine.get("total_deaths") if mine else None,
            "kd": mine.get("kd_ratio") if mine else None,
            "assists": mine.get("total_assists") if mine else None,
        })

    def mean(key):
        vals = [x[key] for x in matches if x[key] is not None]
        return (sum(vals) / len(vals)) if vals else None

    ratings = [x["rating"] for x in matches if x["rating"] is not None]
    # o Leetify devolve o rating da partida como fração (0.0788); no site aparece como +7.88
    scale = 100 if ratings and all(abs(r) <= 1.5 for r in ratings) else 1
    with_kills = [x for x in matches if x["kills"] is not None]
    wins = sum(1 for x in matches if x["outcome"] == "win")
    losses = sum(1 for x in matches if x["outcome"] == "loss")
    kills = sum(x["kills"] for x in with_kills)
    deaths = sum(x["deaths"] or 0 for x in with_kills)
    # nota do Leetify: mesma fórmula do ranking (50% vitórias + 50% K/D), com os dados do Leetify
    note = rating(len(matches), wins, kills, deaths) if with_kills else None
    lr = profile.get("leetify")  # Leetify Rating geral do perfil (fração: 0.0322 = +3.22 no site)
    if lr is not None and abs(lr) <= 1.5:
        lr = lr * 100
    return jsonify({
        "status": "ok",
        "n": len(matches),
        "n_stats": len(with_kills),
        "wins": wins, "losses": losses, "draws": len(matches) - wins - losses,
        "winrate": round(100 * wins / len(matches), 1) if matches else 0.0,
        "assists": sum(x["assists"] or 0 for x in with_kills) if with_kills else None,
        "kd": round(kills / deaths, 2) if with_kills and deaths else None,
        "note": note,
        "leetify_rating": round(lr, 2) if lr is not None else None,
        "avg_kd": round(mean("kd"), 2) if with_kills else None,
        "total_kills": sum(x["kills"] for x in with_kills) if with_kills else None,
        "avg_rating": round(mean("rating") * scale, 2) if ratings else None,
        "matches": matches,
    })


# ------------------------------------------------------------ temporadas ----
def serialize_season(db, row):
    return {
        "id": row["id"],
        "name": row["name"],
        "started_at": row["started_at"],
        "ended_at": row["ended_at"],
        "active": row["ended_at"] is None,
        "matches": db.execute(
            "SELECT COUNT(*) FROM matches WHERE season_id = ?", (row["id"],)
        ).fetchone()[0],
        "podium": json.loads(row["podium"]) if row["podium"] else [],
    }


@app.get("/api/seasons")
@login_required
def list_seasons():
    db, uid = get_db(), session["user_id"]
    ensure_season(db, uid)
    rows = db.execute(
        "SELECT * FROM seasons WHERE user_id = ? ORDER BY id DESC", (uid,)
    ).fetchall()
    return jsonify([serialize_season(db, r) for r in rows])


@app.post("/api/seasons")
@login_required
def new_season():
    """Encerra a temporada atual (guardando o pódio) e começa uma nova, zerada."""
    db, uid = get_db(), session["user_id"]
    data = request.get_json(silent=True) or {}
    active = ensure_season(db, uid)

    name = (data.get("name") or "").strip()
    if len(name) > 40:
        return error("O nome da temporada deve ter até 40 caracteres.")
    if not name:
        n = db.execute(
            "SELECT COUNT(*) FROM seasons WHERE user_id = ?", (uid,)).fetchone()[0]
        name = f"Temporada {n + 1}"

    stats = [p for p in player_stats(
        db, uid, active["id"]) if p["matches"] > 0]
    podium = [
        {"position": i, "nickname": p["nickname"], "rating": p["rating"],
         "matches": p["matches"], "wins": p["wins"], "kd": p["kd"]}
        for i, p in enumerate(stats[:3], start=1)
    ]
    db.execute(
        "UPDATE seasons SET ended_at = ?, podium = ? WHERE id = ?",
        (now_iso(), json.dumps(podium), active["id"]),
    )
    cur = db.execute(
        "INSERT INTO seasons (user_id, name, started_at) VALUES (?, ?, ?)",
        (uid, name, now_iso()),
    )
    db.commit()
    created = db.execute("SELECT * FROM seasons WHERE id = ?",
                         (cur.lastrowid,)).fetchone()
    return jsonify(serialize_season(db, created)), 201


# --------------------------------------------------------------- partidas ----
def serialize_matches(db, rows):
    out = []
    for m in rows:
        players = db.execute(
            """
            SELECT mp.player_id, p.nickname, mp.team, mp.kills, mp.deaths, mp.assists
            FROM match_players mp JOIN players p ON p.id = mp.player_id
            WHERE mp.match_id = ?
            ORDER BY mp.team, mp.kills DESC
            """,
            (m["id"],),
        ).fetchall()
        out.append(
            {
                "id": m["id"],
                "map": m["map"],
                "score_a": m["score_a"],
                "score_b": m["score_b"],
                "played_at": m["played_at"],
                "players": [dict(p) for p in players],
            }
        )
    return out


@app.get("/api/matches")
@login_required
def list_matches():
    db = get_db()
    query = "SELECT * FROM matches WHERE user_id = ?"
    params = [session["user_id"]]

    map_name = request.args.get("map")
    if map_name:
        query += " AND map = ?"
        params.append(map_name)

    player_id = to_int(request.args.get("player_id"), 1, 10**9)
    if player_id:
        query += " AND id IN (SELECT match_id FROM match_players WHERE player_id = ?)"
        params.append(player_id)

    query += " ORDER BY played_at DESC, id DESC LIMIT 100"
    rows = db.execute(query, params).fetchall()
    return jsonify(serialize_matches(db, rows))


def parse_match(db, uid, data):
    """Valida os dados de uma partida (serve para criar e para editar).
    Devolve (dados, None) se estiver tudo certo ou (None, resposta de erro)."""
    map_name = data.get("map")
    if map_name not in MAPS:
        return None, error("Mapa inválido.")

    score_a = to_int(data.get("score_a"), 0, 99)
    score_b = to_int(data.get("score_b"), 0, 99)
    if score_a is None or score_b is None:
        return None, error("Placar inválido (use números de 0 a 99).")

    players = data.get("players")
    if not isinstance(players, list) or not players:
        return None, error("Selecione os jogadores da partida.")

    seen, cleaned = set(), []
    for item in players:
        if not isinstance(item, dict):
            return None, error("Dados de jogador inválidos.")
        pid = to_int(item.get("player_id"), 1, 10**9)
        team = item.get("team")
        kills = to_int(item.get("kills", 0), 0, 200)
        deaths = to_int(item.get("deaths", 0), 0, 200)
        assists = to_int(item.get("assists", 0), 0, 200)
        if pid is None or team not in ("A", "B") or None in (kills, deaths, assists):
            return None, error("Estatísticas inválidas (kills, mortes e assistências de 0 a 200).")
        if pid in seen:
            return None, error("Jogador repetido na partida.")
        seen.add(pid)
        cleaned.append((pid, team, kills, deaths, assists))

    # Um dos times pode ficar vazio: serve para partidas contra adversários que
    # não estão cadastrados no grupo (a vitória/derrota conta pelo placar).

    # todos os jogadores precisam pertencer ao usuário logado
    marks = ",".join("?" * len(seen))
    owned = db.execute(
        f"SELECT COUNT(*) FROM players WHERE user_id = ? AND id IN ({marks})",
        [uid, *seen],
    ).fetchone()[0]
    if owned != len(seen):
        return None, error("Jogador inválido.")

    day = None
    date_str = (data.get("date") or "").strip()
    if date_str:
        try:
            day = datetime.strptime(date_str, "%Y-%m-%d").strftime("%Y-%m-%d")
        except ValueError:
            return None, error("Data inválida.")

    return {"map": map_name, "score_a": score_a, "score_b": score_b,
            "day": day, "players": cleaned}, None


@app.post("/api/matches")
@login_required
def add_match():
    db, uid = get_db(), session["user_id"]
    m, err = parse_match(db, uid, request.get_json(silent=True) or {})
    if err:
        return err

    played_at = f"{m['day']} 20:00:00" if m["day"] else now_iso()
    season = ensure_season(db, uid)
    cur = db.execute(
        "INSERT INTO matches (user_id, season_id, map, score_a, score_b, played_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (uid, season["id"], m["map"], m["score_a"], m["score_b"], played_at),
    )
    match_id = cur.lastrowid
    db.executemany(
        "INSERT INTO match_players (match_id, player_id, team, kills, deaths, assists) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        [(match_id, *c) for c in m["players"]],
    )
    db.commit()
    return jsonify({"id": match_id}), 201


@app.put("/api/matches/<int:match_id>")
@login_required
def edit_match(match_id):
    """Corrige uma partida (mapa, placar, data, times e estatísticas). A temporada não muda."""
    db, uid = get_db(), session["user_id"]
    old = db.execute(
        "SELECT * FROM matches WHERE id = ? AND user_id = ?", (match_id, uid)
    ).fetchone()
    if not old:
        return error("Partida não encontrada.", 404)
    m, err = parse_match(db, uid, request.get_json(silent=True) or {})
    if err:
        return err

    played_at = old["played_at"]
    if m["day"] and m["day"] != played_at[:10]:   # só mexe na data se ela realmente mudou
        played_at = f"{m['day']} 20:00:00"
    db.execute(
        "UPDATE matches SET map = ?, score_a = ?, score_b = ?, played_at = ? WHERE id = ?",
        (m["map"], m["score_a"], m["score_b"], played_at, match_id),
    )
    db.execute("DELETE FROM match_players WHERE match_id = ?", (match_id,))
    db.executemany(
        "INSERT INTO match_players (match_id, player_id, team, kills, deaths, assists) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        [(match_id, *c) for c in m["players"]],
    )
    db.commit()
    return jsonify({"ok": True})


@app.delete("/api/matches/<int:match_id>")
@login_required
def delete_match(match_id):
    db = get_db()
    cur = db.execute(
        "DELETE FROM matches WHERE id = ? AND user_id = ?", (
            match_id, session["user_id"])
    )
    db.commit()
    if cur.rowcount == 0:
        return error("Partida não encontrada.", 404)
    return jsonify({"ok": True})


# ---------------------------------------------------- sorteio de times ----
@app.post("/api/balance")
@login_required
def balance():
    """
    Divide os jogadores selecionados em dois times o mais equilibrados possível.
    Testa todas as combinações (no máx. 126 para 10 jogadores), escolhe as que
    têm a menor diferença de nota e sorteia entre as quase-empatadas para que
    cada sorteio possa dar um resultado diferente.
    """
    data = request.get_json(silent=True) or {}
    ids = data.get("player_ids")
    if not isinstance(ids, list):
        return error("Envie a lista de jogadores.")
    ids = list(dict.fromkeys(i for i in ids if isinstance(i, int)))
    if len(ids) < 2 or len(ids) > 10 or len(ids) % 2:
        return error("Selecione uma quantidade par de jogadores (2, 4, 6, 8 ou 10).")

    stats = {p["id"]: p for p in player_stats(get_db(), session["user_id"])}
    if any(i not in stats for i in ids):
        return error("Jogador inválido.")

    half = len(ids) // 2
    options = []
    # o primeiro jogador fica sempre no grupo "x" para não repetir combinações espelhadas
    for rest in itertools.combinations(ids[1:], half - 1):
        team_x = (ids[0], *rest)
        team_y = tuple(i for i in ids if i not in team_x)
        sum_x = sum(stats[i]["rating"] for i in team_x)
        sum_y = sum(stats[i]["rating"] for i in team_y)
        options.append((abs(sum_x - sum_y), team_x, team_y, sum_x, sum_y))

    best = min(o[0] for o in options)
    candidates = [o for o in options if o[0] <= best + 1.5]
    _, team_x, team_y, sum_x, sum_y = random.choice(candidates)
    if random.random() < 0.5:
        team_x, team_y, sum_x, sum_y = team_y, team_x, sum_y, sum_x

    def pack(team, total):
        return {
            "players": [
                {"id": i, "nickname": stats[i]["nickname"],
                    "rating": stats[i]["rating"]}
                for i in sorted(team, key=lambda i: -stats[i]["rating"])
            ],
            "total": round(total, 1),
        }

    return jsonify({"team_a": pack(team_x, sum_x), "team_b": pack(team_y, sum_y),
                    "difference": round(abs(sum_x - sum_y), 1)})


# ------------------------------------------------------------- frontend ----
@app.get("/")
def index():
    return app.send_static_file("index.html")


init_db()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
