/* CS2 Ranking - frontend (JavaScript puro, sem frameworks) */

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

const state = {
  user: null,
  players: [],
  maps: [],
  filters: { map: "", player_id: "" },
  season: "",       // "" = temporada atual, "all" = geral, ou o id de uma temporada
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

/* -------------------------------------------------------------- diálogos */
// janela pequena e reutilizável; devolve uma Promise com o valor passado a finish()
function dialog(html, setup) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const el = document.createElement("div");
    el.className = "modal-backdrop dlg-backdrop";
    el.innerHTML = `<div class="modal dlg" role="dialog" aria-modal="true">${html}</div>`;
    document.body.appendChild(el);
    document.body.style.overflow = "hidden";
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      el.classList.remove("in"); el.classList.add("out");
      const remove = () => {
        el.remove();
        if (!$("#player-modal") && !$(".dlg-backdrop")) document.body.style.overflow = "";
        if (prev && prev.isConnected) prev.focus({ preventScroll: true });
        resolve(value);
      };
      REDUCED_MOTION ? remove() : setTimeout(remove, 200);
    };
    el.addEventListener("click", (e) => { if (e.target === el) finish(null); });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.stopPropagation(); finish(null); return; }
      if (e.key !== "Tab") return;
      const items = $$("button, input, a[href]", el).filter((x) => !x.disabled);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    setup(el, finish);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("in")));
  });
}

// "Tem certeza?" com visual do sistema (no lugar do confirm() do navegador)
function confirmDialog({ title, message, ok = "Confirmar", danger = false }) {
  return dialog(`
    <h3 class="dlg-title">${esc(title)}</h3>
    <p class="dlg-text">${esc(message)}</p>
    <div class="dlg-actions">
      <button type="button" class="btn ghost" data-act="no">Cancelar</button>
      <button type="button" class="btn ${danger ? "danger-solid" : "primary"}" data-act="yes">${esc(ok)}</button>
    </div>`, (el, finish) => {
    $('[data-act="no"]', el).addEventListener("click", () => finish(false));
    $('[data-act="yes"]', el).addEventListener("click", () => finish(true));
    $('[data-act="no"]', el).focus();
  }).then((v) => v === true);
}

// editar nickname e SteamID64 de um jogador; devolve true se salvou
function playerDialog(p) {
  return dialog(`
    <h3 class="dlg-title">Editar jogador</h3>
    <form class="dlg-form">
      <label>Nickname
        <input name="nickname" required minlength="2" maxlength="20" value="${esc(p.nickname)}">
      </label>
      <label>SteamID64 <span class="muted">(opcional, para o Leetify)</span>
        <input name="steam_id" maxlength="17" pattern="7656[0-9]{13}" placeholder="76561198..." value="${esc(p.steam_id || "")}">
      </label>
      <p class="form-error" role="alert"></p>
      <div class="dlg-actions">
        <button type="button" class="btn ghost" data-act="no">Cancelar</button>
        <button type="submit" class="btn primary">Salvar</button>
      </div>
    </form>`, (el, finish) => {
    const form = $("form", el), err = $(".form-error", el);
    $('[data-act="no"]', el).addEventListener("click", () => finish(false));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $('[type="submit"]', form);
      btn.disabled = true; err.textContent = "";
      try {
        await api(`/api/players/${p.id}`, { method: "PUT", body: { nickname: form.nickname.value, steam_id: form.steam_id.value } });
        finish(true);
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    });
    form.nickname.focus(); form.nickname.select();
  }).then((v) => v === true);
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
const views = { ranking: viewRanking, matches: viewMatches, teams: viewTeams, veto: viewVeto, players: viewPlayers, leetify: viewLeetify };

let enterToken = 0;
function route() {
  const name = location.hash.replace("#", "") in views ? location.hash.replace("#", "") : "ranking";
  $$("#nav .tab").forEach((t) => t.classList.toggle("active", t.dataset.view === name));
  // o atributo liga as animações de entrada só durante a troca de tela; depois sai,
  // para que ações dentro da tela (banir mapa, filtrar...) não repitam a animação
  const token = ++enterToken;
  view().dataset.enter = "1";
  Promise.resolve(views[name]())
    .catch((err) => toast(err.message, true))
    .finally(() => setTimeout(() => { if (token === enterToken) delete view().dataset.enter; }, 900));
}
window.addEventListener("hashchange", () => state.user && route());
$$("#nav .tab").forEach((t) => t.addEventListener("click", () => (location.hash = t.dataset.view)));

const view = () => $("#view");

/* --------------------------------------------------------------- ranking */
const medal = ["", "🥇", "🥈", "🥉"];
const ratingClass = (r) => (r >= 55 ? "hi" : r >= 45 ? "mid" : "lo");

function podiumHtml(podium) {
  if (!podium.length) return '<span class="muted">Sem partidas nessa temporada.</span>';
  return podium
    .map((p) => `<span class="podium-item">${medal[p.position]} <b>${esc(p.nickname)}</b> <span class="muted">${fmtNum(p.rating, 1)}</span></span>`)
    .join("");
}

async function viewRanking() {
  const seasons = await api("/api/seasons");
  const active = seasons.find((s) => s.active);
  // se a temporada escolhida não existe mais, volta para a atual
  if (state.season !== "" && state.season !== "all" && !seasons.some((s) => String(s.id) === String(state.season))) state.season = "";
  const selected = state.season === "" ? active : state.season === "all" ? null : seasons.find((s) => String(s.id) === String(state.season));

  const rows = await api("/api/ranking" + (state.season ? "?season=" + state.season : ""));
  state.ranking = rows;
  state.leetify = null;
  const played = rows.filter((p) => p.matches > 0);
  const title = selected ? selected.name : "Geral (todas as temporadas)";
  const closed = selected && !selected.active;

  const options = [
    `<option value="" ${state.season === "" ? "selected" : ""}>${esc(active.name)} (atual)</option>`,
    ...seasons.filter((s) => !s.active).map((s) => `<option value="${s.id}" ${String(state.season) === String(s.id) ? "selected" : ""}>${esc(s.name)}</option>`),
    `<option value="all" ${state.season === "all" ? "selected" : ""}>Geral (todas)</option>`,
  ].join("");

  const body = rows.length
    ? `<div class="card table-wrap"><table class="rk-table">
        <thead><tr>
          <th>#</th><th class="left">Jogador</th><th>Nota</th><th>Partidas</th><th>V</th><th>D</th>
          <th>Vitórias %</th><th>K/D</th><th>Kills</th><th>Mortes</th><th>Assist.</th>
          <th>Sequência</th><th>Melhor mapa</th><th class="lt-col hidden" title="Leetify Rating · Premier">Leetify</th>
        </tr></thead><tbody>
        ${rows.map((p, i) => `
          <tr class="rk-row ${p.position <= 3 && p.matches ? "top" + p.position : ""}" style="--i:${i}">
            <td class="pos ${p.position <= 3 && p.matches ? "p" + p.position : ""}">${p.position}</td>
            <td class="left nick"><a href="#" class="plink" data-pid="${p.id}">${esc(p.nickname)}</a></td>
            <td><span class="rating ${ratingClass(p.rating)}">${fmtNum(p.rating, 1)}</span></td>
            <td>${p.matches}</td>
            <td class="good">${p.wins}</td>
            <td class="bad">${p.losses}</td>
            <td>${p.matches ? fmtNum(p.winrate, 0) + "%" : "–"}<span class="bar"><i style="width:${p.winrate}%"></i></span></td>
            <td class="${p.kd >= 1 ? "good" : p.matches ? "bad" : ""}">${p.matches ? fmtNum(p.kd) : "–"}</td>
            <td>${p.kills}</td><td>${p.deaths}</td><td>${p.assists}</td>
            <td title="Melhor sequência: ${p.best_streak}">${p.matches ? p.streak + "V" : "–"}</td>
            <td>${p.best_map ? `${esc(p.best_map)} <span class="muted">${p.best_map_winrate}%</span>` : "–"}</td>
            <td class="lt-col hidden lt" data-pid="${p.id}" data-steam="${p.steam_id ? 1 : 0}">–</td>
          </tr>`).join("")}
        </tbody></table></div>
        <p class="muted" style="margin-top:14px;font-size:13px">
          <strong>Nota</strong> (0–100) = 50% taxa de vitórias + 50% K/D (máx. 2.0). Com poucas partidas a nota fica
          mais perto de 50 e vai se ajustando conforme o jogador joga mais.
          <strong>Sequência</strong> = vitórias seguidas até agora. <strong>Melhor mapa</strong> = maior % de vitórias (mínimo 2 jogos no mapa).
        </p>
        <p class="lt-credit hidden"><a href="https://leetify.com" target="_blank" rel="noopener">Data Provided by Leetify</a></p>`
    : `<div class="card empty"><strong>Nenhum jogador ainda</strong>
        Cadastre os jogadores do grupo na aba <a href="#players" style="color:var(--accent)">Jogadores</a> e registre a primeira partida.</div>`;

  const history = seasons.filter((s) => !s.active);

  view().innerHTML = `
    <div class="page-head">
      <div><h2>Ranking</h2><p class="muted">${esc(title)}${selected ? ` · ${selected.matches} partida(s)` : ""}</p></div>
      <div class="season-bar">
        <label>Temporada <select id="season-select">${options}</select></label>
        <button class="btn" id="new-season">Nova temporada</button>
      </div>
    </div>
    ${closed ? `<div class="card season-banner"><span class="muted">Temporada encerrada — pódio:</span> ${podiumHtml(selected.podium)}</div>` : ""}
    ${selected && selected.active && !played.length ? `<p class="muted">Temporada nova e ainda sem partidas. Todo mundo começa com nota 50.</p>` : ""}
    ${body}
    ${history.length ? `<h3 style="margin:28px 0 12px">Hall da fama</h3>
      <div class="card table-wrap" style="padding:8px 12px"><table>
        <thead><tr><th class="left">Temporada</th><th>Partidas</th><th class="left">Pódio</th></tr></thead><tbody>
        ${history.map((s) => `<tr><td class="left nick">${esc(s.name)}</td><td>${s.matches}</td><td class="left">${podiumHtml(s.podium)}</td></tr>`).join("")}
        </tbody></table></div>` : ""}`;

  $$(".plink").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); openPlayer(a.dataset.pid); }));
  loadLeetify();
  $("#season-select").addEventListener("change", (e) => { state.season = e.target.value; viewRanking().catch((err) => toast(err.message, true)); });
  $("#new-season").addEventListener("click", async () => {
    const name = prompt(
      `Encerrar "${active.name}" e começar uma nova temporada?\nO pódio atual fica salvo no Hall da fama e as partidas continuam no histórico.\n\nNome da nova temporada (deixe vazio para o automático):`,
      ""
    );
    if (name === null) return;
    try {
      const created = await api("/api/seasons", { method: "POST", body: { name } });
      state.season = "";
      toast(`${created.name} começou!`);
      viewRanking();
    } catch (err) { toast(err.message, true); }
  });
}

/* ---------------------------------------------------------------- leetify */
// Mostra os números exatamente como a API do Leetify devolve (sem recalcular nem renomear).
const ltNum = (v, d = 1) => (v == null ? "–" : Number(v).toFixed(d));

// o que mostrar para cada motivo de falha do Leetify
const LT_MSG = {
  not_found: "O Leetify não encontrou este perfil. Confira o SteamID64 e se o jogador já entrou em leetify.com com a Steam (o perfil precisa ser público e ter partidas processadas).",
  invalid_key: "O Leetify recusou a chave de API. Confira a LEETIFY_KEY no arquivo .env e reinicie o servidor.",
  rate_limited: "O Leetify limitou as consultas por excesso de pedidos. Aguarde alguns minutos e tente de novo.",
  error: "Não foi possível falar com o Leetify agora (sem internet ou serviço fora do ar). Tente de novo em alguns minutos.",
};
const ltMsg = (status) => LT_MSG[status] || LT_MSG.error;
const LT_SHORT = { not_found: "sem dados", invalid_key: "chave inválida", rate_limited: "limite de uso", error: "indisponível" };

async function loadLeetify() {
  let data;
  try { data = await api("/api/leetify"); } catch { return; }
  state.leetify = data;
  if (!data.enabled) return;
  $$(".lt-col").forEach((el) => el.classList.remove("hidden"));
  $$(".lt-credit").forEach((el) => el.classList.remove("hidden"));
  $$("td.lt").forEach((td) => {
    const d = data.players[td.dataset.pid];
    if (!d) { td.innerHTML = '<span class="muted" title="Cadastre o SteamID64 na aba Jogadores">sem Steam ID</span>'; return; }
    if (d.status !== "ok") { td.innerHTML = `<span class="muted" title="${esc(ltMsg(d.status))}">${LT_SHORT[d.status] || LT_SHORT.error}</span>`; return; }
    const lr = d.leetify == null ? null : (Math.abs(d.leetify) <= 1.5 ? d.leetify * 100 : d.leetify);
    td.innerHTML = lr == null ? `<span class="muted">–</span>`
      : `<b class="${lr >= 0 ? "good" : "bad"}">${lr > 0 ? "+" : ""}${lr.toFixed(2)}</b>${d.premier != null ? ` <span class="muted">· ${Number(d.premier).toLocaleString("en-US")}</span>` : ""}`;
  });
}

/* ------------------------------------------------------ janela do jogador */
const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const RING_LENGTH = 2 * Math.PI * 52; // circunferência do anel da nota (raio 52)

// cores das faixas do Premier
const PREMIER_TIERS = [
  [30000, "#f5c94c"], [25000, "#ef5350"], [20000, "#e45bd2"],
  [15000, "#9b6bff"], [10000, "#4b8bf5"], [5000, "#7fb7e6"], [0, "#9aa6b6"],
];
const premierColor = (r) => PREMIER_TIERS.find(([min]) => r >= min)[1];

const tile = (label, value, cls = "") =>
  `<div class="tile"><span class="tile-label">${label}</span><b class="tile-value ${cls}">${value}</b></div>`;

// barra do Leetify: o número é o que a API devolve; a barra é só visual (escala 0-100)
const meter = (label, v, shown, pctOverride) => {
  if (v == null) return "";
  const pct = Math.max(0, Math.min(100, pctOverride != null ? pctOverride : Number(v)));
  return `<div class="meter">
    <div class="meter-top"><span>${label}</span><b>${shown != null ? shown : ltNum(v)}</b></div>
    <div class="meter-track"><i style="--w:${pct}%"></i></div>
  </div>`;
};

function leetifyBlock(d) {
  if (!d) return `<p class="pm-note">Cadastre o SteamID64 deste jogador na aba Jogadores para ver os dados do Leetify.</p>`;
  if (d.status !== "ok") return `<p class="pm-note lt-problem">${esc(ltMsg(d.status))}</p>`;

  const faceit = d.faceit != null || d.faceit_elo != null
    ? `<span class="chip"><i style="background:#ff5500"></i>Faceit ${d.faceit != null ? "nível " + esc(d.faceit) : ""}${d.faceit_elo != null ? " · " + esc(d.faceit_elo) + " elo" : ""}</span>`
    : "";
  const premier = d.premier != null
    ? `<div class="premier" style="--pc:${premierColor(Number(d.premier))}"><span>Premier</span><b>${Number(d.premier).toLocaleString("en-US")}</b></div>`
    : `<div class="premier none"><span>Premier</span><b>–</b></div>`;

  return `
    <div class="pm-lt-top">${premier}${faceit}</div>
    <div class="meters own" id="lt-stats"><p class="pm-note">Carregando partidas do Leetify…</p></div>
    ${d.total_matches != null ? `<p class="pm-foot">Baseado em ${esc(d.total_matches)} partidas no Leetify</p>` : ""}
    <p class="lt-credit-modal"><a href="https://leetify.com" target="_blank" rel="noopener">Data Provided by Leetify</a><span>·</span><a class="lt-link" href="${esc(d.url)}" target="_blank" rel="noopener">View on Leetify</a></p>`;
}

// K/D médio, kills totais e rating médio vindos das últimas partidas do Leetify
async function loadLeetifyMatches(pid, root) {
  const box = $("#lt-stats", root);
  if (!box) return;
  let r;
  try { r = await api(`/api/leetify/${pid}/matches`); } catch { r = null; }
  if (!box.isConnected) return r; // a janela foi fechada ou trocada
  if (!r || r.status !== "ok" || !r.n) {
    const why = !r ? ltMsg("error") : r.status !== "ok" ? ltMsg(r.status) : "O Leetify não tem partidas recentes deste jogador.";
    box.innerHTML = `<p class="pm-note lt-problem">${esc(why)}</p>`;
    return r;
  }
  const sign = (v) => (v > 0 ? "+" : "") + fmtNum(v, 2);
  const pct = (v, lo, hi) => Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
  const hasStats = r.n_stats > 0;
  box.innerHTML = [
    hasStats ? meter("K/D médio", r.avg_kd, fmtNum(r.avg_kd), pct(r.avg_kd, 0, 2)) : "",
    hasStats ? meter("Kills totais", r.total_kills, r.total_kills, pct(r.total_kills / r.n_stats, 0, 30)) : "",
    r.avg_rating != null ? meter("Rating médio", r.avg_rating, sign(r.avg_rating), pct(r.avg_rating, -10, 10)) : "",
    hasStats ? "" : `<p class="pm-note lt-problem">O Leetify devolveu a lista de partidas, mas não os detalhes (kills e mortes). Tente de novo mais tarde.</p>`,
    `<p class="pm-foot">Média das últimas ${r.n} partidas no Leetify${hasStats && r.n_stats < r.n ? ` (kills e K/D de ${r.n_stats})` : ""}</p>`,
  ].join("");
  box.classList.add("pend"); // barras começam vazias e enchem no frame seguinte
  requestAnimationFrame(() => requestAnimationFrame(() => box.classList.remove("pend")));
  return r;
}

// alterna o topo da janela entre "Nosso grupo" e "Leetify"
function wireModeSwitch(el, groupHero, pending, d) {
  const sw = $(".mode-switch", el), hero = $("#pm-hero", el);
  if (!sw) return;
  let mode = "group";
  const show = (h) => {
    hero.innerHTML = heroHTML(h);
    const v = $("#ring-value", hero);
    requestAnimationFrame(() => requestAnimationFrame(() => { hero.classList.add("go"); countUp(v, Number(v.dataset.to)); }));
    hero.classList.remove("go");
  };
  sw.addEventListener("click", async (e) => {
    const b = e.target.closest("button[data-mode]");
    if (!b || b.dataset.mode === mode) return;
    mode = b.dataset.mode;
    $$("button", sw).forEach((x) => { const on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-selected", on); });
    document.querySelectorAll("#pm-lt-chip").forEach((c) => c.remove());
    $("#pm-group", el)?.classList.toggle("is-off", mode !== "group");
    $("#pm-chart", el)?.classList.toggle("is-off", mode !== "group");
    // avisos e etiquetas que falam do grupo não aparecem na aba Leetify
    $("#pm-empty", el)?.classList.toggle("is-off", mode !== "group");
    $("#pm-gchips", el)?.classList.toggle("is-off", mode !== "group");
    $("#pm-lt", el)?.classList.toggle("is-off", mode !== "leetify");
    if (mode === "group") return show(groupHero);
    hero.classList.add("loading");
    const r = await pending;
    hero.classList.remove("loading");
    if (mode !== "leetify" || !el.isConnected) return;
    if (!r || r.status !== "ok" || r.note == null) {
      const why = !r ? ltMsg("error") : r.status !== "ok" ? ltMsg(r.status) : "O Leetify não devolveu kills e mortes das partidas deste jogador agora.";
      hero.innerHTML = `<p class="pm-note lt-problem" style="grid-column:1/-1">${esc(why)}</p>`;
      return;
    }
    show({ note: r.note, wins: r.wins, losses: r.losses, winrate: r.winrate, kd: r.kd, assists: r.assists, played: r.n > 0 });
    if (r.leetify_rating != null) {
      const chip = document.createElement("div");
      chip.className = "chips"; chip.id = "pm-lt-chip";
      chip.innerHTML = `<span class="chip"><i style="background:#ff4f8b"></i>Leetify Rating <b>${r.leetify_rating > 0 ? "+" : ""}${fmtNum(r.leetify_rating, 2)}</b> · últimas ${r.n} partidas</span>`;
      hero.after(chip);
    }
  });
}

/* ------------------------------------------------- gráfico da nota (SVG) */
const RESULT_LABEL = { win: "Vitória", loss: "Derrota", draw: "Empate", start: "Início" };
const fmtShort = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

// linha da nota depois de cada partida; ponto verde = vitória, vermelho = derrota
function ratingChart(history) {
  const pts = [{ result: "start", rating: 50, date: "" }, ...history]; // todo mundo começa em 50
  const W = 440, H = 176, L = 34, R = 14, T = 14, B = 26;
  const vals = pts.map((p) => p.rating);
  let lo = Math.max(0, Math.floor((Math.min(...vals, 50) - 6) / 10) * 10);
  let hi = Math.min(100, Math.ceil((Math.max(...vals, 50) + 6) / 10) * 10);
  if (hi - lo < 20) { lo = Math.max(0, lo - 10); hi = Math.min(100, hi + 10); }
  const x = (i) => L + (pts.length === 1 ? 0 : (i / (pts.length - 1)) * (W - L - R));
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const ticks = [...new Set([lo, 50, hi])];
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p.rating).toFixed(1)}`).join(" ");
  const dotColor = { win: "var(--good)", loss: "var(--bad)", draw: "var(--muted)", start: "var(--panel)" };
  const first = history[0], last = history[history.length - 1];
  const delta = last.rating - 50;
  const readout = (i) => {
    const p = pts[i];
    if (p.result === "start") return `Início · todo mundo começa com nota <b>50.0</b>`;
    const kd = p.deaths ? (p.kills / p.deaths).toFixed(2) : p.kills;
    return `${fmtShort(p.date)} · ${esc(p.map)} · <b class="${p.result === "win" ? "good" : p.result === "loss" ? "bad" : ""}">${RESULT_LABEL[p.result]}</b> · K/D ${kd} · nota <b>${fmtNum(p.rating, 1)}</b>`;
  };
  const svg = `
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolução da nota: de 50 para ${fmtNum(last.rating, 1)} em ${history.length} partida${history.length === 1 ? "" : "s"}">
      ${ticks.map((t) => `<line class="chart-grid ${t === 50 ? "mid" : ""}" x1="${L}" x2="${W - R}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/>
        <text class="chart-tick" x="${L - 8}" y="${(y(t) + 3.5).toFixed(1)}" text-anchor="end">${t}</text>`).join("")}
      <path class="chart-line" pathLength="1" d="${line}"/>
      ${pts.map((p, i) => `<circle class="chart-dot ${p.result}" data-i="${i}" cx="${x(i).toFixed(1)}" cy="${y(p.rating).toFixed(1)}" r="${p.result === "start" ? 3.5 : 4.5}" style="fill:${dotColor[p.result]}"><title>${RESULT_LABEL[p.result]} · nota ${fmtNum(p.rating, 1)}</title></circle>`).join("")}
      ${first ? `<text class="chart-tick" x="${L}" y="${H - 6}" text-anchor="start">${fmtShort(first.date)}</text>
      <text class="chart-tick" x="${W - R}" y="${H - 6}" text-anchor="end">${fmtShort(last.date)}</text>` : ""}
    </svg>
    <p class="chart-read" id="chart-read">${readout(pts.length - 1)}</p>
    <p class="chart-sum">50.0 → <b>${fmtNum(last.rating, 1)}</b> <span class="${delta >= 0 ? "good" : "bad"}">(${delta >= 0 ? "+" : ""}${fmtNum(delta, 1)})</span> em ${history.length} partida${history.length === 1 ? "" : "s"}</p>`;
  return { svg, readout, count: pts.length };
}

async function loadHistory(pid, root) {
  const box = $("#chart-box", root);
  if (!box) return;
  let history;
  try { history = await api(`/api/players/${pid}/history` + (state.season ? "?season=" + encodeURIComponent(state.season) : "")); }
  catch { if (box.isConnected) box.innerHTML = `<p class="pm-note">Não foi possível carregar o histórico agora. Feche e abra a janela de novo.</p>`; return; }
  if (!box.isConnected) return;
  if (!history.length) { box.innerHTML = `<p class="pm-note">Sem partidas neste período.</p>`; return; }
  const chart = ratingChart(history);
  box.innerHTML = chart.svg;
  const read = $("#chart-read", box);
  $$(".chart-dot", box).forEach((dot) => {
    const show = () => (read.innerHTML = chart.readout(Number(dot.dataset.i)));
    dot.addEventListener("mouseenter", show);
    dot.addEventListener("click", show); // toque no celular
  });
  box.classList.remove("go");
  requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add("go")));
}

function countUp(el, to, ms = 900) {
  if (REDUCED_MOTION) { el.textContent = to.toFixed(1); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / ms);
    el.textContent = (to * (1 - Math.pow(1 - k, 3))).toFixed(1);
    if (k < 1 && el.isConnected) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// conteúdo do topo da janela (anel + quadrinhos); o mesmo layout serve para "grupo" e "Leetify"
function heroHTML(h) {
  const rating = Math.max(0, Math.min(100, Number(h.note)));
  const ringClass = rating >= 55 ? "good" : rating >= 45 ? "mid" : "low";
  return `
    <div class="ring ${ringClass}" role="img" aria-label="Nota ${fmtNum(rating, 1)} de 100">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle class="ring-track" cx="60" cy="60" r="52"/>
        <circle class="ring-fill" cx="60" cy="60" r="52" style="--off:${(RING_LENGTH * (1 - rating / 100)).toFixed(2)}"/>
      </svg>
      <div class="ring-num"><b id="ring-value" data-to="${rating}">0.0</b><span>Nota</span></div>
    </div>
    <div class="tiles">
      ${tile("V / D", `<span class="good">${h.wins}</span> / <span class="bad">${h.losses}</span>`)}
      ${tile("Vitórias", h.played ? fmtNum(h.winrate, 0) + "%" : "–")}
      ${tile("K/D", h.kd != null && h.played ? fmtNum(h.kd) : "–", h.kd != null && h.played ? (h.kd >= 1 ? "good" : "bad") : "")}
      ${tile("Assistências", h.assists != null && h.played ? h.assists : "–")}
    </div>`;
}

let lastFocus = null;

function openPlayer(pid) {
  const p = (state.ranking || []).find((r) => String(r.id) === String(pid));
  if (!p) return;
  const ltOn = state.leetify && state.leetify.enabled;
  const d = ltOn ? state.leetify.players[pid] : null;

  // se já há uma janela (ou ela está fechando), troca na hora; o foco de origem continua sendo o link
  const active = document.activeElement;
  closePlayer(true);
  if (!active || !active.closest || !active.closest("#player-modal")) lastFocus = active;

  const rating = Math.max(0, Math.min(100, Number(p.rating)));
  const ringClass = rating >= 55 ? "good" : rating >= 45 ? "mid" : "low";
  const played = p.matches > 0;
  const maxKills = Math.max(0, ...(state.ranking || []).map((r) => r.kills));
  const hasLt = !!(ltOn && d && d.status === "ok");
  const groupHero = { note: p.rating, wins: p.wins, losses: p.losses, winrate: p.winrate, kd: p.kd, assists: p.assists, played };
  const initial = Array.from(p.nickname)[0].toUpperCase();
  const medal = played && p.position <= 3 ? " p" + p.position : "";

  const chips = [
    played && p.streak >= 2 ? `<span class="chip"><i style="background:var(--good)"></i>${p.streak} vitórias seguidas</span>` : "",
    p.best_map ? `<span class="chip"><i style="background:var(--accent)"></i>Melhor mapa: ${esc(p.best_map)} <b>${p.best_map_winrate}%</b></span>` : "",
  ].join("");

  const el = document.createElement("div");
  el.className = "modal-backdrop";
  el.id = "player-modal";
  el.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="pm-title">
      <button class="modal-x" id="modal-close" aria-label="Fechar">&times;</button>

      <header class="pm-head">
        <div class="pm-avatar" aria-hidden="true">${esc(initial)}</div>
        <div>
          <h3 id="pm-title">${esc(p.nickname)}</h3>
          <p class="pm-sub"><span class="pm-pos${medal}">#${p.position}</span> no ranking · ${p.matches} ${p.matches === 1 ? "partida" : "partidas"}</p>
        </div>
      </header>

      ${ltOn && d && d.status === "ok" ? `<div class="mode-switch" role="tablist" aria-label="Fonte dos dados">
        <button type="button" role="tab" class="on" data-mode="group" aria-selected="true">Nosso grupo</button>
        <button type="button" role="tab" data-mode="leetify" aria-selected="false">Leetify</button>
      </div>` : ""}

      <section class="pm-hero" id="pm-hero">${heroHTML(groupHero)}</section>

      ${played ? "" : `<p class="pm-note" id="pm-empty">Ainda sem partidas neste período. A nota começa em 50.</p>`}
      ${chips ? `<div class="chips" id="pm-gchips">${chips}</div>` : ""}

      ${played ? `<section class="pm-section" id="pm-chart">
        <h4>Evolução da nota</h4>
        <div class="chart-box" id="chart-box"><p class="pm-note">Carregando…</p></div>
      </section>` : ""}

      ${played ? `<section class="pm-section" id="pm-group">
        <h4>Nas partidas do grupo</h4>
        <div class="meters own group">
          ${meter("K/D médio por partida", p.avg_kd, fmtNum(p.avg_kd), (p.avg_kd / 2) * 100)}
          ${meter("Nota média por partida", p.avg_note, fmtNum(p.avg_note, 1))}
          ${meter("Kills totais", p.kills, p.kills, maxKills ? (p.kills / maxKills) * 100 : 0)}
        </div>
        <p class="pm-foot">Média de ${p.matches} ${p.matches === 1 ? "partida registrada" : "partidas registradas"} · barra de kills comparada ao líder do grupo</p>
      </section>` : ""}

      ${ltOn ? `<section class="pm-section ${hasLt ? "is-off" : ""}" id="pm-lt">
        <h4><span class="lt-dot"></span>Leetify</h4>
        ${leetifyBlock(d)}
      </section>` : ""}
    </div>`;

  document.body.appendChild(el);
  document.body.style.overflow = "hidden";

  el.addEventListener("click", (e) => { if (e.target === el) closePlayer(); });
  $("#modal-close", el).addEventListener("click", () => closePlayer());
  el.addEventListener("keydown", trapFocus);

  // dois frames: garante que o navegador pintou o estado inicial antes de animar
  requestAnimationFrame(() => requestAnimationFrame(() => {
    el.classList.add("in");
    countUp($("#ring-value", el), rating);
  }));
  if (played) loadHistory(pid, el);
  if (ltOn && d && d.status === "ok") {
    const pending = loadLeetifyMatches(pid, el);
    wireModeSwitch(el, groupHero, pending, d);
  }
  $("#modal-close", el).focus({ preventScroll: true });
}

function trapFocus(e) {
  if (e.key !== "Tab") return;
  const items = $$("button, a[href]", $("#player-modal"));
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

// remove a janela; só devolve o foco/destrava a rolagem se nenhuma outra janela tiver aberto no meio-tempo
function removeModal(m, restoreFocus) {
  if (!m.isConnected) return;
  m.remove();
  if ($("#player-modal")) return;
  document.body.style.overflow = "";
  if (restoreFocus && lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
}

function closePlayer(instant = false) {
  const m = $("#player-modal");
  if (!m) return;
  if (instant || REDUCED_MOTION) return removeModal(m, !instant);
  if (m.classList.contains("out")) return;
  m.classList.remove("in");
  m.classList.add("out");
  setTimeout(() => removeModal(m, true), 220);
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePlayer(); });

/* ------------------------------------------------- aba Leetify (como conectar) */
// tira o SteamID64 de um link do tipo steamcommunity.com/profiles/7656...
const steamIdFromLink = (s) => (String(s).match(/7656\d{13}/) || [null])[0];

async function viewLeetify() {
  const [players, lt] = await Promise.all([loadPlayers(), api("/api/leetify")]);
  const enabled = !!lt.enabled;

  const badge = (p) => {
    if (!enabled) return ["wait", "Aguardando a chave", "O servidor ainda não tem a LEETIFY_KEY."];
    if (!p.steam_id) return ["warn", "Sem SteamID", "Cadastre o SteamID64 deste jogador."];
    const d = lt.players[p.id];
    if (!d) return ["warn", "Sem SteamID", "Cadastre o SteamID64 deste jogador."];
    if (d.status === "ok") return ["ok", "Conectado", "Dados do Leetify chegando normalmente."];
    return ["bad", LT_SHORT[d.status] || LT_SHORT.error, ltMsg(d.status)];
  };
  const connected = enabled ? players.filter((p) => p.steam_id && lt.players[p.id]?.status === "ok").length : 0;

  view().innerHTML = `
    <div class="page-head"><div>
      <h2>Leetify</h2>
      <p class="muted">Como trazer os dados reais de cada jogador para dentro do sistema, sem digitar nada.</p>
    </div></div>

    <div class="card lt-intro">
      <h3>O que é e o que o sistema faz com ele</h3>
      <p>O <a href="https://leetify.com" target="_blank" rel="noopener">Leetify</a> é uma plataforma que analisa as partidas de CS2 de cada jogador.
      O CS2 Ranking consulta a <b>API pública</b> deles e mostra, na ficha de cada jogador, o <b>Premier</b>, o <b>Leetify Rating</b> e o
      <b>K/D, as kills e o rating médio das últimas 20 partidas</b>. Assim você compara os números do grupo com os do jogo de verdade.</p>
      <p class="muted">Não existe login "ligando" as duas contas: o sistema só precisa do <b>SteamID64</b> de cada jogador para buscar os dados públicos dele.</p>
    </div>

    ${enabled ? "" : `<div class="card lt-warn">
      <h3>A integração ainda está desligada</h3>
      <p>Falta a chave de API do Leetify. Quem administra o sistema precisa fazer uma vez:</p>
      <ol class="lt-mini">
        <li>Criar uma chave em <a href="https://leetify.com" target="_blank" rel="noopener">leetify.com</a> (Public API Access).</li>
        <li>Criar um arquivo chamado <code>.env</code> na pasta do projeto com a linha <code>LEETIFY_KEY=sua_chave</code>.</li>
        <li>Reiniciar o servidor.</li>
      </ol></div>`}

    <h3 class="lt-h">Passo a passo para cada jogador</h3>
    <ol class="lt-steps">
      <li><span class="n">1</span><div><b>Entrar no Leetify com a Steam</b>
        <p>Acesse <a href="https://leetify.com" target="_blank" rel="noopener">leetify.com</a> e clique em entrar com a Steam. O perfil precisa estar <b>público</b> e já ter partidas processadas (o Leetify demora um pouco depois de jogar).</p></div></li>
      <li><span class="n">2</span><div><b>Descobrir o SteamID64</b>
        <p>São 17 números que começam com <code>7656</code>. Cole abaixo o link do perfil da Steam e o sistema extrai o número para você.</p>
        <div class="lt-finder">
          <input id="steam-link" placeholder="https://steamcommunity.com/profiles/76561198..." aria-label="Link do perfil da Steam" autocomplete="off">
          <div id="steam-result" class="lt-result muted" aria-live="polite">Cole o link para ver o SteamID64.</div>
        </div>
        <p class="muted">Se o link tiver um apelido (<code>/id/nome</code>), abra o perfil, copie o número que aparece em um site como <a href="https://steamid.io" target="_blank" rel="noopener">steamid.io</a> e use o campo "steamID64".</p></div></li>
      <li><span class="n">3</span><div><b>Cadastrar na aba Jogadores</b>
        <p>Use o botão <b>Editar</b> do jogador (ou a tabela abaixo) e cole o SteamID64.</p></div></li>
      <li><span class="n">4</span><div><b>Ver os dados</b>
        <p>No <a href="#ranking">Ranking</a>, clique no nome do jogador e abra a aba <b>Leetify</b> da ficha dele.</p></div></li>
    </ol>

    <div class="lt-status-head">
      <h3 class="lt-h">Status do grupo</h3>
      <span class="muted">${enabled ? `${connected} de ${players.length} conectados` : "integração desligada"}</span>
    </div>
    <div class="card table-wrap" style="padding:8px 12px">
      ${players.length ? `<table>
        <thead><tr><th class="left">Jogador</th><th class="left">SteamID64</th><th class="left">Situação</th><th></th></tr></thead><tbody>
        ${players.map((p) => {
          const [kind, label, hint] = badge(p);
          const d = enabled ? lt.players[p.id] : null;
          return `<tr>
            <td class="left nick">${esc(p.nickname)}</td>
            <td class="left">${p.steam_id ? esc(p.steam_id) : '<span class="muted">não cadastrado</span>'}</td>
            <td class="left"><span class="status ${kind}" title="${esc(hint)}">${esc(label)}</span></td>
            <td class="row-actions">
              ${d && d.status === "ok" ? `<a class="btn small" href="${esc(d.url)}" target="_blank" rel="noopener">Ver no Leetify</a>` : ""}
              <button class="btn small" data-lt-edit="${p.id}">${p.steam_id ? "Editar" : "Cadastrar SteamID"}</button>
            </td></tr>`;
        }).join("")}
        </tbody></table>` : `<div class="empty"><strong>Sem jogadores</strong>Cadastre os amigos na aba Jogadores.</div>`}
    </div>

    <div class="card lt-rules">
      <h3>Como os dados são tratados</h3>
      <ul>
        <li>Os dados são buscados na hora e ficam <b>só na memória do servidor por até 8 horas</b>. Nada do Leetify é salvo no banco de dados (regra deles).</li>
        <li>As notas e o ranking do grupo continuam vindo <b>somente das partidas registradas aqui</b>. O Leetify é uma segunda visão, na aba própria da ficha do jogador.</li>
        <li>Se algo falhar (chave inválida, perfil privado, limite de consultas), o sistema explica o motivo na ficha do jogador.</li>
      </ul>
      <p class="lt-credit"><a href="https://leetify.com" target="_blank" rel="noopener">Data Provided by Leetify</a></p>
    </div>`;

  // extrai o SteamID64 enquanto a pessoa cola o link
  const input = $("#steam-link"), out = $("#steam-result");
  input.addEventListener("input", () => {
    const v = input.value.trim();
    const id = steamIdFromLink(v);
    if (!v) { out.className = "lt-result muted"; out.textContent = "Cole o link para ver o SteamID64."; return; }
    if (!id) { out.className = "lt-result warn"; out.textContent = /\/id\//.test(v) ? "Esse link usa apelido: veja o número no steamid.io (campo steamID64)." : "Não encontrei um SteamID64 nesse link."; return; }
    out.className = "lt-result ok";
    out.innerHTML = `SteamID64: <b>${id}</b> <button type="button" class="btn small" id="copy-steam">Copiar</button>`;
    $("#copy-steam", out).addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(id); toast("SteamID64 copiado!"); }
      catch { toast("Não consegui copiar; selecione o número e copie.", true); }
    });
  });

  $$("[data-lt-edit]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const p = players.find((x) => String(x.id) === btn.dataset.ltEdit);
      if (p && (await playerDialog(p))) { toast("Jogador atualizado."); viewLeetify(); }
    })
  );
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
        <label>SteamID64 <span class="muted">(opcional, para o Leetify)</span>
          <input name="steam_id" maxlength="17" pattern="7656[0-9]{13}" placeholder="76561198...">
        </label>
        <button class="btn primary" type="submit">Adicionar jogador</button>
      </form>
    </div>
    <div class="card table-wrap" style="padding:8px 12px">
      ${state.players.length ? `<table>
        <thead><tr><th class="left">Jogador</th><th>Partidas</th><th>Nota</th><th class="left">SteamID64</th><th></th></tr></thead><tbody>
        ${state.players.map((p) => `
          <tr>
            <td class="left nick">${esc(p.nickname)}</td>
            <td>${p.matches}</td>
            <td><span class="rating ${ratingClass(p.rating)}">${fmtNum(p.rating, 1)}</span></td>
            <td class="left">${p.steam_id ? esc(p.steam_id) : '<span class="muted">não cadastrado</span>'}</td>
            <td class="row-actions"><button class="btn small" data-edit-player="${p.id}">Editar</button>
              <button class="btn danger small" data-del="${p.id}" data-nick="${esc(p.nickname)}">Remover</button></td>
          </tr>`).join("")}
        </tbody></table>` : `<div class="empty"><strong>Sem jogadores</strong>Adicione pelo menos 2 para registrar uma partida.</div>`}
    </div>`;

  $("#player-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const fd = new FormData(e.target);
      await api("/api/players", { method: "POST", body: { nickname: fd.get("nickname"), steam_id: fd.get("steam_id") } });
      toast("Jogador adicionado!");
      viewPlayers();
    } catch (err) { toast(err.message, true); }
  });

  $$("[data-edit-player]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const p = state.players.find((x) => String(x.id) === btn.dataset.editPlayer);
      if (p && (await playerDialog(p))) { toast("Jogador atualizado."); viewPlayers(); }
    })
  );

  $$("[data-del]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const ok = await confirmDialog({ title: `Remover ${btn.dataset.nick}?`, message: "O jogador sai do grupo. Isso não pode ser desfeito.", ok: "Remover", danger: true });
      if (!ok) return;
      try {
        await api(`/api/players/${btn.dataset.del}`, { method: "DELETE" });
        toast("Jogador removido.");
        viewPlayers();
      } catch (err) { toast(err.message, true); }
    })
  );
}

/* --------------------------------------------------------------- partidas */
function matchCard(m, i = 0) {
  const aWins = m.score_a > m.score_b, bWins = m.score_b > m.score_a;
  const team = (t) => !m.players.some((p) => p.team === t)
    ? `<p class="muted" style="padding:10px 12px;font-size:14px">Adversários sem cadastro</p>`
    : `
    <table><thead><tr><th>Jogador</th><th>K</th><th>D</th><th>A</th></tr></thead><tbody>
      ${m.players.filter((p) => p.team === t).map((p) => `
        <tr><td class="nick">${esc(p.nickname)}</td><td>${p.kills}</td><td>${p.deaths}</td><td>${p.assists}</td></tr>`).join("")}
    </tbody></table>`;
  return `
    <article class="match ${aWins ? "win-a" : bWins ? "win-b" : "draw"}" style="--i:${i}">
      <div class="match-head">
        <span class="map-tag">${esc(m.map)}</span>
        <span class="score"><span class="a">${m.score_a}</span><span class="sep">x</span><span class="b">${m.score_b}</span></span>
        ${aWins ? '<span class="winner-tag">Vitória do Time A</span>' : bWins ? '<span class="winner-tag">Vitória do Time B</span>' : '<span class="muted">Empate</span>'}
        <span class="date muted">${fmtDate(m.played_at)}</span>
        <span class="match-actions"><button class="btn small" data-edit-match="${m.id}">Editar</button>
        <button class="btn danger small" data-del-match="${m.id}">Apagar</button></span>
      </div>
      <div class="match-teams">
        <div><div class="team-title a">Time A</div>${team("A")}</div>
        <div><div class="team-title b">Time B</div>${team("B")}</div>
      </div>
    </article>`;
}

function matchForm() {
  const d = state.draft || {};
  const e = d.edit || null; // partida que está sendo editada (ou null ao registrar uma nova)
  const mine = e ? Object.fromEntries(e.players.map((p) => [p.player_id, p])) : {};
  const teamOf = (id) => (e ? mine[id]?.team || "" : d.A?.includes(id) ? "A" : d.B?.includes(id) ? "B" : "");
  const stat = (id, f) => (mine[id] ? mine[id][f] : 0);
  return `
    <form id="match-form" class="card ${e ? "editing" : ""}" data-edit="${e ? e.id : ""}">
      <h3 style="margin-bottom:14px">${e ? "Editar partida" : "Registrar partida"}</h3>
      <div class="form-grid">
        <label>Mapa
          <select name="map">${state.maps.map((m) => `<option ${m === (e ? e.map : d.map) ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>
        </label>
        <label>Rounds do Time A <input name="score_a" type="number" min="0" max="99" value="${e ? e.score_a : 13}" required></label>
        <label>Rounds do Time B <input name="score_b" type="number" min="0" max="99" value="${e ? e.score_b : 0}" required></label>
        <label>Data <input name="date" type="date" value="${e ? e.played_at.slice(0, 10) : today()}" max="${today()}" required></label>
      </div>
      <div class="mf-head">
        <h4>Jogadores</h4>
        <span class="mf-count"><b class="a">Time A: <span data-count="A">0</span></b><b class="b">Time B: <span data-count="B">0</span></b></span>
      </div>
      <p class="muted mf-hint">Escolha o time de cada jogador. Quem ficar em "Fora" não entra na partida. Se jogaram contra adversários que não estão no grupo, deixe o outro time vazio e coloque o placar normalmente (o seu time pode ser o A ou o B).</p>
      <div class="mf-players">
        ${state.players.map((p) => {
          const t = teamOf(p.id);
          return `<div class="prow ${t ? "in-" + t.toLowerCase() : "out"} player-row" data-id="${p.id}" data-team="${t}">
            <span class="pname">${esc(p.nickname)}</span>
            <div class="seg" role="group" aria-label="Time de ${esc(p.nickname)}">
              <button type="button" class="seg-a ${t === "A" ? "on" : ""}" data-t="A">Time A</button>
              <button type="button" class="seg-b ${t === "B" ? "on" : ""}" data-t="B">Time B</button>
              <button type="button" class="seg-x ${t === "" ? "on" : ""}" data-t="">Fora</button>
            </div>
            <label class="pstat"><span>Kills</span><input class="stat" data-f="kills" type="number" min="0" max="200" value="${stat(p.id, "kills")}" ${t ? "" : "disabled"}></label>
            <label class="pstat"><span>Mortes</span><input class="stat" data-f="deaths" type="number" min="0" max="200" value="${stat(p.id, "deaths")}" ${t ? "" : "disabled"}></label>
            <label class="pstat"><span>Assist.</span><input class="stat" data-f="assists" type="number" min="0" max="200" value="${stat(p.id, "assists")}" ${t ? "" : "disabled"}></label>
          </div>`;
        }).join("")}
      </div>
      <div class="form-actions">
        <button class="btn primary" type="submit">${e ? "Salvar alterações" : "Salvar partida"}</button>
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
    if (state.draft?.edit) state.draft = null; // "nova" não herda uma edição aberta
    $("#form-slot").innerHTML = matchForm();
    bindMatchForm();
    $("#match-form").scrollIntoView({ behavior: "smooth", block: "start" });
  });
  $("#f-map").addEventListener("change", (e) => { state.filters.map = e.target.value; viewMatches(); });
  $("#f-player").addEventListener("change", (e) => { state.filters.player_id = e.target.value; viewMatches(); });
  $$("[data-edit-match]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const m = matches.find((x) => String(x.id) === btn.dataset.editMatch);
      if (!m) return;
      state.draft = { edit: m };
      $("#form-slot").innerHTML = matchForm();
      bindMatchForm();
      $("#match-form").scrollIntoView({ behavior: "smooth", block: "start" });
    })
  );
  $$("[data-del-match]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const ok = await confirmDialog({ title: "Apagar esta partida?", message: "O ranking será recalculado sem ela. Isso não pode ser desfeito.", ok: "Apagar", danger: true });
      if (!ok) return;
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
  const refreshCounts = () => {
    ["A", "B"].forEach((t) => ($(`[data-count="${t}"]`, form).textContent = $$(`.player-row[data-team="${t}"]`, form).length));
  };
  $$(".player-row", form).forEach((row) => {
    $$(".seg button", row).forEach((btn) =>
      btn.addEventListener("click", () => {
        const t = btn.dataset.t;
        row.dataset.team = t;
        row.className = "prow player-row " + (t ? "in-" + t.toLowerCase() : "out");
        $$(".seg button", row).forEach((b) => b.classList.toggle("on", b === btn));
        $$("input.stat", row).forEach((inp) => (inp.disabled = !t));
        refreshCounts();
      })
    );
  });
  $$("input.stat", form).forEach((inp) => inp.addEventListener("focus", () => inp.select()));
  refreshCounts();
  $("#cancel-match").addEventListener("click", () => { state.draft = null; $("#form-slot").innerHTML = ""; });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const players = $$(".player-row", form)
      .filter((tr) => tr.dataset.team)
      .map((tr) => ({
        player_id: Number(tr.dataset.id),
        team: tr.dataset.team,
        kills: Number($('[data-f="kills"]', tr).value),
        deaths: Number($('[data-f="deaths"]', tr).value),
        assists: Number($('[data-f="assists"]', tr).value),
      }));
    const editId = form.dataset.edit;
    try {
      await api(editId ? `/api/matches/${editId}` : "/api/matches", {
        method: editId ? "PUT" : "POST",
        body: { map: fd.get("map"), score_a: fd.get("score_a"), score_b: fd.get("score_b"), date: fd.get("date"), players },
      });
      state.draft = null;
      toast(editId ? "Partida atualizada! Ranking recalculado." : "Partida salva! Ranking atualizado.");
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
  const update = () => {
    const n = boxes.filter((b) => b.checked).length;
    const el = $("#pick-count");
    el.textContent = `${n} selecionado${n === 1 ? "" : "s"}`;
    el.className = "muted " + (n >= 2 && n <= 10 && n % 2 === 0 ? "ok" : n ? "warn" : "");
  };
  boxes.forEach((b) => b.addEventListener("change", update));

  $("#draw").addEventListener("click", async () => {
    const ids = boxes.filter((b) => b.checked).map((b) => Number(b.value));
    const btn = $("#draw");
    const label = btn.textContent;
    btn.disabled = true; btn.classList.add("is-busy"); btn.textContent = "Sorteando…";
    try {
      // um respiro de 0,5 s dá suspense ao sorteio (sem animação, não espera)
      const [r] = await Promise.all([
        api("/api/balance", { method: "POST", body: { player_ids: ids } }),
        new Promise((done) => setTimeout(done, REDUCED_MOTION ? 0 : 550)),
      ]);
      renderTeams(r);
    } catch (err) { toast(err.message, true); }
    finally { btn.disabled = false; btn.classList.remove("is-busy"); btn.textContent = label; }
  });
}

function renderTeams(r) {
  const card = (key, label, t) => `
    <div class="team-card ${key}">
      <h3 class="${key}">${label}</h3>
      <ul>${t.players.map((p, i) => `<li style="--i:${i}"><span class="nick">${esc(p.nickname)}</span><span class="muted">${fmtNum(p.rating, 1)}</span></li>`).join("")}</ul>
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
  Cache: ["#6a9a8a", "#2a4a52"],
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
        return `<button class="map-card ${ban ? "banned" : ""} ${ban && ban === v.bans[v.bans.length - 1] ? "just" : ""} ${picked ? "picked" : ""}" data-map="${esc(m)}"
                  style="--c1:${c1};--c2:${c2};--img:url('/maps/${m.toLowerCase()}.webp')" ${ban || done ? "disabled" : ""}>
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
