/* CS2 Ranking - frontend (JavaScript puro, sem frameworks) */

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

const state = {
  user: null,
  players: [],
  maps: [],
  filters: { map: "", player_id: "" },
  draft: null,      // dados para pré-preencher o formulário de partida (vindo do sorteio/veto)
  veto: null,
  authMode: "login",
};

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ------------------------------------------------------------ utilidades */
async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith("/api/login") && !path.startsWith("/api/me")) {
    showAuth();
    throw new Error("Sessão expirada. Entre novamente.");
  }
  if (!res.ok) throw new Error(data.error || "Erro inesperado.");
  return data;
}

let toastTimer;
function toast(msg, isError = false) {
  const el = $("#toast");
  el.textContent = msg;
  el.className = "toast show" + (isError ? " err" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = "toast"), 3200);
}

const fmtDate = (s) => {
  const [d] = s.split(" ");
  const [y, m, day] = d.split("-");
  return `${day}/${m}/${y}`;
};
const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const fmtNum = (n, digits = 2) => Number(n).toFixed(digits);

async function loadPlayers() {
  state.players = await api("/api/players");
  return state.players;
}

/* ------------------------------------------------------------------ auth */
function showAuth() {
  state.user = null;
  $("#app").classList.add("hidden");
  $("#auth").classList.remove("hidden");
}

function showApp() {
  $("#auth").classList.add("hidden");
  $("#app").classList.remove("hidden");
  $("#username").textContent = state.user;
  route();
}

$$("#auth-tabs .tab").forEach((tab) =>
  tab.addEventListener("click", () => {
    state.authMode = tab.dataset.mode;
    $$("#auth-tabs .tab").forEach((t) => t.classList.toggle("active", t === tab));
    $("#auth-submit").textContent = state.authMode === "login" ? "Entrar" : "Criar conta";
    $("#auth-error").textContent = "";
  })
);

$("#auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  const body = { username: form.get("username"), password: form.get("password") };
  try {
    const data = await api(state.authMode === "login" ? "/api/login" : "/api/register", { method: "POST", body });
    state.user = data.username;
    e.target.reset();
    $("#auth-error").textContent = "";
    showApp();
  } catch (err) {
    $("#auth-error").textContent = err.message;
  }
});

$("#logout").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" }).catch(() => {});
  location.hash = "";
  showAuth();
});

/* ---------------------------------------------------------------- router */
const views = { ranking: viewRanking, matches: viewMatches, teams: viewTeams, veto: viewVeto, players: viewPlayers };

function route() {
  const name = location.hash.replace("#", "") in views ? location.hash.replace("#", "") : "ranking";
  $$("#nav .tab").forEach((t) => t.classList.toggle("active", t.dataset.view === name));
  Promise.resolve(views[name]()).catch((err) => toast(err.message, true));
}
window.addEventListener("hashchange", () => state.user && route());
$$("#nav .tab").forEach((t) => t.addEventListener("click", () => (location.hash = t.dataset.view)));

const view = () => $("#view");

/* --------------------------------------------------------------- ranking */
async function viewRanking() {
  const rows = await api("/api/ranking");
  const body = rows.length
    ? `<div class="card table-wrap"><table>
        <thead><tr>
          <th>#</th><th class="left">Jogador</th><th>Nota</th><th>Partidas</th><th>V</th><th>D</th>
          <th>Vitórias %</th><th>K/D</th><th>Kills</th><th>Mortes</th><th>Assist.</th>
        </tr></thead><tbody>
        ${rows.map((p) => `
          <tr>
            <td class="pos ${p.position <= 3 ? "p" + p.position : ""}">${p.position}</td>
            <td class="left nick">${esc(p.nickname)}</td>
            <td><span class="rating">${fmtNum(p.rating, 1)}</span></td>
            <td>${p.matches}</td>
            <td class="good">${p.wins}</td>
            <td class="bad">${p.losses}</td>
            <td>${p.matches ? fmtNum(p.winrate, 0) + "%" : "–"}<span class="bar"><i style="width:${p.winrate}%"></i></span></td>
            <td class="${p.kd >= 1 ? "good" : p.matches ? "bad" : ""}">${p.matches ? fmtNum(p.kd) : "–"}</td>
            <td>${p.kills}</td><td>${p.deaths}</td><td>${p.assists}</td>
          </tr>`).join("")}
        </tbody></table></div>
        <p class="muted" style="margin-top:14px;font-size:13px">
          <strong>Nota</strong> (0–100) = 50% taxa de vitórias + 50% K/D (máx. 2.0). Com poucas partidas a nota fica
          mais perto de 50 e vai se ajustando conforme o jogador joga mais.
        </p>`
    : `<div class="card empty"><strong>Nenhum jogador ainda</strong>
        Cadastre os jogadores do grupo na aba <a href="#players" style="color:var(--accent)">Jogadores</a> e registre a primeira partida.</div>`;

  view().innerHTML = `
    <div class="page-head"><div><h2>Ranking</h2><p class="muted">Classificação geral do grupo, atualizada a cada partida.</p></div></div>
    ${body}`;
}

/* ------------------------------------------------------------- jogadores */
async function viewPlayers() {
  await loadPlayers();
  view().innerHTML = `
    <div class="page-head"><div><h2>Jogadores</h2><p class="muted">Cadastre os amigos que jogam com você.</p></div></div>
    <div class="card">
      <form id="player-form" class="filters" style="margin:0">
        <label>Nickname
          <input name="nickname" required minlength="2" maxlength="20" placeholder="Ex.: s1mple">
        </label>
        <button class="btn primary" type="submit">Adicionar jogador</button>
      </form>
    </div>
    <div class="card table-wrap" style="padding:8px 12px">
      ${state.players.length ? `<table>
        <thead><tr><th class="left">Jogador</th><th>Partidas</th><th>Nota</th><th></th></tr></thead><tbody>
        ${state.players.map((p) => `
          <tr>
            <td class="left nick">${esc(p.nickname)}</td>
            <td>${p.matches}</td>
            <td><span class="rating">${fmtNum(p.rating, 1)}</span></td>
            <td><button class="btn danger small" data-del="${p.id}" data-nick="${esc(p.nickname)}">Remover</button></td>
          </tr>`).join("")}
        </tbody></table>` : `<div class="empty"><strong>Sem jogadores</strong>Adicione pelo menos 2 para registrar uma partida.</div>`}
    </div>`;

  $("#player-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/players", { method: "POST", body: { nickname: new FormData(e.target).get("nickname") } });
      toast("Jogador adicionado!");
      viewPlayers();
    } catch (err) { toast(err.message, true); }
  });

  $$("[data-del]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      if (!confirm(`Remover ${btn.dataset.nick}?`)) return;
      try {
        await api(`/api/players/${btn.dataset.del}`, { method: "DELETE" });
        toast("Jogador removido.");
        viewPlayers();
      } catch (err) { toast(err.message, true); }
    })
  );
}

/* --------------------------------------------------------------- partidas */
function matchCard(m) {
  const aWins = m.score_a > m.score_b, bWins = m.score_b > m.score_a;
  const team = (t) => `
    <table><thead><tr><th>Jogador</th><th>K</th><th>D</th><th>A</th></tr></thead><tbody>
      ${m.players.filter((p) => p.team === t).map((p) => `
        <tr><td class="nick">${esc(p.nickname)}</td><td>${p.kills}</td><td>${p.deaths}</td><td>${p.assists}</td></tr>`).join("")}
    </tbody></table>`;
  return `
    <article class="match">
      <div class="match-head">
        <span class="map-tag">${esc(m.map)}</span>
        <span class="score"><span class="a">${m.score_a}</span><span class="sep">x</span><span class="b">${m.score_b}</span></span>
        ${aWins ? '<span class="winner-tag">Vitória do Time A</span>' : bWins ? '<span class="winner-tag">Vitória do Time B</span>' : '<span class="muted">Empate</span>'}
        <span class="date muted">${fmtDate(m.played_at)}</span>
        <button class="btn danger small" data-del-match="${m.id}">Apagar</button>
      </div>
      <div class="match-teams">
        <div><div class="team-title a">Time A</div>${team("A")}</div>
        <div><div class="team-title b">Time B</div>${team("B")}</div>
      </div>
    </article>`;
}

function matchForm() {
  const d = state.draft || {};
  const teamOf = (id) => (d.A?.includes(id) ? "A" : d.B?.includes(id) ? "B" : "");
  return `
    <form id="match-form" class="card">
      <h3 style="margin-bottom:14px">Registrar partida</h3>
      <div class="form-grid">
        <label>Mapa
          <select name="map">${state.maps.map((m) => `<option ${m === d.map ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>
        </label>
        <label>Rounds do Time A <input name="score_a" type="number" min="0" max="99" value="13" required></label>
        <label>Rounds do Time B <input name="score_b" type="number" min="0" max="99" value="0" required></label>
        <label>Data <input name="date" type="date" value="${today()}" max="${today()}" required></label>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th class="left">Jogador</th><th class="left">Time</th><th>Kills</th><th>Mortes</th><th>Assist.</th></tr></thead>
        <tbody>
        ${state.players.map((p) => {
          const t = teamOf(p.id);
          return `<tr class="player-row ${t ? "" : "off"}" data-id="${p.id}">
            <td class="left nick">${esc(p.nickname)}</td>
            <td class="left"><select class="team">
              <option value="" ${t === "" ? "selected" : ""}>— fora —</option>
              <option value="A" ${t === "A" ? "selected" : ""}>Time A</option>
              <option value="B" ${t === "B" ? "selected" : ""}>Time B</option>
            </select></td>
            <td><input class="stat" data-f="kills" type="number" min="0" max="200" value="0"></td>
            <td><input class="stat" data-f="deaths" type="number" min="0" max="200" value="0"></td>
            <td><input class="stat" data-f="assists" type="number" min="0" max="200" value="0"></td>
          </tr>`;
        }).join("")}
        </tbody></table></div>
      <div class="form-actions">
        <button class="btn primary" type="submit">Salvar partida</button>
        <button class="btn ghost" type="button" id="cancel-match">Cancelar</button>
      </div>
    </form>`;
}

async function viewMatches() {
  const [players, maps] = await Promise.all([loadPlayers(), state.maps.length ? state.maps : api("/api/maps")]);
  state.maps = maps;

  const q = new URLSearchParams();
  if (state.filters.map) q.set("map", state.filters.map);
  if (state.filters.player_id) q.set("player_id", state.filters.player_id);
  const matches = await api("/api/matches?" + q);

  const formOpen = !!state.draft;
  view().innerHTML = `
    <div class="page-head">
      <div><h2>Partidas</h2><p class="muted">Histórico completo e registro de novos jogos.</p></div>
      <button class="btn primary" id="new-match" ${players.length < 2 ? "disabled" : ""}>+ Nova partida</button>
    </div>
    ${players.length < 2 ? `<p class="muted">Cadastre pelo menos 2 jogadores na aba Jogadores para registrar partidas.</p>` : ""}
    <div id="form-slot">${formOpen ? matchForm() : ""}</div>
    <div class="filters" style="margin-top:20px">
      <label>Mapa
        <select id="f-map"><option value="">Todos</option>${state.maps.map((m) => `<option ${m === state.filters.map ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>
      </label>
      <label>Jogador
        <select id="f-player"><option value="">Todos</option>${players.map((p) => `<option value="${p.id}" ${String(p.id) === String(state.filters.player_id) ? "selected" : ""}>${esc(p.nickname)}</option>`).join("")}</select>
      </label>
      <span class="muted">${matches.length} partida(s)</span>
    </div>
    ${matches.length ? matches.map(matchCard).join("") : `<div class="card empty"><strong>Nenhuma partida encontrada</strong>Registre a primeira partida do grupo.</div>`}`;

  $("#new-match").addEventListener("click", () => {
    $("#form-slot").innerHTML = matchForm();
    bindMatchForm();
    $("#match-form").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("#f-map").addEventListener("change", (e) => { state.filters.map = e.target.value; viewMatches(); });
  $("#f-player").addEventListener("change", (e) => { state.filters.player_id = e.target.value; viewMatches(); });
  $$("[data-del-match]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      if (!confirm("Apagar esta partida? O ranking será recalculado.")) return;
      try {
        await api(`/api/matches/${btn.dataset.delMatch}`, { method: "DELETE" });
        toast("Partida apagada.");
        viewMatches();
      } catch (err) { toast(err.message, true); }
    })
  );
  if (formOpen) bindMatchForm();
}

function bindMatchForm() {
  const form = $("#match-form");
  if (!form) return;
  $$(".player-row .team", form).forEach((sel) =>
    sel.addEventListener("change", () => sel.closest("tr").classList.toggle("off", !sel.value))
  );
  $("#cancel-match").addEventListener("click", () => { state.draft = null; $("#form-slot").innerHTML = ""; });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const players = $$(".player-row", form)
      .filter((tr) => $(".team", tr).value)
      .map((tr) => ({
        player_id: Number(tr.dataset.id),
        team: $(".team", tr).value,
        kills: Number($('[data-f="kills"]', tr).value),
        deaths: Number($('[data-f="deaths"]', tr).value),
        assists: Number($('[data-f="assists"]', tr).value),
      }));
    try {
      await api("/api/matches", {
        method: "POST",
        body: { map: fd.get("map"), score_a: fd.get("score_a"), score_b: fd.get("score_b"), date: fd.get("date"), players },
      });
      state.draft = null;
      toast("Partida salva! Ranking atualizado.");
      viewMatches();
    } catch (err) { toast(err.message, true); }
  });
}

/* ------------------------------------------------------- sorteio de times */
async function viewTeams() {
  const players = await loadPlayers();
  view().innerHTML = `
    <div class="page-head"><div>
      <h2>Sortear times</h2>
      <p class="muted">Escolha quem vai jogar (quantidade par, até 10). O sistema monta dois times equilibrados pela nota de cada um.</p>
    </div></div>
    <div class="card">
      ${players.length >= 2 ? `
        <div class="pick-grid">
          ${players.map((p) => `
            <label class="pick"><input type="checkbox" value="${p.id}"> ${esc(p.nickname)}<span class="r">${fmtNum(p.rating, 1)}</span></label>`).join("")}
        </div>
        <div class="form-actions" style="margin-top:0">
          <button class="btn primary" id="draw">Sortear times</button>
          <span class="muted" id="pick-count">0 selecionados</span>
        </div>` : `<div class="empty"><strong>Poucos jogadores</strong>Cadastre pelo menos 2 jogadores na aba Jogadores.</div>`}
    </div>
    <div id="teams-result"></div>`;

  if (players.length < 2) return;
  const boxes = $$('.pick input');
  const update = () => ($("#pick-count").textContent = `${boxes.filter((b) => b.checked).length} selecionados`);
  boxes.forEach((b) => b.addEventListener("change", update));

  $("#draw").addEventListener("click", async () => {
    const ids = boxes.filter((b) => b.checked).map((b) => Number(b.value));
    try {
      const r = await api("/api/balance", { method: "POST", body: { player_ids: ids } });
      renderTeams(r);
    } catch (err) { toast(err.message, true); }
  });
}

function renderTeams(r) {
  const card = (key, label, t) => `
    <div class="team-card ${key}">
      <h3 class="${key}">${label}</h3>
      <ul>${t.players.map((p) => `<li><span class="nick">${esc(p.nickname)}</span><span class="muted">${fmtNum(p.rating, 1)}</span></li>`).join("")}</ul>
      <div class="team-total">Nota total: ${fmtNum(t.total, 1)}</div>
    </div>`;
  $("#teams-result").innerHTML = `
    <div class="teams-out">${card("a", "Time A (CT)", r.team_a)}${card("b", "Time B (TR)", r.team_b)}</div>
    <p class="diff">Diferença entre os times: <strong>${fmtNum(r.difference, 1)}</strong> pontos de nota</p>
    <div class="form-actions" style="justify-content:center">
      <button class="btn" id="redraw">Sortear de novo</button>
      <button class="btn primary" id="use-teams">Registrar partida com esses times</button>
    </div>`;
  $("#redraw").addEventListener("click", () => $("#draw").click());
  $("#use-teams").addEventListener("click", () => {
    state.draft = { A: r.team_a.players.map((p) => p.id), B: r.team_b.players.map((p) => p.id) };
    location.hash = "matches";
  });
}

/* ---------------------------------------------------------- veto de mapas */
const MAP_COLORS = {
  Mirage: ["#c79a55", "#7a4f2a"], Inferno: ["#d0703a", "#6b2c1d"], Nuke: ["#5b8fb3", "#233a4d"],
  Ancient: ["#4f9a6a", "#1d3f2b"], Anubis: ["#d8b04a", "#6a4a1c"], Dust2: ["#d9b877", "#8a6a3a"],
  Overpass: ["#6a9a8a", "#2a4a52"],
};

function newVeto(prev = {}) {
  return { teamA: prev.teamA || "Time A", teamB: prev.teamB || "Time B", bans: [] };
}

function vetoTurn(v) { return v.bans.length % 2 === 0 ? "A" : "B"; }
function vetoRemaining(v) { return state.maps.filter((m) => !v.bans.some((b) => b.map === m)); }

async function viewVeto() {
  if (!state.maps.length) state.maps = await api("/api/maps");
  if (!state.veto) state.veto = newVeto();
  renderVeto();
}

function renderVeto() {
  const v = state.veto;
  const remaining = vetoRemaining(v);
  const done = remaining.length === 1;
  const turn = vetoTurn(v);
  const name = (t) => esc(t === "A" ? v.teamA : v.teamB);

  view().innerHTML = `
    <div class="page-head"><div>
      <h2>Veto de mapas</h2>
      <p class="muted">Formato melhor de 1: os times se alternam banindo mapas até sobrar um.</p>
    </div></div>
    <div class="veto-top">
      <label>Nome do Time A <input id="v-a" value="${esc(v.teamA)}" maxlength="20"></label>
      <label>Nome do Time B <input id="v-b" value="${esc(v.teamB)}" maxlength="20"></label>
      <button class="btn" id="v-reset">Reiniciar veto</button>
    </div>
    <div class="veto-status">${
      done ? `Mapa escolhido: <span style="color:var(--good)">${esc(remaining[0])}</span>`
           : `Vez de <span class="${turn.toLowerCase()}">${name(turn)}</span> — banir um mapa`}</div>
    <div class="maps">
      ${state.maps.map((m) => {
        const ban = v.bans.find((b) => b.map === m);
        const picked = done && remaining[0] === m;
        const [c1, c2] = MAP_COLORS[m] || ["#556", "#223"];
        return `<button class="map-card ${ban ? "banned" : ""} ${picked ? "picked" : ""}" data-map="${esc(m)}"
                  style="--c1:${c1};--c2:${c2}" ${ban || done ? "disabled" : ""}>
                  <span>${esc(m)}</span>
                  ${ban ? `<span class="ban-x">BANIDO · ${name(ban.team)}</span>` : picked ? `<span class="ban-x">JOGAR AQUI</span>` : ""}
                </button>`;
      }).join("")}
    </div>
    ${v.bans.length ? `<ol class="veto-log">${v.bans.map((b) => `<li class="${b.team.toLowerCase()}"><b>${name(b.team)}</b> baniu ${esc(b.map)}</li>`).join("")}</ol>` : ""}
    ${done ? `<div class="form-actions"><button class="btn primary" id="v-use">Registrar partida neste mapa</button></div>` : ""}`;

  $("#v-a").addEventListener("change", (e) => { v.teamA = e.target.value.trim() || "Time A"; renderVeto(); });
  $("#v-b").addEventListener("change", (e) => { v.teamB = e.target.value.trim() || "Time B"; renderVeto(); });
  $("#v-reset").addEventListener("click", () => { state.veto = newVeto(v); renderVeto(); });
  $$(".map-card").forEach((card) =>
    card.addEventListener("click", () => {
      v.bans.push({ map: card.dataset.map, team: vetoTurn(v) });
      renderVeto();
    })
  );
  const use = $("#v-use");
  if (use) use.addEventListener("click", () => { state.draft = { map: remaining[0] }; location.hash = "matches"; });
}

/* ------------------------------------------------------------------ início */
(async function init() {
  try {
    const me = await api("/api/me");
    state.user = me.username;
    showApp();
  } catch {
    showAuth();
  }
})();
