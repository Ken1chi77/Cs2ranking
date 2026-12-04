"""
Cria um usuário de demonstração com jogadores e partidas de exemplo.

    python seed.py

Login: demo / demo123
"""
import random
import sqlite3
from datetime import datetime, timedelta

from werkzeug.security import generate_password_hash

import app as cs2

random.seed(7)

NICKS = ["Pedrin", "Gabs", "Lucão", "Mari", "Thiago", "Duda", "Ryan", "Bia", "Caio", "Fefa"]
# "habilidade" de cada um, só para gerar números realistas
SKILL = [1.35, 1.15, 1.05, 1.0, 0.95, 0.95, 0.85, 0.8, 0.75, 0.65]

db = sqlite3.connect(cs2.DB_PATH)
db.execute("PRAGMA foreign_keys = ON")

if db.execute("SELECT 1 FROM users WHERE username = 'demo'").fetchone():
    print("Usuário demo já existe. Apague data.db para recriar.")
    raise SystemExit

now = datetime.now()
cur = db.execute(
    "INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
    ("demo", generate_password_hash("demo123"), cs2.now_iso()),
)
uid = cur.lastrowid

ids = []
for nick in NICKS:
    c = db.execute(
        "INSERT INTO players (user_id, nickname, created_at) VALUES (?, ?, ?)",
        (uid, nick, cs2.now_iso()),
    )
    ids.append(c.lastrowid)

for day in range(14, 0, -1):
    chosen = random.sample(range(len(ids)), 10)
    team_a, team_b = chosen[:5], chosen[5:]
    strength_a = sum(SKILL[i] for i in team_a)
    strength_b = sum(SKILL[i] for i in team_b)
    p_a = strength_a**4 / (strength_a**4 + strength_b**4)
    a_wins = random.random() < p_a
    loser_rounds = random.randint(4, 12)
    score_a, score_b = (13, loser_rounds) if a_wins else (loser_rounds, 13)
    total_rounds = score_a + score_b
    played = (now - timedelta(days=day)).strftime("%Y-%m-%d 21:00:00")

    m = db.execute(
        "INSERT INTO matches (user_id, map, score_a, score_b, played_at) VALUES (?, ?, ?, ?, ?)",
        (uid, random.choice(cs2.MAPS), score_a, score_b, played),
    )
    for team, members in (("A", team_a), ("B", team_b)):
        for i in members:
            kills = max(0, round(random.gauss(total_rounds * 0.68 * SKILL[i], 2.5)))
            deaths = max(1, round(random.gauss(total_rounds * 0.68 / SKILL[i], 2.5)))
            assists = max(0, round(random.gauss(total_rounds * 0.18, 2)))
            db.execute(
                "INSERT INTO match_players (match_id, player_id, team, kills, deaths, assists) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (m.lastrowid, ids[i], team, kills, deaths, assists),
            )

db.commit()
db.close()
print("Pronto! Login: demo / demo123  (10 jogadores, 14 partidas)")
