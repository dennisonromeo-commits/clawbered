// CLAWBERED v1 front end. Loads pipeline JSON and renders every section.
import { Replay, buildPositions, miniBoard, HANDLES, baseSeconds, brilliantRaw, brilliantPlies } from "./replay.js";
import { Chess } from "../vendor/chessjs/chess.js";

const CFG = window.CLAWBERED_CONFIG || { dataPaths: ["data/"] };
const FILES = ["summary", "highlights", "games_of_period", "clock_chaos", "openings", "rating_timeline", "heatmap", "upsets", "endgame", "vault", "brilliant_moves", "rosen_score", "rosen_examples", "tournaments"];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = (n) => Number(n).toLocaleString("en-US");
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const fmtDate = (d) => { const [y, m, dd] = d.split("-").map(Number); return `${MON[m - 1]} ${dd}, ${y}`; };
const TERM = { mate: "checkmate", time: "on time", resign: "resignation", abandon: "abandonment", timevsinsufficient: "on time", checkmate: "checkmate" };
const minus = (n) => (n < 0 ? `−${Math.abs(n)}` : `${n}`);
// Lichess clocks are whole seconds, so 0.0 there means "under a second"
const clk = (g) => (g.plat === "Lichess" && g.myclk === 0 ? "<1s" : `${g.myclk.toFixed(1)}s`);
const hr12 = (h) => `${h % 12 || 12}${h < 12 ? "am" : "pm"}`;

// ---------- privacy guard: opponents are always "Opponent (rating)" ----------
function safeOpp(g) {
  // Always "vs Opponent (rating)". Call sites must not add another "vs" or "beat".
  const fromOpp = typeof g.opp === "string" && String(g.opp).match(/Opponent\s*\((\d+|\?)\)/i);
  const rating = fromOpp ? fromOpp[1] : (Number.isFinite(Number(g.opp_rating)) ? Number(g.opp_rating) : "?");
  return `vs\u00a0Opponent\u00a0(${rating})`;
}

// The published data is pre-cleaned; the replay only needs SAN moves, so drop any PGN text defensively.
function dropPgn(o) {
  if (Array.isArray(o)) o.forEach(dropPgn);
  else if (o && typeof o === "object") { delete o.pgn; Object.values(o).forEach(dropPgn); }
  return o;
}

// "Brilliant" tag from Chess.com Game Review (future field). Accepts several shapes; returns {count, plies[]} or null.
function brilliantOf(g) {
  const v = brilliantRaw(g);
  if (v == null || v === false || v === 0 || (Array.isArray(v) && !v.length)) return null;
  const plies = [...brilliantPlies(g)];
  const n = typeof v === "number" ? v : Array.isArray(v) ? v.length : 1;
  return { count: Math.max(n, plies.length, 1), plies };
}
const brilliantSticker = (g) => { const b = brilliantOf(g); return b ? [b.count > 1 ? `${b.count}× BRILLIANT !!` : "BRILLIANT !!"] : []; };

// ---------- data loading ----------
async function pickDataPath() {
  const q = new URLSearchParams(location.search).get("data");
  const paths = q ? [q.endsWith("/") ? q : q + "/"] : CFG.dataPaths;
  for (const p of paths) {
    try { const r = await fetch(p + "summary.json", { cache: "no-cache" }); if (r.ok) return p; } catch (e) { /* try next */ }
  }
  throw new Error("No data folder found. Tried: " + paths.join(", "));
}
async function loadFile(base, f) {
  try {
    const r = await fetch(base + f + ".json", { cache: "no-cache" });
    const data = r.ok ? await r.json() : null;
    if (!data) console.warn(`[CLAWBERED] ${f}.json missing in ${base}`);
    else dropPgn(data);
    return data;
  } catch (e) {
    console.warn(`[CLAWBERED] ${f}.json missing in ${base}`);
    return null;
  }
}
async function loadAll(onSummary) {
  const base = await pickDataPath();
  const out = { _base: base };
  out.summary = await loadFile(base, "summary");
  if (onSummary && out.summary) onSummary(out);
  await Promise.all(FILES.filter((f) => f !== "summary").map(async (f) => { out[f] = await loadFile(base, f); }));
  return out;
}

// ---------- game registry (anything with san[] can be replayed) ----------
const REG = new Map();
function register(g, extra = {}) {
  const uid = g.id || `${g.plat}-${g.date}-${g.time}-${g.moves}-${g.opp_rating}`;
  const prev = REG.get(uid) || {};
  // first registration wins for descriptive fields (title, caption, stickers, key_ply); fill gaps from later files
  const game = { ...g, ...prev, uid };
  for (const [k, v] of Object.entries(extra)) if (game[k] == null || !REG.has(uid)) game[k] = v;
  if (!game.ev && g.ev) game.ev = g.ev;
  if (game.key_ply == null && g.key_ply != null) game.key_ply = g.key_ply;
  game.opp = safeOpp(game);
  const bs = brilliantSticker(game);
  if (bs.length && !(game.stickers || []).some((x) => /BRILLIANT/.test(x))) game.stickers = [...bs, ...(game.stickers || [])];
  REG.set(uid, game);
  return game;
}
const metaLine = (g) => `${g.plat} · ${g.tclass} ${g.tc} · ${fmtDate(g.date)}${g.time ? " " + g.time + " ET" : ""}`;
const wonBy = (t) => (t === "time" || t === "timevsinsufficient" ? "won on time" : `won by ${TERM[t] || t}`);
const resultLine = (g) => `as ${g.color} ${g.opp} · ${wonBy(g.term)}${g.moves ? ` in ${g.moves}` : ""}`;

let replay;
// The list that Prev/Next walk through: the reel as currently filtered and sorted, else every highlight.
let PLAYLIST = [];
function playGame(uid, scroll = true) {
  const g = REG.get(uid);
  if (!g) return;
  replay.load(g);
  const i = PLAYLIST.indexOf(uid);
  $("ti-count").textContent = i >= 0 ? `${i + 1} of ${PLAYLIST.length}` : "";
  $("ti-prev").disabled = $("ti-next").disabled = !PLAYLIST.length || (i >= 0 && PLAYLIST.length < 2);
  $("ti-title").textContent = g.title || "Highlight";
  $("ti-meta").textContent = `${metaLine(g)} · ${resultLine(g)}${g.opening ? " · " + g.opening : ""}`;
  $("ti-caption").textContent = g.caption || "";
  $("ti-stickers").innerHTML = (g.stickers || []).map((s) => `<span class="chip${/BRILLIANT/.test(s) ? " bril" : ""}">${esc(s)}</span>`).join("");
  $("ti-src").textContent = g.ev && g.ev.length ? `Eval: ${g.ev_source || "engine"}. Clocks from the game record.` : "No engine eval stored for this game; clocks from the game record.";
  document.querySelectorAll(".gcard.playing").forEach((c) => c.classList.remove("playing"));
  document.querySelectorAll(`[data-card="${CSS.escape(uid)}"]`).forEach((c) => c.classList.add("playing"));
  if (scroll) $("theater").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
}
function stepPlaylist(d) {
  if (!replay.game || !PLAYLIST.length) return;
  const i = PLAYLIST.indexOf(replay.game.uid);
  // a game from outside the current list (other filter, Upsets, Vault…): step into the list from its start or end
  const j = i < 0 ? (d > 0 ? 0 : PLAYLIST.length - 1) : (i + d + PLAYLIST.length) % PLAYLIST.length;
  playGame(PLAYLIST[j], false);
}
function shareLink(uid) { const u = new URL(location.href); u.hash = "reel"; u.searchParams.set("g", uid); return u.toString(); }
function toast(msg) {
  let t = document.querySelector(".toast");
  if (!t) { t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  t.textContent = msg; t.classList.add("on"); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("on"), 2200);
}
function initTheaterNav() {
  $("ti-prev").addEventListener("click", () => stepPlaylist(-1));
  $("ti-next").addEventListener("click", () => stepPlaylist(1));
  $("ti-link").addEventListener("click", async () => {
    if (!replay.game) return;
    const url = shareLink(replay.game.uid);
    try { await navigator.clipboard.writeText(url); toast("Link copied: it opens straight to this replay"); }
    catch { prompt("Copy this link:", url); }
  });
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-play]");
  if (b) { e.preventDefault(); playGame(b.dataset.play); }
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const b = e.target.closest("[data-play][role='button']");
  if (!b || e.target.closest("button")) return;
  e.preventDefault();
  playGame(b.dataset.play);
});

// lazy mini boards: render when scrolled into view
const miniObs = new IntersectionObserver((es) => es.forEach((x) => {
  if (!x.isIntersecting) return;
  miniObs.unobserve(x.target);
  const g = REG.get(x.target.dataset.mini);
  if (!g) return;
  const pos = buildPositions(g.san);
  const k = Math.min(pos.length - 1, g.key_ply != null ? g.key_ply + 1 : pos.length - 1);
  miniBoard(x.target, pos[k].fen, g.color === "Black" ? "black" : "white", pos[k].lastMove);
}), { rootMargin: "200px" });
const mini = (g) => `<div class="mini" data-mini="${esc(g.uid)}"></div>`;
function hydrateMinis(root = document) { root.querySelectorAll("[data-mini]").forEach((el) => miniObs.observe(el)); }

function gameCard(g, { tag = "", rank = null, cls = "", showMini = true, prov = false } = {}) {
  return `<article class="gcard ${cls}" data-card="${esc(g.uid)}">
    ${rank ? `<span class="rank">${rank}</span>` : ""}${tag}
    <div class="gc-top">${showMini ? mini(g) : ""}<div>
      ${prov ? `<div class="prov">provisional pick</div>` : ""}
      <h4>${esc(g.title || "Highlight")}</h4>
      <div class="meta">${esc(`${g.plat} · ${g.tc} · ${fmtDate(g.date)}`)}<br>${esc(resultLine(g))}</div></div></div>
    <div>${(g.stickers || []).slice(0, 3).map((s) => `<span class="chip${/BRILLIANT/.test(s) ? " bril" : ""}">${esc(s)}</span>`).join("")}</div>
    <p class="cap">${esc(g.caption || "")}</p>
    <div class="row"><span class="meta">${esc(g.opening || "")}</span><button class="btn" data-play="${esc(g.uid)}">Replay</button></div>
  </article>`;
}

// ---------- sections ----------
function renderHero(D) {
  const s = D.summary;
  document.querySelectorAll('[data-bind="period"]').forEach((e) => (e.textContent = nbsp(s.period.label)));
  { const m = (s.period.label || "").match(/([A-Za-z]{3})[^A-Za-z]+([A-Za-z]{3})/); document.querySelectorAll('[data-bind="period-short"]').forEach((e) => (e.textContent = m ? `${m[1]}–${m[2]}` : s.period.label)); }
  document.querySelectorAll('[data-bind="period-note"]').forEach((e) => (e.textContent = s.period.note));
  const pk = s.peaks || {};
  document.querySelector('[data-bind="cc-rating"]').textContent = pk.chesscom_bullet?.current ?? "–";
  document.querySelector('[data-bind="li-rating"]').textContent = pk.lichess_bullet?.current ?? "–";
  $("acct-cc").href = $("f-cc").href = CFG.profiles?.["Chess.com"] || "#";
  $("acct-li").href = $("f-li").href = CFG.profiles?.["Lichess"] || "#";
  // Hero shows each of these once; clutch (402) and minus-3 (1,086) live on the Clock-Chaos counts row.
  // The upset ticket is a display override: THE 2361 UPSET (g-85635f7681), not the +560 vs 2447
  // arena game from summary.headline. Figures are copied from that highlight (sticker, opp_rating, moves), not recomputed.
  const keep = new Set(["wins in 2026", "longest win streak"]);
  const tickets = (s.headline || []).filter((h) => keep.has(h.label));
  const feat = (D.highlights?.items || []).find((h) => h.id === "g-85635f7681");
  const gap = feat && (feat.stickers || []).map((st) => String(st).match(/\+(\d+)\s*UPSET/i)).find(Boolean);
  if (feat && gap && feat.opp_rating != null && feat.moves != null) {
    const upset = { value: `+${gap[1]}`, label: `best upset: mated a ${feat.opp_rating}`, sub: feat.term === "mate" ? `mate in ${feat.moves}` : `in ${feat.moves}` };
    const at = tickets.findIndex((h) => h.label === "wins in 2026");
    tickets.splice(at < 0 ? tickets.length : at + 1, 0, upset);
  }
  $("hero-tickets").innerHTML = tickets.map((h) => `<div class="ticket"><div class="v">${esc(h.value)}</div><div class="l">${esc(nbsp(h.label))}</div><div class="s">${esc(shortSub(h.sub))}</div></div>`).join("");
}

// Featured-victory spotlight: the top five highlights, each replayed up to its key move, then held.
// Rotates only while on screen, in a visible tab, not hovered/focused and not paused; resumes where it stopped.
const SPOT_N = 5, SPOT_LEAD = 12, SPOT_STEP = 480, SPOT_HOLD = 3800;
function heroBoard(D) {
  const items = (D.highlights?.items || []).slice().sort((a, b) => a.rank - b.rank).slice(0, SPOT_N).map((h) => REG.get(h.id)).filter((g) => g && g.san?.length);
  if (!items.length) { $("spotlight").hidden = true; return; }
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const games = items.map((g) => {
    const pos = buildPositions(g.san), key = Math.min(pos.length - 1, g.key_ply != null ? g.key_ply + 1 : pos.length - 1);
    return { g, pos, key, start: Math.max(0, key - SPOT_LEAD) };
  });
  const sp = $("spotlight"), info = sp.querySelector(".spot-info"), boardEl = $("hero-board");
  const cg = miniBoard(boardEl, games[0].pos[0].fen, "white");
  cg.set({ drawable: { enabled: false, visible: true } });
  let i = 0, p = 0, timer = null, paused = reduce, hover = false, onScreen = true;
  const prog = $("spot-prog"), pauseBtn = $("spot-pause");
  const running = () => !paused && !hover && onScreen && !document.hidden;
  const mvName = (G, k) => (k ? `${Math.ceil(k / 2)}${k % 2 ? "." : "..."} ${G.pos[k].san}` : "the start");
  const setPos = (G, k) => {
    const s = G.pos[k];
    cg.set({ fen: s.fen, lastMove: s.lastMove, check: s.check ? s.turn : false, turnColor: s.turn });
    cg.setAutoShapes(k === G.key && s.lastMove ? [{ orig: s.lastMove[0], dest: s.lastMove[1], brush: "red" }] : []);
    boardEl.setAttribute("aria-label", `Board after ${mvName(G, k)}${k === G.key ? ", the key move" : ""}`);
  };
  const barTo = (frac, ms) => { prog.style.transition = "none"; prog.style.width = `${frac * 100}%`; void prog.offsetWidth; if (ms) { prog.style.transition = `width ${ms}ms linear`; prog.style.width = "100%"; } };
  const remaining = (G) => (G.key - p) * SPOT_STEP + (p === G.key ? SPOT_HOLD : SPOT_HOLD);
  const total = (G) => (G.key - G.start) * SPOT_STEP + SPOT_HOLD;
  const tick = () => {
    const G = games[i];
    if (!running()) return;
    if (p < G.key) { p++; setPos(G, p); timer = setTimeout(tick, p === G.key ? SPOT_HOLD : SPOT_STEP); }
    else show(i + 1);
  };
  const run = () => { clearTimeout(timer); if (!running()) return; const G = games[i]; barTo(1 - remaining(G) / total(G), remaining(G)); timer = setTimeout(tick, p === G.key ? SPOT_HOLD : SPOT_STEP); };
  const freeze = () => { clearTimeout(timer); timer = null; const w = getComputedStyle(prog).width, W = prog.parentElement.clientWidth; prog.style.transition = "none"; prog.style.width = W ? `${(100 * parseFloat(w)) / W}%` : "0%"; };
  function show(n, { manual = false } = {}) {
    clearTimeout(timer);
    i = (n + games.length) % games.length;
    const G = games[i], g = G.g;
    info.setAttribute("aria-live", manual ? "polite" : "off"); // announce only changes the visitor asked for
    cg.set({ orientation: g.color === "Black" ? "black" : "white", animation: { enabled: false } });
    $("spot-idx").textContent = `${i + 1} / ${games.length}`;
    $("spot-title").textContent = g.title || "Highlight";
    $("spot-meta").textContent = `${g.plat} · ${g.tc} · ${fmtDate(g.date)} · ${g.opp} · ${wonBy(g.term)} in ${g.moves}`;
    $("spot-stickers").innerHTML = (g.stickers || []).slice(0, 3).map((x) => `<span class="chip${/BRILLIANT/.test(x) ? " bril" : ""}">${esc(x)}</span>`).join("");
    $("spot-play").dataset.uid = g.uid;
    $("spot-play").setAttribute("aria-label", `Watch the replay: ${g.title || "highlight"}`);
    // static (paused / reduced motion / manual while held): show the key move; otherwise replay the lead-in
    p = running() ? G.start : G.key;
    setPos(G, p);
    cg.set({ animation: { enabled: true, duration: 220 } });
    barTo(0, 0);
    run();
  }
  const setPaused = (v) => {
    paused = v;
    pauseBtn.setAttribute("aria-pressed", String(paused));
    pauseBtn.textContent = paused ? "Play" : "Pause";
    pauseBtn.setAttribute("aria-label", paused ? "Resume the slideshow" : "Pause the slideshow");
    paused ? freeze() : run();
  };
  $("spot-prev").addEventListener("click", () => show(i - 1, { manual: true }));
  $("spot-next").addEventListener("click", () => show(i + 1, { manual: true }));
  $("spot-play").addEventListener("click", () => { setPaused(true); playGame($("spot-play").dataset.uid); });
  pauseBtn.addEventListener("click", () => setPaused(!paused));
  sp.addEventListener("mouseenter", () => { hover = true; freeze(); });
  sp.addEventListener("mouseleave", () => { hover = false; run(); });
  sp.addEventListener("focusin", () => { hover = true; freeze(); });
  sp.addEventListener("focusout", (e) => { if (!sp.contains(e.relatedTarget)) { hover = false; run(); } });
  document.addEventListener("visibilitychange", () => (document.hidden ? freeze() : run()));
  new IntersectionObserver(([x]) => { onScreen = x.isIntersecting; onScreen ? run() : freeze(); }, { threshold: 0.2 }).observe(sp);
  setPaused(paused);
  show(0);
}

function renderStats(D) {
  const s = D.summary, t = s.totals;
  const score = (100 * (t.wins + t.draws / 2) / t.games).toFixed(1);
  // Wins (3,915), the 13-game streak and the 402 clutch wins already appear on the hero or Clock Chaos.
  const big = [
    [nf(t.games), "rated games", `${nf(t.by_plat["Chess.com"].games)} Chess.com · ${nf(t.by_plat["Lichess"].games)} Lichess`],
    [score + "%", "score overall", "wins + ½ draws, both sites"],
    [nf(s.wins_by.time), "wins on time", "the flag is a finishing move"],
    [nf(s.mates.total), "checkmates", `fastest: ${s.mates.fastest_moves} moves`],
    [nf(s.best_day.wins), "wins in one day", fmtDate(s.best_day.date)],
  ];
  $("stat-big").innerHTML = big.map(([v, l, sub]) => `<div class="stat"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div><div class="s">${esc(sub)}</div></div>`).join("");

  $("formats").innerHTML = s.formats.filter((f) => f.games > 0).map((f) => {
    const w = (100 * f.W) / f.games, d = (100 * f.D) / f.games, l = (100 * f.L) / f.games;
    return `<div class="fmt-row"><div class="nm"><b>${esc(f.plat)}</b><span>${esc(f.tclass)} · ${nf(f.games)} games</span></div>
      <div class="wdl" role="img" aria-label="${f.W} wins, ${f.D} draws, ${f.L} losses" title="${f.W} W · ${f.D} D · ${f.L} L"><i class="w" style="width:${w}%"></i><i class="d" style="width:${d}%"></i><i class="l" style="width:${l}%"></i></div>
      <div class="sc">${f.score}%</div></div>`;
  }).join("") + `<div class="legend"><span><i style="background:#C9A769"></i>wins</span><span><i style="background:#8F9991"></i>draws</span><span><i style="background:#3B2E26"></i>losses</span><span>score = W + ½D</span></div>`;

  // donut
  const wb = s.wins_by, keys = [["time", "On time", "#C9A769"], ["mate", "Checkmate", "#F3EEE4"], ["resign", "Resignation", "#8F9991"], ["abandon", "Abandoned", "#5C534C"]];
  const tot = keys.reduce((a, [k]) => a + (wb[k] || 0), 0);
  let acc = 0; const R = 54, C = 2 * Math.PI * R;
  const arcs = keys.map(([k, , c]) => { const f = (wb[k] || 0) / tot; const seg = `<circle r="${R}" cx="75" cy="75" fill="none" stroke="${c}" stroke-width="26" stroke-dasharray="${f * C} ${C}" stroke-dashoffset="${-acc * C}" transform="rotate(-90 75 75)"/>`; acc += f; return seg; }).join("");
  $("winsby").innerHTML = `<div class="donut-wrap"><svg class="donut" viewBox="0 0 150 150" role="img" aria-label="${keys.map(([k, n]) => `${n}: ${wb[k] || 0}`).join(", ")}">${arcs}<circle r="41" cx="75" cy="75" fill="#0B1410"/><text x="75" y="78" text-anchor="middle" fill="#8F9991" font-size="11" font-family="Jost,sans-serif" letter-spacing="2">HOW</text></svg>
    <div class="donut-legend">${keys.map(([k, n, c]) => `<div><span><i style="background:${c}"></i>${n}</span><b>${nf(wb[k] || 0)} <small>${tot ? Math.round((100 * (wb[k] || 0)) / tot) : 0}%</small></b></div>`).join("")}</div></div>`;

  const P = s.peaks;
  $("peaks").innerHTML = ["chesscom_bullet", "lichess_bullet", "chesscom_blitz", "lichess_blitz"].filter((k) => P[k]).map((k) => {
    const p = P[k], delta = p.current - p.first;
    // NEW PEAK stamp: the peak is the current rating and was set in the last week of the data
    const end = s.period?.end, fresh = end && p.current === p.peak && (Date.parse(end) - Date.parse(p.date)) / 864e5 <= 7;
    const stamp = fresh ? `<span class="peak-stamp" title="New peak ${p.peak}, ${fmtDate(p.date)}">NEW PEAK</span>` : "";
    return `<div class="peak${stamp ? " has-stamp" : ""}"><div><div class="p">${p.peak}${stamp}</div><div class="m">${esc(p.plat)} ${esc(p.tclass)} · peak ${fmtDate(p.date)}</div></div>
      <span class="d" title="Start of 2026 → now">${delta > 0 ? "+" + delta + " in 2026" : "PEAK " + p.peak}</span></div>`;
  }).join("");
}

// Unique default titles from titles_for_template.json, keyed by published game id.
const PERIOD_TITLES = {
  "g-66e3baa9b3": "SIXTY-TWO MOVES TO MATE",       // week winner, 21...Qf2, mate in 62
  "g-b3724bad32": "ROOKS ON THE SECOND RANK",      // month winner, 12...Bxa1, mate in 36
  "g-688a52264e": "THE KING HUNT TO H5",           // month runner-up, 12.Nxd6+, mate in 40
  "g-e9f3b05f94": "NOT ONE INACCURACY",            // year winner, 12...Nd5, resign 49, 98.5%
  "g-06f21ab820": "THE ROOK ENDGAME",              // year runner-up, 57...Rxf6, mate in 71
};
const ENDGAME_TITLES = {
  "g-a0161fd2c8": "SIXTY-FIVE, QUEENS OFF",
  "g-f4079ebb8c": "TWO PROMOTIONS",
  "g-4d6002394d": "SIXTY-ONE MOVES",
};
function periodTitle(it) {
  if (it.title) return it.title;
  if (it.id && PERIOD_TITLES[it.id]) return PERIOD_TITLES[it.id];
  if (brilliantOf(it) && it.key_move?.label) return it.key_move.label;
  if (it.key_move?.label) return it.key_move.label;
  if (it.standout_move?.label) return it.standout_move.label;
  return "THE PICK";
}
function periodStickers(it) {
  const st = [...(it.stickers || [])];
  if (it.accuracy != null && it.accuracy >= 90) st.push(`${it.accuracy}% ACCURACY`);
  const sm = it.standout_move || it.key_move;
  if (sm?.label && sm.by !== "opponent") st.push(sm.label);
  if (it.myclk != null && it.myclk <= 2) st.push(`${it.myclk.toFixed(1)}s LEFT`);
  if (it.opp_rating - it.me >= 200) st.push(`+${it.opp_rating - it.me} UPSET`);
  return st.slice(0, 3);
}

// Games of the Week/Month/Year. Uses the coach's picks when present; otherwise a clearly labelled provisional auto-pick.
function renderGOTW(D) {
  const gp = D.games_of_period;
  const coach = gp && gp.status === "coach";
  const pool = [...REG.values()].filter((g) => g.score != null);
  pool.sort((a, b) => b.score - a.score);
  const used = new Set();
  const take = (arr) => { const r = arr.filter((g) => !used.has(g.uid)).slice(0, 2); r.forEach((g) => used.add(g.uid)); return r; };
  const latest = pool.reduce((m, g) => (g.date > m ? g.date : m), "0000");
  const dayN = (d) => Date.parse(d + "T12:00:00Z") / 864e5;
  const auto = {};
  auto.year = { picks: take(pool), label: "2026 to date" };
  const ym = latest.slice(0, 7);
  let monthPicks = take(pool.filter((g) => g.date.startsWith(ym)));
  auto.month = { picks: monthPicks, label: `${MON[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}` };
  let win = 7, wk = [];
  while (win <= 63) { wk = pool.filter((g) => !used.has(g.uid) && dayN(latest) - dayN(g.date) < win); if (wk.length >= 2) break; win += 7; }
  const wkPicks = take(wk);
  const from = new Date((dayN(latest) - win + 1) * 864e5).toISOString().slice(0, 10);
  auto.week = { picks: wkPicks, label: win === 7 ? `week ending ${fmtDate(latest)}` : `latest standouts · ${fmtDate(from).replace(/, \d{4}/, "")} – ${fmtDate(latest).replace(/, \d{4}/, "")}` };

  const cols = ["week", "month", "year"].map((per) => {
    let items = [], prov = !coach, label = auto[per].label;
    const P = gp?.periods?.[per] || {};
    if (coach) {
      if (P.window) label = P.window;
      for (const slot of ["winner", "runner_up"]) {
        const it = P[slot];
        if (it && it.san) items.push(register(it, { title: periodTitle(it), caption: it.caption || it.note || "", stickers: periodStickers(it) }));
      }
      if (!items.length) { items = auto[per].picks; prov = true; }
    } else items = auto[per].picks;
    const cards = items.map((g, i) => gameCard(g, { tag: `<span class="slot-tag ${i ? "ru" : ""}">${i ? "Runner-up" : "Winner"}</span>`, cls: i ? "runner" : "", prov })).join("");
    return `<div class="period"><div class="period-h"><h3>${esc(P.label || "Game of the " + per[0].toUpperCase() + per.slice(1))}</h3><span>${esc(label)}</span></div>${cards || '<p class="meta">No pick yet.</p>'}</div>`;
  });
  $("gotw-grid").innerHTML = cols.join("");
  $("gotw-note").textContent = coach
    ? (gp.data_note || "Hand-picked winners plus a runner-up for each period.")
    : "Provisional: the official picks haven't landed yet, so these are auto-picked from the highest-scoring highlights in each window. They switch to the official picks as soon as games_of_period.json has them.";
}

const REEL_SHOW = 8;
function renderReel(D) {
  const items = (D.highlights?.items || []).map((h) => REG.get(h.id)).filter(Boolean);
  $("reel-method").textContent = D.highlights?.method || "";
  const cats = [...new Set(items.map((g) => g.category))];
  const NAMES = { upset: "Upsets", swindle: "Escapes", fast_mate: "Fast mates", low_clock: "Low clock", comeback: "Comebacks", pretty_mate: "Pretty mates", sacrifice: "Sacrifices", swing: "Pounces" };
  const count = (c) => items.filter((g) => g.category === c).length;
  $("reel-filters").innerHTML = `<button type="button" class="on" aria-pressed="true" data-f="all">All ${items.length}</button>` + cats.map((c) => `<button type="button" aria-pressed="false" data-f="${esc(c)}">${esc(NAMES[c] || c)} <small>${count(c)}</small></button>`).join("");
  const st = { f: "all", plat: "all", sort: "rank", open: false };
  const SORTS = {
    rank: (a, b) => a.rank - b.rank,
    date: (a, b) => b.date.localeCompare(a.date) || String(b.time || "").localeCompare(String(a.time || "")),
    gap: (a, b) => b.opp_rating - a.opp_rating,
    clock: (a, b) => (a.myclk ?? Infinity) - (b.myclk ?? Infinity),
    short: (a, b) => a.moves - b.moves,
  };
  const draw = () => {
    const list = items.filter((g) => (st.f === "all" || g.category === st.f) && (st.plat === "all" || g.plat === st.plat)).sort(SORTS[st.sort]);
    PLAYLIST = list.map((g) => g.uid);
    $("reel-grid").innerHTML = list.length ? list.map((g) => gameCard(g, { rank: g.rank })).join("") : `<p class="meta empty">No highlights match those filters.</p>`;
    const collapse = list.length > REEL_SHOW && !st.open;
    $("reel-grid").classList.toggle("collapsed", collapse);
    $("reel-more").hidden = list.length <= REEL_SHOW;
    $("reel-more").textContent = st.open ? "Show fewer" : `Show all ${list.length} highlights`;
    $("reel-more").setAttribute("aria-expanded", String(!collapse));
    $("reel-count").textContent = `${list.length} of ${items.length} highlights${st.sort !== "rank" ? " · " + $("reel-sort").selectedOptions[0].text.toLowerCase() : ""}`;
    hydrateMinis($("reel-grid"));
    if (replay.game) {
      document.querySelectorAll(`[data-card="${CSS.escape(replay.game.uid)}"]`).forEach((c) => c.classList.add("playing"));
      const i = PLAYLIST.indexOf(replay.game.uid);
      $("ti-count").textContent = i >= 0 ? `${i + 1} of ${PLAYLIST.length}` : "";
      $("ti-prev").disabled = $("ti-next").disabled = !PLAYLIST.length || (i >= 0 && PLAYLIST.length < 2);
    }
  };
  const press = (box, b) => box.querySelectorAll("button").forEach((x) => { x.classList.toggle("on", x === b); x.setAttribute("aria-pressed", String(x === b)); });
  $("reel-filters").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; press($("reel-filters"), b); st.f = b.dataset.f; st.open = false; draw(); });
  $("reel-plat").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; press($("reel-plat"), b); st.plat = b.dataset.p; st.open = false; draw(); });
  $("reel-sort").addEventListener("change", () => { st.sort = $("reel-sort").value; draw(); });
  $("reel-more").addEventListener("click", () => {
    st.open = !st.open; draw();
    if (!st.open) $("reel-grid").scrollIntoView({ block: "start", behavior: "auto" });
  });
  $("reel-random").addEventListener("click", () => {
    const pool = PLAYLIST.length ? PLAYLIST : items.map((g) => g.uid);
    const others = pool.filter((u) => u !== replay.game?.uid);
    const pick = (others.length ? others : pool)[Math.floor(Math.random() * (others.length || pool.length))];
    if (pick) playGame(pick);
  });
  draw();
  if (items[0]) playGame(items[0].uid, false);
}

function renderChaos(D) {
  const c = D.clock_chaos; if (!c) return;
  const k = c.counts;
  $("chaos-note").textContent = `${k.note} ${D.summary?.minus3?.note || ""}`;
  $("chaos-counts").innerHTML = [[k.wins_le2s, "wins with ≤2 seconds left"], [k.wins_lt1s, "wins with under 1 second"], [k.minus3, "wins after being down 3+ material"], [k.minus3_on_time, "of those, finished on the clock"]]
    .map(([v, l]) => `<div class="cc"><div class="v">${nf(v)}</div><div class="l">${esc(l)}</div></div>`).join("");
  const poster = (g, mode) => {
    const head = mode === "clock" ? `${clk(g)} LEFT · MOVE ${g.moves}` : `DOWN ${Math.abs(g.deficit)} · MOVE ${g.moves}`;
    const big = mode === "clock" ? esc(clk(g)) : minus(g.deficit);
    const sub = mode === "clock" ? `left on his clock · ${wonBy(g.term)}` : `material at worst · ${clk(g)} left · ${wonBy(g.term)}`;
    return `<div class="poster" data-play="${esc(g.uid)}" role="button" tabindex="0" title="Replay this game">
      <div class="ph">${head}</div><div class="big">${big}</div><div class="sub">${esc(sub)}</div>
      <div class="foot">${esc(g.opp)}${g.opp_berserk ? ' <span class="bz">berserked</span>' : ""}<br>${esc(g.plat)} · ${esc(g.tc)} · ${fmtDate(g.date)}<br>${esc(g.opening || "")}${mode === "clock" && g.deficit <= -3 ? ` · also ${minus(g.deficit)} material` : ""} · Replay</div></div>`;
  };
  $("wall-lowest").innerHTML = c.lowest.map((g) => poster(REG.get(g._uid), "clock")).join("");
  $("wall-minus3").innerHTML = c.minus3.map((g) => poster(REG.get(g._uid), "minus3")).join("");
  document.querySelectorAll(".poster").forEach((p) => p.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); playGame(p.dataset.play); } }));
}

function renderOpenings(D) {
  const o = D.openings; if (!o) return;
  $("open-note").textContent = o.note;
  const row = (f, i) => `<div class="op"><div class="medal">${i + 1}</div><div><h4>${esc(f.label || f.family)}</h4>
      <div class="bar"><i style="width:${f.score}%"></i></div><div class="m">${nf(f.games)} games · ${nf(f.W)} wins</div></div>
      <div class="sc">${f.score}%<small>score</small></div></div>`;
  $("open-white").innerHTML = (o.best.White || []).map(row).join("");
  $("open-black").innerHTML = (o.best.Black || []).map(row).join("");
  $("open-most").innerHTML = (o.most_wins || []).map((f) => `<div class="wh"><div class="v">${nf(f.W)}</div><div class="l">wins · ${esc(f.label || f.family)}</div><div class="s">as ${esc(f.color)} · ${nf(f.games)} games</div></div>`).join("");
}

function renderRatings(D) {
  const R = D.rating_timeline; if (!R) return;
  const CB = R.peaks?.chesscom_bullet;
  if (CB) $("rating-hero").innerHTML = `<div class="rh-l"><span class="rh-k">Chess.com bullet · 2026</span><span class="rh-v">${CB.first} <i>→</i> <b>${CB.current}</b></span></div><div class="rh-badges"><span class="chip">+${CB.current - CB.first} THIS YEAR</span><span class="chip">${nf(CB.games)} GAMES</span></div>`;
  $("rating-note").textContent = `${R.note} Chess.com and Lichess use different rating pools, so the lines aren't directly comparable. Chess.com bullet is shown by default; tap the chips to add the others.`;
  // Trend: trailing 30-day mean of the daily closing ratings (needs 3+ closes in the window).
  // A 500-game moving average would need one rating per game; the published timeline has one closing rating per day played.
  const TREND_DAYS = 30, TREND_MIN = 3;
  const trendOf = (pts) => pts.map((pt, i) => {
    const t = Date.parse(pt[0]), win = [];
    for (let j = i; j >= 0 && t - Date.parse(pts[j][0]) < TREND_DAYS * 864e5; j--) win.push(pts[j][1]);
    return win.length >= TREND_MIN ? [pt[0], win.reduce((a, b) => a + b, 0) / win.length] : null;
  }).filter(Boolean);
  let showTrend = true, kx = -1;
  $("rating-foot").textContent = `Dashed line: ${TREND_DAYS}-day rolling average of the daily closing ratings (shown once ${TREND_MIN}+ days are in the window). A 500-game moving average isn't possible from the published data, which stores one closing rating per day rather than one per game.`;
  const STY = { "Chess.com bullet": ["#C9A769", "", "chesscom_bullet"], "Lichess bullet": ["#F3EEE4", "", "lichess_bullet"], "Chess.com blitz": ["#8F9991", "7 5", "chesscom_blitz"], "Lichess blitz": ["#5C534C", "7 5", "lichess_blitz"] };
  const names = Object.keys(R.series).sort((a, b) => Object.keys(STY).indexOf(a) - Object.keys(STY).indexOf(b));
  // Chess.com bullet is the featured line; the others are optional, secondary toggles (off by default).
  const FEATURED = "Chess.com bullet";
  const on = new Set(names.includes(FEATURED) ? [FEATURED] : names.slice(0, 1));
  const svg = $("rating-chart"), tip = $("rating-tip");
  // phones get a narrower viewBox (bigger type, taller plot); desktop a wide one
  const narrow = (svg.parentElement.clientWidth || 1000) < 640;
  const W = narrow ? 520 : 1000, H = narrow ? 460 : 440, fs = narrow ? 1.35 : 1;
  const m = narrow ? { l: 46, r: 16, t: 54, b: 34 } : { l: 52, r: 70, t: 20, b: 36 };
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const t0 = Date.parse(R.period.start), t1 = Date.parse(R.period.end);
  const X = (d) => m.l + ((Date.parse(d) - t0) / (t1 - t0)) * (W - m.l - m.r);
  const draw = () => {
    const vis = names.filter((n) => on.has(n));
    const vals = vis.flatMap((n) => R.series[n].map((p) => p[1]));
    // Include published peaks in the scale so a peak above the last daily close (1763 vs 1754) still plots.
    for (const n of vis) { const P = R.peaks?.[STY[n]?.[2]]; if (P?.peak != null) vals.push(P.peak); }
    let lo = Math.floor((Math.min(...vals) - 30) / 100) * 100, hi = Math.ceil((Math.max(...vals) + 30) / 100) * 100;
    if (!vals.length) { lo = 1000; hi = 2000; }
    const Y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
    let g = `<defs><linearGradient id="rc-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#C9A769" stop-opacity=".35"/><stop offset="1" stop-color="#C9A769" stop-opacity="0"/></linearGradient></defs>`;
    svg._skipLast = new Set();
    for (let v = lo; v <= hi; v += 100) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="rgba(201,167,105,.22)"/><text x="${m.l - 8}" y="${Y(v) + 4}" text-anchor="end" fill="#8F9991" font-size="${12 * fs}" font-family="Jost,sans-serif" font-variant="tabular-nums">${v}</text>`;
    const s0 = new Date(R.period.start), s1 = new Date(R.period.end);
    for (let d = new Date(Date.UTC(s0.getUTCFullYear(), s0.getUTCMonth(), 1)); d <= s1; d.setUTCMonth(d.getUTCMonth() + 1)) {
      const iso = d.toISOString().slice(0, 10), x = X(iso);
      if (narrow && d.getUTCMonth() % 2) { g += `<line x1="${x}" x2="${x}" y1="${m.t}" y2="${H - m.b}" stroke="rgba(201,167,105,.12)"/>`; continue; }
      g += `<line x1="${x}" x2="${x}" y1="${m.t}" y2="${H - m.b}" stroke="rgba(201,167,105,.16)"/><text x="${x + 4}" y="${H - m.b + 20}" fill="#8F9991" font-size="${12 * fs}" font-family="Jost,sans-serif">${MON[d.getUTCMonth()]}</text>`;
    }
    for (const n of vis) {
      const [c, dash, pk] = STY[n] || ["#aaa", "", null];
      const pts = R.series[n];
      const d = pts.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(" ");
      const feat = n === FEATURED;
      if (feat) { const area = `${d} L${X(pts[pts.length - 1][0]).toFixed(1)} ${H - m.b} L${X(pts[0][0]).toFixed(1)} ${H - m.b} Z`; g += `<path d="${area}" fill="url(#rc-grad)"/>`; }
      g += `<path class="rline" d="${d}" fill="none" stroke="#000" stroke-width="${feat ? 9 : 6}" stroke-linejoin="round" opacity=".6"/><path class="rline ${feat ? "featured" : ""}" data-series="${esc(n)}" d="${d}" fill="none" stroke="${c}" stroke-width="${feat ? 4.5 : 2.4}" stroke-linejoin="round" stroke-dasharray="${dash}" opacity="${feat ? 1 : .8}"/>`;
      const P = R.peaks?.[pk];
      if (P) {
        // Plot the published peak field, even when that rating is not a daily close (1763 on Nov 17; close was 1602).
        const onLine = pts.find((p) => p[0] === P.date && p[1] === P.peak);
        const px = X(P.date), py = Y(P.peak);
        const feat = n === FEATURED, nearEnd = px > W - m.r - 120;
        const labY = py < m.t + 36 ? py + (feat ? 28 : 20) : py - (feat ? 22 : 14);
        g += `<circle class="${feat ? "peak-dot" : ""}" data-peak="${P.peak}" cx="${px}" cy="${py}" r="${feat ? 8 : 5}" fill="${c}" stroke="#0B1410" stroke-width="2"/>`
          + `<text x="${nearEnd ? px - 14 : px}" y="${labY}" text-anchor="${nearEnd ? "end" : "middle"}" fill="${c}" font-size="${(feat ? 16 : 12) * fs}" font-family="Jost,sans-serif" font-variant="tabular-nums" letter-spacing=".08em">PEAK ${P.peak}${feat ? " · " + fmtDate(P.date).replace(/, \d{4}/, "") : ""}</text>`;
        if (onLine && onLine === pts[pts.length - 1]) { svg._skipLast = (svg._skipLast || new Set()).add(n); }
      }
      const last = pts[pts.length - 1];
      if (!(svg._skipLast && svg._skipLast.has(n))) g += `<text x="${X(last[0]) + 8}" y="${Y(last[1]) + 4}" fill="${c}" font-size="${13 * fs}" font-family="Jost,sans-serif" font-variant="tabular-nums">${last[1]}</text>`;
    }
    if (showTrend) for (const n of vis) {
      const tr = trendOf(R.series[n]); if (tr.length < 2) continue;
      const c = (STY[n] || ["#aaa"])[0];
      g += `<path class="rtrend" d="${tr.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(" ")}" fill="none" stroke="${n === FEATURED ? "#f4ead6" : c}" stroke-width="${n === FEATURED ? 2.2 : 1.6}" stroke-dasharray="2 6" stroke-linecap="round" opacity=".9"/>`;
    }
    g += `<line id="rc-x" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" stroke="#f4ead6" stroke-dasharray="3 3" opacity="0"/>`;
    svg.innerHTML = g;
    svg._Y = Y;
  };
  $("rating-chips").innerHTML = `<span class="chips-l">Add lines:</span>` + names.map((n) => `<button type="button" data-s="${esc(n)}" aria-pressed="${on.has(n)}" class="${on.has(n) ? "" : "off"}"><i style="background:${STY[n]?.[0] || "#aaa"}"></i>${esc(n)}</button>`).join("")
    + `<button type="button" data-trend="1" aria-pressed="true" class="trend-chip"><i></i>${TREND_DAYS}-day trend</button>`;
  $("rating-chips").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    kx = -1;
    if (b.dataset.trend) { showTrend = !showTrend; b.classList.toggle("off", !showTrend); b.setAttribute("aria-pressed", String(showTrend)); draw(); return; }
    const n = b.dataset.s; if (on.has(n) && on.size > 1) on.delete(n); else on.add(n);
    b.classList.toggle("off", !on.has(n)); b.setAttribute("aria-pressed", String(on.has(n))); draw();
  });
  const move = (clientX) => {
    const r = svg.getBoundingClientRect();
    showAt(((clientX - r.left) / r.width) * W);
  };
  const showAt = (x) => {
    const r = svg.getBoundingClientRect();
    if (x < m.l || x > W - m.r) { tip.style.opacity = 0; return; }
    const t = t0 + ((x - m.l) / (W - m.l - m.r)) * (t1 - t0);
    const iso = new Date(t).toISOString().slice(0, 10);
    const rows = names.filter((n) => on.has(n)).map((n) => { const pts = R.series[n]; let v = null; for (const p of pts) { if (p[0] <= iso) v = p; else break; } return v ? `<div><b style="color:${STY[n][0] === "#f4ead6" ? "#000" : STY[n][0]}">■</b> ${esc(n)}: <b>${v[1]}</b></div>` : ""; }).join("");
    tip.innerHTML = `<b>${fmtDate(iso)}</b>${rows}`;
    tip.style.opacity = 1;
    const px = (x / W) * r.width;
    tip.style.left = Math.min(r.width - 200, Math.max(0, px + 14)) + "px"; tip.style.top = "16px";
    const l = svg.querySelector("#rc-x"); l.setAttribute("x1", x); l.setAttribute("x2", x); l.setAttribute("opacity", ".6");
  };
  svg.addEventListener("mousemove", (e) => move(e.clientX));
  svg.addEventListener("touchmove", (e) => move(e.touches[0].clientX), { passive: true });
  svg.addEventListener("mouseleave", () => { tip.style.opacity = 0; svg.querySelector("#rc-x")?.setAttribute("opacity", 0); });
  // keyboard: step through the days that have a closing rating on any visible line
  svg.addEventListener("keydown", (e) => {
    const days = [...new Set(names.filter((n) => on.has(n)).flatMap((n) => R.series[n].map((p) => p[0])))].sort();
    if (!days.length || !/^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) return;
    e.preventDefault();
    kx = e.key === "Home" ? 0 : e.key === "End" ? days.length - 1 : Math.max(0, Math.min(days.length - 1, (kx < 0 ? days.length : kx) + (e.key === "ArrowRight" ? 1 : -1)));
    showAt(X(days[kx]));
  });
  svg.addEventListener("blur", () => { tip.style.opacity = 0; svg.querySelector("#rc-x")?.setAttribute("opacity", 0); });
  draw();
  renderMonthly(R, FEATURED, STY[FEATURED]?.[0] || "#C9A769");
  $("climb-cards").innerHTML = Object.entries(STY).filter(([n, s]) => R.peaks?.[s[2]]).map(([n, s]) => {
    const p = R.peaks[s[2]], d = p.current - p.first;
    return `<div class="climb" style="--c:${s[0]}"><div class="t">${esc(n)}</div><div class="v">${p.current}</div><div class="s">started 2026 at ${p.first} · 2026 peak ${p.peak}</div>${d > 0 ? `<div class="up">▲ +${d} this year</div>` : `<div class="up">2026 peak ${p.peak} on ${fmtDate(p.date)}</div>`}</div>`;
  }).join("");
}

// Month-by-month net change of the featured line: last closing rating of each month minus the previous month's last close
// (the first month is measured from its first close). Pure arithmetic on rating_timeline.json.
function renderMonthly(R, name, color) {
  const pts = R.series?.[name], el = $("rating-monthly");
  if (!pts || pts.length < 2) { el.hidden = true; return; }
  const byM = new Map();
  for (const [d, v] of pts) { const k = d.slice(0, 7); if (!byM.has(k)) byM.set(k, { first: v, last: v, days: 0 }); const o = byM.get(k); o.last = v; o.days++; }
  let prev = null;
  const rows = [...byM.entries()].map(([k, o]) => { const d = o.last - (prev ?? o.first); prev = o.last; return { k, d, close: o.last, days: o.days }; });
  const best = rows.reduce((a, b) => (b.d > a.d ? b : a)), max = Math.max(...rows.map((r) => Math.abs(r.d)), 1);
  const lab = (k) => `${MON[+k.slice(5, 7) - 1]}`;
  el.innerHTML = `<h3>Month by month <small>${esc(name)}, net rating change</small></h3>
    <p class="how">Each bar is the month's last closing rating minus the previous month's (the first month counts from its first close). Best month: <b>${lab(best.k)} ${best.d > 0 ? "+" : ""}${best.d}</b>.</p>
    <div class="mbars${rows.some((r) => r.d < 0) ? "" : " noneg"}" role="list">${rows.map((r) => `<div class="mb${r.k === best.k ? " best" : ""}${r.d < 0 ? " neg" : ""}" role="listitem" aria-label="${lab(r.k)}: ${r.d >= 0 ? "+" : "−"}${Math.abs(r.d)}, closed at ${r.close}">
      <span class="mv">${r.d > 0 ? "+" : r.d < 0 ? "−" : ""}${Math.abs(r.d)}</span>
      <div class="mtrack"><div class="mhalf mup">${r.d > 0 ? `<i class="pos" style="--h:${((r.d / max) * 100).toFixed(1)}%;--c:${color}"></i>` : ""}</div><div class="mhalf mdn">${r.d < 0 ? `<i class="neg" style="--h:${Math.min(100, (-2 * r.d / max) * 100).toFixed(1)}%"></i>` : ""}</div></div>
      <span class="ml">${lab(r.k)}</span><span class="mc">${r.close}</span></div>`).join("")}</div>`;
}

function renderHeat(D) {
  const H = D.heatmap; if (!H) return;
  $("heat-note").textContent = H.note;
  const cell = new Map(H.cells.map((c) => [`${c.wd}-${c.hr}`, c]));
  const best = new Set((H.best || []).map((c) => `${c.wd}-${c.hr}`));
  const maxW = Math.max(...H.cells.map((c) => c.wins));
  let html = `<div></div>` + Array.from({ length: 24 }, (_, h) => `<div class="hh">${h % 3 === 0 ? hr12(h) : ""}</div>`).join("");
  for (let wd = 0; wd < 7; wd++) {
    html += `<div class="hl">${DAYS[wd]}</div>`;
    for (let h = 0; h < 24; h++) {
      const c = cell.get(`${wd}-${h}`);
      const t = c ? c.wins / maxW : 0;
      const bg = c ? `rgba(201,167,105,${(0.1 + 0.9 * Math.pow(t, 0.8)).toFixed(3)})` : "";
      const desc = `${DAYS[wd]} ${hr12(h)} ET: ${c ? `${c.wins} wins from ${c.games} games, ${c.score}% score` : "no games"}${best.has(`${wd}-${h}`) ? ", one of the best slots" : ""}`;
      html += `<div class="c ${best.has(`${wd}-${h}`) ? "best" : ""}" data-k="${wd}-${h}" role="button" tabindex="${wd === 0 && h === 0 ? 0 : -1}" aria-label="${desc}" style="${bg ? "background:" + bg : ""}" title="${desc}"></div>`;
    }
  }
  $("heat-grid").innerHTML = html;
  $("heat-grid").insertAdjacentHTML("afterend", "");
  document.querySelector(".heat-scroll").insertAdjacentHTML("afterend", `<div class="heat-legend">fewer wins <i style="background:rgba(201,167,105,.18)"></i><i style="background:rgba(201,167,105,.4)"></i><i style="background:rgba(201,167,105,.7)"></i><i style="background:#C9A769"></i> more wins · mark = best score % (with enough games)</div>`);
  const show = (k, el) => {
    const c = cell.get(k); const [wd, h] = k.split("-").map(Number);
    $("heat-grid").querySelectorAll(".sel").forEach((x) => x.classList.remove("sel")); el.classList.add("sel");
    $("heat-detail").textContent = c ? `${DAYS[wd]} ${hr12(h)}–${hr12((h + 1) % 24)} ET · ${c.wins} wins from ${c.games} games · ${c.score}% score` : `${DAYS[wd]} ${hr12(h)} ET · off the clock (no games)`;
  };
  $("heat-grid").addEventListener("mouseover", (e) => { const el = e.target.closest(".c"); if (el) show(el.dataset.k, el); });
  $("heat-grid").addEventListener("click", (e) => { const el = e.target.closest(".c"); if (el) show(el.dataset.k, el); });
  $("heat-grid").addEventListener("focusin", (e) => { const el = e.target.closest(".c"); if (el) show(el.dataset.k, el); });
  $("heat-grid").addEventListener("keydown", (e) => {
    const el = e.target.closest(".c"); if (!el) return;
    let [wd, h] = el.dataset.k.split("-").map(Number);
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); show(el.dataset.k, el); return; }
    const mv = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0], Home: [0, -h], End: [0, 23 - h] }[e.key];
    if (!mv) return;
    e.preventDefault();
    wd = Math.max(0, Math.min(6, wd + mv[0])); h = Math.max(0, Math.min(23, h + mv[1]));
    const nx = $("heat-grid").querySelector(`[data-k="${wd}-${h}"]`);
    el.tabIndex = -1; nx.tabIndex = 0; nx.focus();
  });
  $("heat-best").innerHTML = (H.best || []).map((c) => `<div class="hb"><b>${DAYS[c.wd].toUpperCase()} ${hr12(c.hr).toUpperCase()}</b>${c.wins} wins · ${c.score}% score</div>`).join("");
}

function renderUpsets(D) {
  const U = D.upsets; if (!U) return;
  $("upset-note").textContent = U.note;
  const items = [...U.items].sort((a, b) => b.gap - a.gap).map((u) => REG.get(u.id || u._uid));
  const [u1, ...rest] = items;
  const base = baseSeconds(u1.tc);
  const bz = u1.opp_berserk ? `<span class="note">Footnote: the opponent berserked (${base / 2}s vs his ${base}s)</span>` : "";
  let html = `<article class="u1" data-card="${esc(u1.uid)}"><span class="num">#1 UPSET OF 2026</span><div class="gap">+${u1.gap}</div>
    <div class="vs"><b>${esc(u1.opp)}</b> as ${esc(u1.color)} (${u1.me})</div>
    <div class="meta" style="color:#D9C9A8">${esc(metaLine(u1))} · ${esc(wonBy(u1.term))} in ${u1.moves} · ${esc(u1.opening || "")}</div>
    <p class="cap">${esc(u1.caption || "")}</p>${bz}<button class="btn" data-play="${esc(u1.uid)}">Replay the upset</button></article>`;
  html += `<div class="u-rest">` + rest.map((u, i) => `<article class="ux" data-card="${esc(u.uid)}"><div class="rk">#${i + 2}</div><div><div class="g">+${u.gap}</div><div class="d"><b>${esc(u.opp)}</b><br>${esc(u.plat)} ${esc(u.tc)} · ${fmtDate(u.date)} · ${esc(TERM[u.term] || u.term)} in ${u.moves}${u.opp_berserk ? " · opp berserked" : ""}</div></div><button class="btn" data-play="${esc(u.uid)}">Replay</button></article>`).join("") + `</div>`;
  $("upset-list").innerHTML = html;
}

function renderGrind(D) {
  const E = D.endgame; if (!E || !E.items?.length) { $("grind").style.display = "none"; return; }
  $("grind-note").textContent = `${nf(E.count)} wins in 2026 where the queens came off and he still brought it home. ${E.note}`;
  $("grind-list").innerHTML = E.items.map((e) => gameCard(REG.get(e.id || e._uid))).join("");
  hydrateMinis($("grind-list"));
}

// From the vault: hand-picked pre-2026 games. Registered for replay only; never part of stats or the 2026 pools.
function renderVault(D) {
  const V = D.vault, games = (V?.games || []).filter((g) => g && g.san && g.san.length);
  const sec = $("vault");
  if (!games.length) { sec.style.display = "none"; return; }
  $("vault-note").textContent = V.note || "Hand-picked games from before 2026. Not counted in any 2026 stats.";
  $("vault-list").innerHTML = games.map((v, i) => {
    const g = register({ ...v, id: v.id || `vault-${i + 1}` }, { title: v.title || "From the vault", stickers: [...(v.accuracy != null ? [`${v.accuracy}% ACCURACY`] : [])] });
    delete g.score; // keep it out of the Game-of-the-Period pools
    const year = String(g.date || "").slice(0, 4);
    const km = g.key_move?.label ? `${g.key_move.label}${brilliantPlies(g).has(g.key_ply) ? "!!" : ""}` : "";
    return `<article class="vault-card gcard" data-card="${esc(g.uid)}">
      <div class="vault-stamp">FROM THE VAULT · ${esc(year)}</div>
      <div class="vault-body">${mini(g)}<div>
        <h4>${esc(g.title)}</h4>
        <div class="meta">${esc(`${g.plat} · ${g.tclass} ${g.tc} · ${fmtDate(g.date)}`)}<br>${esc(resultLine(g))}<br>${esc(g.opening || "")}</div>
        <div class="vault-chips">${(g.stickers || []).map((s) => `<span class="chip${/BRILLIANT/.test(s) ? " bril" : ""}">${esc(s)}</span>`).join("")}</div>
      </div></div>
      <p class="cap">${esc(g.caption || "")}</p>
      <div class="row"><span class="meta">${g.excluded_from_stats ? "Archive piece · not in 2026 stats" : ""}</span><button class="btn" data-play="${esc(g.uid)}">Replay${km ? ` · <span class="mv">${esc(km)}</span>` : ""}</button></div>
    </article>`;
  }).join("");
  hydrateMinis($("vault-list"));
}

// ---------- Brilliant Moves showcase (data/brilliant_moves.json) ----------
// Never reads the `opponent` field: opponents render only as "Opponent (rating)".
const BM_SHOW = 6;
const BM_RES = { W: "Won", L: "Lost", D: "Draw" };
function bmDest(it) {
  try { const c = new Chess(it.fen); const m = c.move(it.move_san); return { from: m.from, to: m.to, after: c.fen() }; } catch { return null; }
}
function renderBrilliant(D) {
  const B = D.brilliant_moves, sec = $("brilliant");
  const raw = (B?.items || []).filter((x) => x && x.fen && x.move_san);
  // Keep the file's order. If any non-wins are present, show wins first without otherwise reordering
  // (so 28.Ra1 on Nov 16 can sit ahead of later-dated cards, as the file specifies).
  const items = raw.filter((x) => x.result === "W").concat(raw.filter((x) => x.result !== "W"));
  // headline: Chess.com's lifetime brilliancy tally. A `count` that is just the number of items is not that tally, so fall back to 222.
  const c = Number(B?.count);
  $("bm-num").textContent = nf(Number.isFinite(c) && c > items.length ? c : 222);
  if (!items.length) { $("bm-grid").innerHTML = ""; return; }
  $("bm-grid").innerHTML = items.map((it, i) => {
    const year = String(it.date || "").slice(0, 4);
    const old = year && year < "2026";
    const opp = `vs\u00a0Opponent\u00a0(${Number.isFinite(Number(it.opponent_rating)) ? Number(it.opponent_rating) : "?"})`;
    // result is secondary: wins get a short "Won by …", losses/draws stay small and neutral; `how` is optional (null hides it)
    const how = typeof it.how === "string" && it.how.trim() ? it.how.trim() : "";
    const howTxt = how ? ` by ${how === "resigned" ? "resignation" : how === "checkmated" ? "checkmate" : how}` : "";
    const resWord = BM_RES[it.result] || "";
    const res = resWord ? (it.result === "W" ? resWord + howTxt : resWord) : "";
    const label = it.move_label || it.move_san;
    const year4 = /^\d{4}-/.test(String(it.date || "")) ? it.date : "";
    return `<article class="bm-card${i >= BM_SHOW ? " bm-extra" : ""}"${i >= BM_SHOW ? " hidden" : ""} data-bm="${i}">
      ${old ? `<span class="bm-year">${esc(year)}</span>` : ""}
      <div class="bm-board" data-bm-board="${i}"></div>
      <div class="bm-body">
        <div class="bm-move">${esc(label)}<span class="bm-bang">!!</span></div>
        <span class="chip bril">BRILLIANT</span>
        <div class="bm-meta"><b>${esc(opp)}</b>${res ? ` · <span class="bm-res${it.result === "W" ? "" : " bm-res-n"}">${esc(res)}</span>` : ""}${(year4 || it.time_class) ? "<br>" : ""}${year4 ? esc(fmtDate(year4)) : ""}${year4 && it.time_class ? " · " : ""}${it.time_class ? esc(it.time_class) : ""}</div>
        ${typeof it.why === "string" && it.why ? `<p class="bm-why">${esc(it.why)}</p>` : ""}
      </div>
    </article>`;
  }).join("");
  // Boards render eagerly (at most ~20 tiny viewOnly boards), not via a lazy IntersectionObserver: lazy rendering left
  // cards far below the fold (e.g. card 6 on a 390px phone) empty until scrolled, and in full-page/element captures.
  // Cards hidden behind "More brilliancies" are drawn when they are revealed, since a display:none board has no size.
  const draw = (el) => {
    if (el.dataset.drawn) return;
    const it = items[+el.dataset.bmBoard], mv = bmDest(it);
    const fen = it.fen_after || mv?.after || it.fen;
    const cg = miniBoard(el, fen, it.my_color === "black" ? "black" : "white");
    if (mv) cg.set({ highlight: { lastMove: false, custom: new Map([[mv.from, "bm-from"], [mv.to, "bm-to"]]) } });
    el.dataset.drawn = "1";
  };
  const drawVisible = () => $("bm-grid").querySelectorAll(".bm-card:not([hidden]) [data-bm-board]").forEach(draw);
  drawVisible();
  const more = $("bm-more"), extra = items.length - BM_SHOW;
  if (extra > 0) {
    more.hidden = false; more.textContent = `More brilliancies (+${extra})`;
    more.onclick = () => {
      const open = more.dataset.open !== "1";
      $("bm-grid").querySelectorAll(".bm-extra").forEach((el) => { el.hidden = !open; });
      more.dataset.open = open ? "1" : "0";
      more.textContent = open ? "Show fewer" : `More brilliancies (+${extra})`;
      if (open) requestAnimationFrame(drawVisible);
    };
  }
}

// ---------- Rosen Score (data/rosen_score.json) — all-time Chess.com numbers, kept out of every 2026 stat ----------
const RS_SHOW = 6;
const RS_WHY = {
  "Stalemate Tricks": "Lost position? Stalemate. Half a point out of thin air.",
  "Flag Opponent Who Had Mate in 1": "They had mate in one. The clock had other plans.",
  "Clutch Pawn": "One little pawn left on the board, and it made the flag count.",
  "Connect 5": "Five pawns holding hands in a row.",
  "Oh No My Queen": "The signature Rosen queen \u2018blunder\u2019 that was a trap all along.",
  "Checkmate with a Pawn": "The humblest piece delivers the final blow.",
  "Checkmate with 0.1 seconds": "Mate with a tenth of a second on the clock.",
  "Pawn Diamond": "Four pawns in a perfect diamond.",
  "Smothered Mate": "The king boxed in by his own army, then a knight.",
  "Checkmate with King": "The king walks up and finishes it himself.",
  "g5#": "Mate on g5. Exactly as silly as it sounds.",
  "Double-Check Checkmate": "Two checks at once, no way out.",
  "Promote a Pawn within 8 Moves": "From pawn to queen before move 8.",
  "Pawn X": "Five pawns drawn into an X.",
  "Pawn Cube": "A tidy 2\u00d72 block of pawns.",
  "Royal Family Fork": "One knight hitting king and queen (and more) at once.",
  "Checkmate in 3 Moves": "Game over by move three. Blink and you missed it.",
  "Checkmate in 4 Moves": "Four moves, one queen, zero mercy.",
  "No Captures before Move 30": "Thirty moves of polite staring. Nobody takes anything.",
  "Win with Insufficient Material": "Can\u2019t mate, didn\u2019t need to: the clock did it.",
  "Lefong": "Opponent left the fianchetto bishop hanging; Bxg7 grabs it, +5.7. Free real estate.",
};

const RS_MISSED = "Flag Opponent Who Had Mate in 1"; // key_move_san is the opponent's missed mate
const RS_RES = { win: "won", loss: "lost", draw: "draw", W: "won", L: "lost", D: "draw" };
function rsExample(ex, feat) {
  const missed = feat === RS_MISSED;
  const opp = `vs\u00a0Opponent\u00a0(${Number.isFinite(Number(ex.opponent_rating)) ? Number(ex.opponent_rating) : "?"})`;
  const res = RS_RES[ex.result] || "";
  const d = /^\d{4}-\d\d-\d\d$/.test(ex.date || "") ? fmtDate(ex.date) : "";
  const mv = ex.key_move_san ? (missed ? `<span class="rs-missed">${esc(ex.key_move_san)}</span>` : esc(ex.key_move_san)) : "";
  const site = /lichess/i.test(ex.site || "") ? "LICHESS" : /chess\.com/i.test(ex.site || "") ? "CHESS.COM" : "";
  return `<div class="rs-ex">
      <div class="bm-board rs-board" data-rs-board="${esc(feat)}"></div>
      <div class="rs-exbody">${site ? `<span class="rs-site">${site}</span>` : ""}${mv ? `<div class="rs-mv">${mv}</div>` : ""}
        ${typeof ex.caption === "string" && ex.caption ? `<p class="rs-cap2">${esc(ex.caption)}</p>` : ""}
        <div class="bm-meta"><b>${esc(opp)}</b>${res ? ` · <span class="bm-res-n">${esc(res)}</span>` : ""}${d || ex.time_class ? "<br>" : ""}${esc(d)}${d && ex.time_class ? " · " : ""}${esc(ex.time_class || "")}</div>
      </div></div>`;
}
function drawRsBoard(el, ex) {
  if (!ex || el.dataset.drawn) return;
  const missed = ex.feat === RS_MISSED;
  let from, to, after = null;
  try { const c = new Chess(ex.fen); const m = c.move(ex.key_move_san); from = m.from; to = m.to; after = c.fen(); } catch { /* show the position only */ }
  // a missed mate never happened: show the position before it, with the move marked in red; otherwise show the result of the move in teal
  const fen = missed || !after ? ex.fen : after;
  const cg = miniBoard(el, fen, ex.my_color === "black" ? "black" : "white");
  const hl = new Map();
  if (from) hl.set(from, missed ? "rs-miss-from" : "bm-from");
  if (to) hl.set(to, missed ? "rs-miss-to" : "bm-to");
  if (hl.size) cg.set({ highlight: { lastMove: false, custom: hl } });
  el.dataset.drawn = "1";
}
function renderRosen(D) {
  const R = D.rosen_score, sec = $("rosen");
  // per_feat (combined + per-site) is preferred; the old flat `accomplishments` map still works
  const PF = Array.isArray(R?.per_feat) && R.per_feat.length
    ? R.per_feat.map((f) => ({ k: f.feat, v: Number(f.combined ?? (Number(f.chesscom) || 0) + (Number(f.lichess) || 0)), cc: f.chesscom, li: f.lichess }))
    : Object.entries(R?.accomplishments || {}).map(([k, v]) => ({ k, v: Number(v) }));
  const feats = PF.filter((f) => f.k && f.v > 0).sort((a, b) => b.v - a.v || a.k.localeCompare(b.k));
  // Stalemate Tricks is always a draw by rule; never let it take first place on count alone.
  if (feats[0]?.k === "Stalemate Tricks" && feats.length > 1) {
    const [st, ...rest] = feats;
    feats.length = 0;
    feats.push(rest[0], st, ...rest.slice(1));
  }
  if (!R || !feats.length) { sec.style.display = "none"; return; }
  const T = R.totals || {}, C = T.combined || {};
  const total = Number(C.trophies ?? R.total_trophies) || feats.reduce((a, f) => a + f.v, 0);
  const done = Number(C.goals_completed ?? R.goals_completed) || feats.length, all = Number(R.goals_total) || 63;
  const games = Number(C.games_analyzed ?? R.games_analyzed) || 0;
  $("rs-num").textContent = nf(total);
  $("rs-goals-txt").textContent = `${done} / ${all} feats`;
  $("rs-fill").style.width = `${Math.min(100, (100 * done) / all)}%`;
  $("rs-split").textContent = T.chesscom && T.lichess ? `Chess.com ${nf(T.chesscom.trophies)} · Lichess ${nf(T.lichess.trophies)}` : "";
  const both = !!(T.chesscom && T.lichess);
  const asOf = /^\d{4}-\d\d-\d\d$/.test(R.as_of || "") ? fmtDate(R.as_of) : "";
  const asMon = /^\d{4}-\d\d/.test(R.as_of || "") ? `${MON[+R.as_of.slice(5, 7) - 1]} ${R.as_of.slice(0, 4)}` : "";
  $("rs-cap").innerHTML = `per <a href="https://rosenscore.com" target="_blank" rel="noopener">rosenscore.com</a> rules${games ? `, ${nf(games)} games on ${both ? "Chess.com + Lichess" : "Chess.com"}` : ""}${asMon ? `, ${esc(asMon)}` : ""}`;
  // one example game per feat (data/rosen_examples.json, or rosen_score.examples); never reads opponent names
  const EX = new Map((Array.isArray(D.rosen_examples) ? D.rosen_examples : D.rosen_examples?.items || R.examples || [])
    .filter((x) => x && x.feat && x.fen).map((x) => [x.feat, x]));
  $("rs-grid").innerHTML = feats.map(({ k, v, cc, li }, i) => {
    const ex = EX.get(k);
    const split = cc != null || li != null ? `<div class="rs-sitesplit">Chess.com ${nf(cc || 0)} · Lichess ${nf(li || 0)}</div>` : "";
    return `<div class="rs-card${i < 3 ? " rs-top" : ""}${i >= RS_SHOW ? " rs-extra" : ""}"${i >= RS_SHOW ? " hidden" : ""}>
      ${i < 3 ? `<span class="rs-rank">#${i + 1}</span>` : ""}
      <div class="rs-head"><div class="rs-n">${nf(v)}<small>×</small></div>
      <div><div class="rs-k">${esc(k)}</div>${split}${RS_WHY[k] ? `<div class="rs-w">${esc(RS_WHY[k])}</div>` : ""}</div></div>
      ${ex ? rsExample(ex, k) : ""}</div>`;
  }).join("");
  const drawRs = () => $("rs-grid").querySelectorAll(".rs-card:not([hidden]) [data-rs-board]").forEach((el) => drawRsBoard(el, EX.get(el.dataset.rsBoard)));
  drawRs();
  const more = $("rs-more"), extra = feats.length - RS_SHOW;
  if (extra > 0) {
    more.hidden = false; more.textContent = `All feats (+${extra})`;
    more.onclick = () => {
      const open = more.dataset.open !== "1";
      $("rs-grid").querySelectorAll(".rs-extra").forEach((el) => { el.hidden = !open; });
      more.dataset.open = open ? "1" : "0"; more.textContent = open ? "Show fewer" : `All feats (+${extra})`;
      if (open) requestAnimationFrame(drawRs);
    };
  }
}


// ---------- Tournaments (data/tournaments.json) ----------
function tnRecord(w, l, d) {
  const parts = [`${w}–${l}`];
  if (d) parts.push(String(d));
  return parts.join("–");
}
function tnOrdinal(n) {
  const v = Number(n), s = ["th", "st", "nd", "rd"], m = v % 100;
  return `${v}${s[(m - 20) % 10] || s[m] || s[0]}`;
}
function renderTournaments(D) {
  const T = D.tournaments, sec = $("tournaments"), body = $("tn-body");
  if (!sec || !body) return;
  const wins = Array.isArray(T?.chesscom?.wins) ? T.chesscom.wins : [];
  const other = Array.isArray(T?.chesscom?.other) ? T.chesscom.other : [];
  const items = Array.isArray(T?.lichess?.items) ? T.lichess.items : [];
  if (!T || (!wins.length && !items.length)) { sec.style.display = "none"; return; }
  const S = T.lichess?.summary || {};
  const winHtml = wins.map((w) => {
    const bits = [
      w.platform || "Chess.com",
      w.rated ? "rated" : "",
      w.format || "",
      w.time_control ? `${w.time_control} ${w.time_class || ""}`.trim() : (w.time_class || ""),
      w.rounds ? `${w.rounds} rounds` : "",
    ].filter(Boolean);
    const rec = Number.isFinite(w.wins) ? tnRecord(w.wins, w.losses || 0, w.draws || 0) : "";
    return `<article class="tn-win">
      <div class="tn-place"><span class="tn-place-n">${esc(tnOrdinal(w.placement || 1))}</span><span class="tn-place-l">Place</span></div>
      <div class="tn-winbody">
        <p class="tn-kicker">Chess.com tournament win</p>
        <h3 class="tn-name">${esc(w.name)}</h3>
        <p class="tn-meta">${esc(fmtDate(w.date))}</p>
        <p class="tn-meta">${esc(bits.join(" · "))}</p>
        <dl class="tn-facts">
          <div><dt>Field</dt><dd>${nf(w.players)} players</dd></div>
          <div><dt>Score</dt><dd>${esc(rec)}</dd></div>
          <div><dt>Finish</dt><dd>${esc(tnOrdinal(w.placement || 1))} place</dd></div>
          ${w.performance != null ? `<div><dt>Performance</dt><dd>${esc(w.performance)}</dd></div>` : ""}
        </dl>
      </div>
    </article>`;
  }).join("");

  const otherHtml = other.length ? `<div class="tn-also">
      <h3 class="tn-h">Also played on Chess.com</h3>
      <ul class="tn-also-list">${other.map((o) => {
        const finish = o.placement ? `${tnOrdinal(o.placement)} of ${nf(o.players)}` : "";
        const score = Number.isFinite(o.wins) ? tnRecord(o.wins, o.losses || 0, o.draws || 0) : (Number.isFinite(o.points) ? `${o.points} points` : "");
        const tc = [o.time_control, o.time_class].filter(Boolean).join(" ");
        const perf = o.performance != null ? `Perf ${esc(o.performance)}` : "";
        return `<li><span class="tn-also-name">${esc(o.name)}</span><span>${esc(fmtDate(o.date))}</span><span>${esc([o.format, tc].filter(Boolean).join(" · "))}</span><span>${esc(finish)}</span><span>${esc(score)}</span><span class="tn-also-perf">${perf}</span></li>`;
      }).join("")}</ul>
    </div>` : "";

  const range = S.from && S.to ? (S.from === S.to ? fmtDate(S.from) : `${fmtDate(S.from)} – ${fmtDate(S.to)}`) : "";
  const topPerfItem = items.reduce((best, x) => (x.performance != null && (!best || x.performance > best.performance) ? x : best), null);
  const stats = items.length ? `<div class="stat-grid tn-stats">
      <div class="stat"><div class="v">${nf(S.played ?? items.length)}</div><div class="l">Lichess tournaments</div><div class="s">${esc(range)}</div></div>
      <div class="stat"><div class="v">${esc(tnOrdinal(S.best_rank))}</div><div class="l">Best finish</div><div class="s">${S.best_players ? `of ${nf(S.best_players)}` : ""}</div></div>
      <div class="stat"><div class="v">${topPerfItem ? esc(topPerfItem.performance) : "–"}</div><div class="l">Top performance</div><div class="s">${topPerfItem?.date ? esc(fmtDate(topPerfItem.date)) : ""}</div></div>
      <div class="stat"><div class="v">${nf(S.games ?? items.reduce((a, x) => a + (x.games || 0), 0))}</div><div class="l">Arena games</div><div class="s">Hourly Bullet Arena</div></div>
    </div>` : "";

  const rows = items.map((x) => {
    const rec = Number.isFinite(x.wins) ? tnRecord(x.wins, x.losses || 0, x.draws || 0) : "";
    return `<tr>
      <td>${esc(fmtDate(x.date))}<span class="tn-time">${esc(x.time_et || "")} ET</span></td>
      <td>${esc(x.name)}</td>
      <td>${esc([x.time_control, x.time_class].filter(Boolean).join(" "))}</td>
      <td>${esc(tnOrdinal(x.rank))} <span class="tn-of">of ${nf(x.players)}</span></td>
      <td>${nf(x.score)}</td>
      <td>${nf(x.games)}${rec ? `<span class="tn-time">${esc(rec)}</span>` : ""}</td>
      <td>${x.performance != null ? esc(x.performance) : "–"}</td>
    </tr>`;
  }).join("");
  const cards = items.map((x) => {
    const rec = Number.isFinite(x.wins) ? tnRecord(x.wins, x.losses || 0, x.draws || 0) : "";
    return `<article class="tn-card">
      <div class="tn-card-top"><b>${esc(x.name)}</b><span>${esc(fmtDate(x.date))} · ${esc(x.time_et || "")} ET</span></div>
      <dl>
        <div><dt>Time control</dt><dd>${esc([x.time_control, x.time_class].filter(Boolean).join(" "))}</dd></div>
        <div><dt>Rank</dt><dd>${esc(tnOrdinal(x.rank))} of ${nf(x.players)}</dd></div>
        <div><dt>Score</dt><dd>${nf(x.score)}</dd></div>
        <div><dt>Games</dt><dd>${nf(x.games)}${rec ? ` · ${esc(rec)}` : ""}</dd></div>
        <div><dt>Performance</dt><dd>${x.performance != null ? esc(x.performance) : "–"}</dd></div>
      </dl>
    </article>`;
  }).join("");

  const table = items.length ? `<div class="tn-lichess">
      <h3 class="tn-h">Lichess tournaments played</h3>
      ${stats}
      <div class="tn-scroll">
        <table class="tn-table">
          <thead><tr><th>Date</th><th>Tournament</th><th>Time control</th><th>Rank</th><th>Score</th><th>Games</th><th>Performance</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="tn-cards">${cards}</div>
      <p class="tn-note">Arena score is Lichess tournament points, not a win total. Performance is the tournament performance rating.</p>
    </div>` : "";

  const featured = Array.isArray(T.featured_games) ? T.featured_games.filter((g) => g && Array.isArray(g.san) && g.san.length) : [];
  const best = featured.length ? `<div class="tn-best" id="tn-best">
      <h3 class="tn-h">Best tournament games</h3>
      <div class="tn-best-grid">${featured.map((g) => {
        const uid = g.id;
        const opp = `vs\u00a0Opponent\u00a0(${Number.isFinite(Number(g.opp_rating)) ? Number(g.opp_rating) : "?"})`;
        const side = g.color === "Black" ? "Black" : "White";
        const tc = [g.tc, g.tclass].filter(Boolean).join(" ");
        return `<article class="tn-best-card" data-card="${esc(uid)}" data-play="${esc(uid)}" role="button" tabindex="0" title="Replay this game">
          <div class="mini tn-best-board" data-mini="${esc(uid)}"></div>
          <div class="tn-best-body">
            <h4>${esc(g.title || "Tournament game")}</h4>
            <p class="tn-best-meta">${esc(g.tournament || "")} · ${esc(fmtDate(g.date))} · ${esc(tc)}</p>
            <p class="tn-best-meta"><b>${esc(opp)}</b> · as ${esc(side)} · won by checkmate</p>
            <p class="tn-best-move">${esc(g.key_move_label || g.key_move_san || "")}</p>
            ${g.caption ? `<p class="tn-best-cap">${esc(g.caption)}</p>` : ""}
            <button type="button" class="btn" data-play="${esc(uid)}">Replay</button>
          </div>
        </article>`;
      }).join("")}</div>
    </div>` : "";

  body.innerHTML = winHtml + otherHtml + table + best;
}

// ---------- anchor landing: deep links (#rosen, #vault…) and nav clicks land on the section heading ----------
// Sections fill in after load (data, fonts, boards), so the first jump lands short. For a short window we
// re-align to the target whenever the layout resizes, and stop immediately if the user scrolls themselves.
const ANCHOR_HOLD_MS = 2500;
let anchorHold = null;
function navOffset() {
  const bar = document.querySelector(".topbar");
  const h = (bar ? bar.getBoundingClientRect().height : 60) + 8;
  document.documentElement.style.scrollPaddingTop = `${Math.round(h)}px`;
  return h;
}
function stopAnchorHold() { if (anchorHold) { anchorHold.stop(); anchorHold = null; } }
function holdAnchor(id, { smooth = false } = {}) {
  stopAnchorHold();
  const el = id && document.getElementById(id);
  if (!el) return;
  let alive = true, ro = null, timer = null, settleT = null, smoothing = smooth;
  const userEv = ["wheel", "touchstart", "keydown", "mousedown"];
  const stop = () => { alive = false; ro?.disconnect(); clearTimeout(timer); clearTimeout(settleT); userEv.forEach((e) => removeEventListener(e, onUser, true)); };
  const onUser = (e) => { if (e.type === "keydown" && !/^(Arrow|Page|Home|End| )/.test(e.key)) return; stopAnchorHold(); };
  const align = () => {
    if (!alive || smoothing) return;
    const off = el.getBoundingClientRect().top - navOffset();
    if (Math.abs(off) > 1) window.scrollTo({ top: window.scrollY + off, behavior: "instant" });
  };
  anchorHold = { stop };
  userEv.forEach((e) => addEventListener(e, onUser, { capture: true, passive: true }));
  if (smooth) {
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    const done = () => { smoothing = false; align(); };
    addEventListener("scrollend", done, { once: true });
    settleT = setTimeout(done, 1200); // browsers without scrollend
  } else align();
  if ("ResizeObserver" in window) { ro = new ResizeObserver(align); ro.observe(document.body); }
  document.fonts?.ready.then(align);
  timer = setTimeout(stopAnchorHold, ANCHOR_HOLD_MS + (smooth ? 1200 : 0));
}
function initAnchors() {
  navOffset();
  addEventListener("resize", navOffset, { passive: true });
  document.addEventListener("click", (e) => {
    const a = e.target.closest?.('a[href^="#"]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const id = decodeURIComponent(a.getAttribute("href").slice(1));
    if (!id || !document.getElementById(id)) return;
    e.preventDefault();
    if (location.hash !== "#" + id) history.pushState(null, "", "#" + id);
    holdAnchor(id, { smooth: true });
  });
  addEventListener("popstate", () => holdAnchor(decodeURIComponent(location.hash.slice(1))));
  addEventListener("load", () => { if (anchorHold) holdAnchor(decodeURIComponent(location.hash.slice(1))); });
  if (location.hash.length > 1) holdAnchor(decodeURIComponent(location.hash.slice(1)));
}

// Scroll-spy: highlight the nav link for the section being read, and keep it scrolled into view on phones.
function initScrollSpy() {
  const links = new Map([...document.querySelectorAll(".nav a[href^='#']")].map((a) => [a.getAttribute("href").slice(1), a]));
  const secs = [...links.keys()].map((id) => document.getElementById(id)).filter(Boolean);
  let cur = null;
  const set = (id) => {
    if (id === cur) return; cur = id;
    links.forEach((a, k) => { const on = k === id; a.classList.toggle("on", on); on ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current"); });
    const a = links.get(id), nav = a?.parentElement;
    if (a && nav && nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: a.offsetLeft - nav.clientWidth / 2 + a.offsetWidth / 2, behavior: "smooth" });
  };
  const pick = () => {
    const hero = document.getElementById("hero");
    const nav = document.querySelector(".nav");
    // When the hero is still in view, clear the section highlight and reset the rail (don't leave it parked on Heatmap).
    if (hero && hero.getBoundingClientRect().bottom > navOffset() + 80) {
      set(null);
      if (nav && nav.scrollLeft > 0) nav.scrollTo({ left: 0, behavior: "smooth" });
      return;
    }
    const line = navOffset() + innerHeight * 0.25;
    let id = null;
    for (const s of secs) { if (s.offsetParent === null) continue; if (s.getBoundingClientRect().top <= line) id = s.id; }
    set(id);
  };
  let raf = 0;
  addEventListener("scroll", () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(pick); }, { passive: true });
  pick();
}

function registerAll(D) {
  // highlights first (richest: title, stickers, evals)
  for (const h of D.highlights?.items || []) register(h);
  for (const u of D.upsets?.items || []) {
    const ex = u.id && REG.get(u.id);
    const st = [`+${u.gap} UPSET`, ...(u.opp_berserk ? ["OPP BERSERKED"] : [])];
    const g = register(u, ex ? {} : { title: `+${u.gap} · MOVE ${u.moves}`, stickers: st, caption: u.caption || `Outrated by ${u.gap} and ${wonBy(u.term)}.` });
    if (g.score == null) g.score = 10 + u.gap / 40;
    u._uid = g.uid;
  }
  const C = D.clock_chaos || {};
  for (const [list, mode] of [[C.lowest || [], "clock"], [C.minus3 || [], "minus3"]]) for (const c of list) {
    const st = [`${clk(c)} LEFT`, ...(c.deficit <= -3 ? ["−3 AND STILL WON"] : [])];
    const title = mode === "clock" ? `${clk(c)} LEFT · MOVE ${c.moves}` : `DOWN ${Math.abs(c.deficit)} · MOVE ${c.moves}`;
    const cap = mode === "clock"
      ? `${wonBy(c.term).replace(/^w/, "W")} with ${clk(c)} on his clock after ${c.moves} moves.${c.deficit <= -3 ? ` He was ${minus(c.deficit)} in material at the low point.` : ""}`
      : `Down ${Math.abs(c.deficit)} points of material at the worst moment and still ${wonBy(c.term)}, ${clk(c)} left.`;
    const g = register(c, { title, stickers: st, caption: cap });
    if (g.score == null) g.score = 6 + Math.max(0, 2 - c.myclk) + Math.min(5, -c.deficit / 4);
    c._uid = g.uid;
  }
  for (const g of D.tournaments?.featured_games || []) {
    if (g && Array.isArray(g.san) && g.san.length) register(g);
  }
  for (const e of D.endgame?.items || []) {
    const ex = e.id && REG.get(e.id);
    const g = register(e, ex ? { key_ply: ex.key_ply ?? e.key_ply } : { title: ENDGAME_TITLES[e.id] || "THE LONG GAME", stickers: ["QUEENS OFF", ...(e.promoted ? [`${e.promoted}× PROMOTED`] : [])] });
    if (g.score == null) g.score = 5;
    e._uid = g.uid;
  }
}


function initNavFade() {
  const wrap = document.querySelector(".nav-wrap");
  const nav = wrap && wrap.querySelector(".nav");
  if (!wrap || !nav) return;
  if (nav.dataset.fadeInit) { nav._fadeUpdate?.(); return; }
  const update = () => {
    // Sum children, not scrollWidth: justify-content:flex-end overflow is off to the left and would read as "fits".
    const content = Array.from(nav.children).reduce((s, el) => s + el.getBoundingClientRect().width, 0);
    const overflowing = content > nav.clientWidth + 1;
    wrap.classList.toggle("is-overflow", overflowing);
    wrap.classList.toggle("is-fit", !overflowing);
    const max = Math.max(0, nav.scrollWidth - nav.clientWidth);
    wrap.classList.toggle("fade-left", overflowing && nav.scrollLeft > 2);
    wrap.classList.toggle("fade-right", overflowing && max - nav.scrollLeft > 2);
  };
  nav._fadeUpdate = update;
  nav.dataset.fadeInit = "1";
  nav.addEventListener("scroll", update, { passive: true });
  addEventListener("resize", update);
  update();
}

function initScrollerFade(sel) {
  const el = typeof sel === "string" ? document.querySelector(sel) : sel;
  if (!el) return;
  if (el.dataset.fadeInit) { el._fadeUpdate?.(); return; }
  const update = () => {
    const max = Math.max(0, el.scrollWidth - el.clientWidth);
    const overflowing = max > 2;
    el.classList.toggle("is-overflow", overflowing);
    el.classList.toggle("fade-right", overflowing && max - el.scrollLeft > 2);
    el.classList.toggle("fade-left", overflowing && el.scrollLeft > 2);
  };
  el._fadeUpdate = update;
  el.dataset.fadeInit = "1";
  el.addEventListener("scroll", update, { passive: true });
  addEventListener("resize", update);
  update();
}

async function main() {
  initNavFade();
  initScrollerFade(".heat-scroll");
  if (document.fonts?.ready) document.fonts.ready.then(() => { initNavFade(); initScrollerFade(".heat-scroll"); });
  replay = new Replay($("theater"));
  initTheaterNav();
  let D;
  try { D = await loadAll((partial) => { try { renderHero(partial); } catch (e) { /* tickets only; full render follows */ } }); }
  catch (e) { console.error(e); $("hero-tickets").innerHTML = `<div class="ticket"><div class="l">Data not found</div><div class="s">${esc(e.message)}</div></div>`; return; }
  window.CLAWBERED_DATA = D;
  registerAll(D);
  const steps = [renderHero, renderBrilliant, renderTournaments, renderRosen, renderStats, renderReel, renderGOTW, renderChaos, renderOpenings, renderRatings, renderHeat, renderUpsets, renderGrind, renderVault, heroBoard];
  for (const f of steps) { try { f(D); } catch (e) { console.error(`[CLAWBERED] ${f.name} failed`, e); } }
  hydrateMinis();
  const s = D.summary?.period;
  const sample = Object.values(D).some((v) => v && typeof v === "object" && v.SAMPLE);
  $("foot-scope").textContent = s?.label ? `${s.label}, 2026` : "";
  // Colophon: coverage from the data, not the folder path.
  $("foot-data").textContent = [s?.note, sample ? "SAMPLE DATA" : ""].filter(Boolean).join(" · ");
  document.documentElement.dataset.ready = "1";
  // deep link to a replay: ?g=<game id>#reel
  const want = new URLSearchParams(location.search).get("g");
  if (want && REG.has(want)) { playGame(want, false); if (!location.hash) location.hash = "reel"; }
  initAnchors();
  initScrollSpy();
  initNavFade();
  initScrollerFade(".heat-scroll");
}
main();

function shortSub(t) { t = String(t || ""); if (t.length <= 28) return t; const a = t.split(/\s[·\-–—]\s|\s*\(/)[0].trim(); return a.length <= 22 ? a : a.split(", ")[0].trim(); }
// Keep short phrases from wrapping mid-way: "Jan 1", "of the", "Wall of".
function nbsp(t) {
  return String(t || "").replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d)/g, "$1\u00a0$2")
    .replace(/\b(of|vs|to|on)\s+/g, "$1\u00a0")
    .replace(/(\d),(\d)/g, "$1,\u00a0$2");
}
