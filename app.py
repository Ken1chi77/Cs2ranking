"""
CS2 Ranking - gerenciador de ranking e partidas para grupos de amigos.

Backend: Flask + SQLite (API REST em JSON)
Frontend: HTML/CSS/JS puro, servido da pasta /static
"""
import itertools
import os
import random
import secrets
import sqlite3
from datetime import datetime
from functools import wraps

from flask import Flask, g, jsonify, request, session
from werkzeug.security import check_password_hash, generate_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "data.db")
SECRET_PATH = os.path.join(BASE_DIR, ".secret_key")

# Pool de mapas (Active Duty). Edite aqui se a pool mudar.
MAPS = ["Mirage", "Inferno", "Nuke", "Ancient", "Anubis", "Dust2", "Overpass"]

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
    created_at TEXT NOT NULL,
    UNIQUE (user_id, nickname)
);
CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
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


def player_stats(db, user_id):
    rows = db.execute(
        """
        SELECT p.id, p.nickname,
               COUNT(mp.match_id) AS matches,
               COALESCE(SUM(mp.kills), 0)   AS kills,
               COALESCE(SUM(mp.deaths), 0)  AS deaths,
               COALESCE(SUM(mp.assists), 0) AS assists,
               COALESCE(SUM(CASE WHEN (mp.team='A' AND m.score_a > m.score_b)
                                   OR (mp.team='B' AND m.score_b > m.score_a)
                                 THEN 1 ELSE 0 END), 0) AS wins,
               COALESCE(SUM(CASE WHEN (mp.team='A' AND m.score_a < m.score_b)
                                   OR (mp.team='B' AND m.score_b < m.score_a)
                                 THEN 1 ELSE 0 END), 0) AS losses
        FROM players p
        LEFT JOIN match_players mp ON mp.player_id = p.id
        LEFT JOIN matches m        ON m.id = mp.match_id
        WHERE p.user_id = ?
        GROUP BY p.id
        """,
        (user_id,),
    ).fetchall()

    result = []
    for r in rows:
        n, w, k, d = r["matches"], r["wins"], r["kills"], r["deaths"]
        result.append(
            {
                "id": r["id"],
                "nickname": r["nickname"],
                "matches": n,
                "wins": w,
                "losses": r["losses"],
                "draws": n - w - r["losses"],
                "winrate": round(100 * w / n, 1) if n else 0.0,
                "kills": k,
                "deaths": d,
                "assists": r["assists"],
                "kd": round(k / d, 2) if d else float(k),
                "rating": rating(n, w, k, d),
            }
        )
    result.sort(key=lambda p: (-p["rating"], -p["wins"], p["nickname"].lower()))
    return result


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
    db = get_db()
    try:
        cur = db.execute(
            "INSERT INTO players (user_id, nickname, created_at) VALUES (?, ?, ?)",
            (session["user_id"], nickname, now_iso()),
        )
        db.commit()
    except sqlite3.IntegrityError:
        return error("Já existe um jogador com esse nickname.", 409)
    return jsonify({"id": cur.lastrowid, "nickname": nickname}), 201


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


# --------------------------------------------------------------- ranking ----
@app.get("/api/ranking")
@login_required
def ranking():
    stats = player_stats(get_db(), session["user_id"])
    for position, p in enumerate(stats, start=1):
        p["position"] = position
    return jsonify(stats)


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


@app.post("/api/matches")
@login_required
def add_match():
    data = request.get_json(silent=True) or {}
    db = get_db()
    uid = session["user_id"]

    map_name = data.get("map")
    if map_name not in MAPS:
        return error("Mapa inválido.")

    score_a = to_int(data.get("score_a"), 0, 99)
    score_b = to_int(data.get("score_b"), 0, 99)
    if score_a is None or score_b is None:
        return error("Placar inválido (use números de 0 a 99).")

    players = data.get("players")
    if not isinstance(players, list) or not players:
        return error("Selecione os jogadores da partida.")

    seen, cleaned = set(), []
    for item in players:
        if not isinstance(item, dict):
            return error("Dados de jogador inválidos.")
        pid = to_int(item.get("player_id"), 1, 10**9)
        team = item.get("team")
        kills = to_int(item.get("kills", 0), 0, 200)
        deaths = to_int(item.get("deaths", 0), 0, 200)
        assists = to_int(item.get("assists", 0), 0, 200)
        if pid is None or team not in ("A", "B") or None in (kills, deaths, assists):
            return error("Estatísticas inválidas (kills, mortes e assistências de 0 a 200).")
        if pid in seen:
            return error("Jogador repetido na partida.")
        seen.add(pid)
        cleaned.append((pid, team, kills, deaths, assists))

    if not {c[1] for c in cleaned} == {"A", "B"}:
        return error("Cada time precisa ter pelo menos um jogador.")

    # todos os jogadores precisam pertencer ao usuário logado
    marks = ",".join("?" * len(seen))
    owned = db.execute(
        f"SELECT COUNT(*) FROM players WHERE user_id = ? AND id IN ({marks})",
        [uid, *seen],
    ).fetchone()[0]
    if owned != len(seen):
        return error("Jogador inválido.")

    played_at = now_iso()
    date_str = (data.get("date") or "").strip()
    if date_str:
        try:
            played_at = datetime.strptime(date_str, "%Y-%m-%d").strftime("%Y-%m-%d 20:00:00")
        except ValueError:
            return error("Data inválida.")

    cur = db.execute(
        "INSERT INTO matches (user_id, map, score_a, score_b, played_at) VALUES (?, ?, ?, ?, ?)",
        (uid, map_name, score_a, score_b, played_at),
    )
    match_id = cur.lastrowid
    db.executemany(
        "INSERT INTO match_players (match_id, player_id, team, kills, deaths, assists) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        [(match_id, *c) for c in cleaned],
    )
    db.commit()
    return jsonify({"id": match_id}), 201


@app.delete("/api/matches/<int:match_id>")
@login_required
def delete_match(match_id):
    db = get_db()
    cur = db.execute(
        "DELETE FROM matches WHERE id = ? AND user_id = ?", (match_id, session["user_id"])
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
                {"id": i, "nickname": stats[i]["nickname"], "rating": stats[i]["rating"]}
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
