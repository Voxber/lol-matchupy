"use strict";
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const LANE_NAME = { top: "Top", jungle: "Dżungla", middle: "Mid", bottom: "ADC", support: "Support" };
const TIER_NAME = { platinum_plus: "Platinum+", emerald_plus: "Emerald+" };
const TOP_N = 10;
const DD = "https://ddragon.leagueoflegends.com/cdn";

const state = { champ: null, lane: "middle", tier: "platinum_plus", tab: "matchups", vs: null, pair: null,
  minGames: 300, sort: "wr", expanded: {}, tlSort: "rank", tlAsc: true };
let meta = null;
let builds = null;
let tierlist = null;
const vsData = {};
const tierData = {};
let champList = []; // [{key, name, norm}]

const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const name = (k) => (meta && meta.champions[k]) || k;
const fmt = (x, d = 1) => Number(x).toFixed(d).replace(".", ",");
const sign = (x) => (x > 0 ? "+" : x < 0 ? "−" : "") + fmt(Math.abs(x));
const games = (n) => Number(n).toLocaleString("pl-PL");

const champIcon = (k) => meta.ddragon.champ[k] ? `${DD}/${meta.ddragon.version}/img/champion/${meta.ddragon.champ[k]}` : "";
const itemIcon = (id) => `${DD}/${meta.ddragon.version}/img/item/${id}.png`;
const spellIcon = (id) => meta.ddragon.spell[id] ? `${DD}/${meta.ddragon.version}/img/spell/${meta.ddragon.spell[id]}` : "";
const runeIcon = (id) => (meta.runes[id] && meta.runes[id].icon) ? `${DD}/img/${meta.runes[id].icon}` : "";
const img = (src, cls = "ic", alt = "") => `<img class="${cls}" src="${src}" alt="${esc(alt)}" title="${esc(alt)}" loading="lazy" onerror="this.style.visibility='hidden'">`;

const shares = (k) => (meta.laneShare && meta.laneShare[k]) || {};
const mainLane = (k) => Object.entries(shares(k)).sort((a, b) => b[1] - a[1])[0]?.[0];

async function loadTier(t) {
  if (!tierData[t]) tierData[t] = await (await fetch(`data/${t}.json?v=${encodeURIComponent(meta.updated)}`)).json();
  return tierData[t];
}
async function loadTierlist() {
  if (!tierlist) tierlist = await (await fetch(`data/tierlist.json?v=${encodeURIComponent(meta.updated)}`)).json();
  return tierlist;
}
let vsIndex = null;
const vsFiles = {};
async function loadVsIndex() {
  if (!vsIndex) {
    try {
      const r = await fetch(`data/vs/index.json?v=${encodeURIComponent(meta.updated)}`);
      vsIndex = r.ok ? await r.json() : { champs: {}, minGames: 1000 };
    } catch { vsIndex = { champs: {}, minGames: 1000 }; }
  }
  return vsIndex;
}
const hasVs = (lane, a, b) => !!vsIndex?.champs?.[lane]?.[a]?.includes(b);
async function vsBuild(lane, a, b) {
  await loadVsIndex();
  if (!hasVs(lane, a, b)) return null;
  const key = `${lane}/${a}`;
  if (!vsFiles[key]) vsFiles[key] = await (await fetch(`data/vs/${lane}/${a}.json?v=${encodeURIComponent(meta.updated)}`)).json();
  return vsFiles[key].builds[b] || null;
}
const lolalyticsVs = (a, b, lane) => `https://lolalytics.com/lol/${a}/vs/${b}/build/?lane=${lane}&vslane=${lane}&tier=${meta.buildTier}`;

// Strzałka zmiany względem poprzedniego patcha.
function trend(cur, prev, unit = "") {
  if (prev == null || cur == null) return "";
  const d = cur - prev;
  if (Math.abs(d) < 0.1) return `<span class="tr eq" title="bez zmian względem ${esc(meta.prevPatch)}">•</span>`;
  return `<span class="tr ${d > 0 ? "up" : "down"}" title="${esc(meta.prevPatch)}: ${fmt(prev, 2)}${unit}">${d > 0 ? "▲" : "▼"}${fmt(Math.abs(d))}</span>`;
}

async function loadBuilds() {
  if (!builds) builds = await (await fetch(`data/builds.json?v=${encodeURIComponent(meta.updated)}`)).json();
  return builds;
}

function readHash() {
  const [c, l, t, tab, vs] = decodeURIComponent(location.hash.slice(1)).split("/");
  if (c && meta.champions[c]) state.champ = c;
  if (l && LANE_NAME[l]) state.lane = l;
  if (t && TIER_NAME[t]) state.tier = t;
  if (["build", "matchups", "tierlist"].includes(tab)) state.tab = tab;
  state.vs = vs && meta.champions[vs] ? vs : null;
}
function writeHash() {
  const vs = state.tab === "build" && state.vs ? `/${state.vs}` : "";
  history.replaceState(null, "", `#${state.champ || ""}/${state.lane}/${state.tier}/${state.tab}${vs}`);
}
function setSeg(id, v) {
  $$(`#${id} button`).forEach((b) => b.classList.toggle("on", b.dataset.v === v));
}

// ---------- siatka postaci ----------
function renderGrid() {
  const q = norm($("#q").value === name(state.champ) ? "" : $("#q").value);
  // Jedna litera: tylko postacie na tę literę. Dłuższy tekst: najpierw początek nazwy, potem dowolne miejsce.
  const hits = champList
    .filter((c) => !q || (q.length === 1 ? c.norm.startsWith(q) : c.norm.includes(q)))
    .sort((a, b) => (q ? (b.norm.startsWith(q) - a.norm.startsWith(q)) : 0) || a.name.localeCompare(b.name));
  $("#grid").innerHTML = hits.length
    ? hits.map((c, i) => `<button class="champ${i === 0 && q ? " on" : ""}" data-k="${c.key}" role="option">${img(champIcon(c.key), "", c.name)}<span>${esc(c.name)}</span></button>`).join("")
    : `<p class="muted">Nie znaleziono postaci.</p>`;
}
function showGrid(show) {
  $("#grid").hidden = !show;
  if (show) renderGrid();
}
function pick(k) {
  state.champ = k;
  state.expanded = {};
  state.vs = null;
  state.pair = null;
  if (state.tab === "tierlist") state.tab = "matchups";
  if (!shares(k)[state.lane] && mainLane(k)) state.lane = mainLane(k);
  showGrid(false);
  $("#q").blur();
  render();
}

// ---------- matchupy ----------
function rowHtml(key, wr, n, d, bad) {
  const low = n < 1000 ? " low" : "";
  const width = Math.max(2, Math.min(100, (wr - 35) * (100 / 30))); // 35%..65% -> 0..100
  const sel = state.pair === key ? " sel" : "";
  return `<li class="m${low}${sel}" data-k="${key}" title="Kliknij, aby zobaczyć matchup z ${esc(name(key))}">
    ${img(champIcon(key))}
    <span class="nm">${esc(name(key))}</span>
    <span class="nums">${fmt(wr)}% <span class="${d >= 0 ? "pos" : "neg"}">Δ ${sign(d)}</span><small>${games(n)} gier</small></span>
    <span class="bar"><i style="width:${width}%;background:var(${bad ? "--bad" : "--good"})"></i></span>
  </li>`;
}

async function renderMatchups() {
  setSeg("tier", state.tier);
  const data = await loadTier(state.tier);
  const entry = data[state.lane] && data[state.lane][state.champ];
  if (!entry) return false;
  const rows = entry.vs.filter((r) => r[2] >= state.minGames && r[0] !== state.champ);
  // Sortowanie po winrate (indeks 1, próg 50%) albo po Δ2 (indeks 4, próg 0).
  const [key, mid] = state.sort === "wr" ? [1, 50] : [4, 0];
  const counters = rows.filter((r) => r[key] < mid).sort((a, b) => a[key] - b[key]);
  const beats = rows.filter((r) => r[key] > mid).sort((a, b) => b[key] - a[key]);
  const fill = (id, list, flip) => {
    const shown = state.expanded[id] ? list : list.slice(0, TOP_N);
    $("#" + id).innerHTML = shown.length
      ? shown.map((r) => (flip ? rowHtml(r[0], 100 - r[1], r[2], -r[4], true) : rowHtml(r[0], r[1], r[2], r[4], false))).join("")
      : `<li class="muted" style="padding:8px 0">Brak matchupów przy progu ${state.minGames} gier.</li>`;
    const btn = $(`.more[data-list="${id}"]`);
    btn.hidden = list.length <= TOP_N;
    btn.textContent = state.expanded[id] ? "Pokaż mniej" : `Pokaż wszystkie (${list.length})`;
  };
  fill("counters", counters, true);
  fill("beats", beats, false);
  await renderPair(entry);
  return true;
}

async function renderPair(entry) {
  const el = $("#pair");
  const o = state.pair;
  const row = o && entry.vs.find((r) => r[0] === o);
  if (!row) { el.hidden = true; return; }
  const c = state.champ;
  const [mine, theirs] = [await vsBuild(state.lane, c, o), await vsBuild(state.lane, o, c)];
  const btn = (a, b, has) => has
    ? `<button class="act" data-build="${a}|${b}">${img(champIcon(a))} Build ${esc(name(a))} na ${esc(name(b))}</button>`
    : `<a class="act ext" href="${lolalyticsVs(a, b, state.lane)}" target="_blank" rel="noopener">${img(champIcon(a))} Build ${esc(name(a))} na ${esc(name(b))} ↗</a>`;
  el.innerHTML = `<div class="pairhead">${img(champIcon(c))}<b>${esc(name(c))}</b><span class="muted">vs</span>${img(champIcon(o))}<b>${esc(name(o))}</b>
      <span class="pairwr">${esc(name(c))}: <b class="${row[1] >= 50 ? "pos" : "neg"}">${fmt(row[1])}%</b> · ${games(row[2])} gier</span>
      <button class="x" id="pairClose" aria-label="Zamknij">×</button></div>
    <div class="acts">${btn(c, o, mine)}${btn(o, c, theirs)}
      <button class="act" data-open="${o}">${img(champIcon(o))} Pokaż matchupy ${esc(name(o))}</button></div>
    ${mine && theirs ? "" : `<p class="hint">Buildy pod matchup liczę dla par z co najmniej 1000 gier. Brakujące otwierają się na LoLalytics.</p>`}`;
  el.hidden = false;
}

// ---------- build ----------
const runeName = (id) => (meta.runes[id] && meta.runes[id].name) || id;
const itemName = (id) => meta.items[id] || `Przedmiot ${id}`;
const treeOf = (id) => meta.runes[id] && meta.runes[id].treeId;

function runeHtml(id, key) {
  return `<div class="rune${key ? " key" : ""}">${img(runeIcon(id), "", runeName(id))}<span>${esc(runeName(id))}</span></div>`;
}
function treeHtml(ids, keystone) {
  const t = treeOf(ids[0]);
  return `<div class="tree">${img(runeIcon(t), "ic", runeName(t))}<span class="tname">${esc(runeName(t))}</span></div>
    <div class="runes-row">${ids.map((id, i) => runeHtml(id, keystone && i === 0)).join("")}</div>`;
}
function itemsHtml(ids, arrows) {
  const grouped = [];
  ids.forEach((id) => {
    const last = grouped[grouped.length - 1];
    if (last && last.id === id) last.n++; else grouped.push({ id, n: 1 });
  });
  return grouped.map((g, i) => (arrows && i ? `<span class="arrow">›</span>` : "") +
    `<div class="item">${img(itemIcon(g.id), "", itemName(g.id))}${g.n > 1 ? `<span class="cnt">×${g.n}</span>` : ""}<span>${esc(itemName(g.id))}</span></div>`).join("");
}
function optsHtml(list) {
  if (!list || !list.length) return `<p class="muted">Brak danych</p>`;
  return list.map(([id, wr, n]) => `<div class="opt">${img(itemIcon(id), "", itemName(id))}<span><b>${esc(itemName(id))}</b>${fmt(wr)}% · ${games(n)}</span></div>`).join("");
}
function skillsHtml(order) {
  const cells = (k) => [...order].map((s) => `<td class="${s === k ? "on " + k : ""}">${s === k ? "•" : ""}</td>`).join("");
  return `<table class="skills"><tr><td class="k"></td>${[...order].map((_, i) => `<td class="muted">${i + 1}</td>`).join("")}</tr>
    ${["Q", "W", "E", "R"].map((k) => `<tr><td class="k">${k}</td>${cells(k)}</tr>`).join("")}</table>`;
}
const stat = (wr, n) => `<small>WR ${fmt(wr)}% · ${games(n)} gier</small>`;

// Wyszukiwarka przeciwnika w zakładce buildu.
async function vsOptions() {
  await loadVsIndex();
  const entry = (await loadTier(meta.buildTier))[state.lane]?.[state.champ];
  return (entry ? entry.vs : []).filter((r) => r[0] !== state.champ)
    .map((r) => ({ k: r[0], name: name(r[0]), norm: norm(name(r[0])) + "|" + r[0], n: r[2], has: hasVs(state.lane, state.champ, r[0]) }))
    .sort((a, b) => b.n - a.n);
}
async function renderVsList() {
  const q = norm($("#vsQ").value);
  const opts = (await vsOptions()).filter((o) => !q || (q.length === 1 ? o.norm.startsWith(q) : o.norm.includes(q)));
  if (q) opts.sort((a, b) => (b.norm.startsWith(q) - a.norm.startsWith(q)) || b.n - a.n);
  $("#vsList").innerHTML = opts.slice(0, 40).map((o, i) => `<li class="${i === 0 && q ? "on" : ""}" data-vs="${o.k}">
      ${img(champIcon(o.k))}<span class="nm">${esc(o.name)}</span>
      <span class="muted">${games(o.n)} gier</span>${o.has ? `<span class="tag">build</span>` : ""}</li>`).join("")
    || `<li class="muted">Brak przeciwnika o tej nazwie na tej roli.</li>`;
  $("#vsList").hidden = false;
}
function renderVsPicker() {
  const q = $("#vsQ");
  $("#vsGeneral").classList.toggle("on", !state.vs);
  if (document.activeElement !== q) q.value = state.vs ? name(state.vs) : "";
  $("#vsIcon").hidden = !state.vs;
  if (state.vs) $("#vsIcon").src = champIcon(state.vs);
  $("#vsClear").hidden = !state.vs;
}

async function renderBuild() {
  const general = (await loadBuilds())[state.lane]?.[state.champ];
  const el = $("#build");
  if (!general) return false;
  renderVsPicker();
  const vb = state.vs ? await vsBuild(state.lane, state.champ, state.vs) : null;
  const b = vb || general;
  let notice = "";
  if (state.vs && !vb) {
    const row = (await loadTier(meta.buildTier))[state.lane]?.[state.champ]?.vs.find((r) => r[0] === state.vs);
    const n = row ? row[2] : 0;
    const min = vsIndex.minGames || 1000;
    notice = `<div class="card wide notice">${img(champIcon(state.champ))}<b>${esc(name(state.champ))}</b> vs ${img(champIcon(state.vs))}<b>${esc(name(state.vs))}</b>
      <p>${n >= min
        ? `Build pod ten matchup jeszcze się pobiera (${games(n)} gier), pojawi się po najbliższej porannej aktualizacji.`
        : `Za mało gier na wiarygodny build pod ten matchup: ${games(n)} w ${TIER_NAME[meta.buildTier]}, próg to ${games(min)}.`}
      Poniżej build ogólny. <a href="${lolalyticsVs(state.champ, state.vs, state.lane)}" target="_blank" rel="noopener">Zobacz ten matchup na LoLalytics ↗</a></p></div>`;
  }
  el.innerHTML = notice + (vb ? `<div class="card wide vshead">${img(champIcon(state.champ))}<b>${esc(name(state.champ))}</b> vs ${img(champIcon(state.vs))}<b>${esc(name(state.vs))}</b>
      <span class="muted">winrate ${fmt(vb.wr)}% · ${games(vb.n)} gier · ${TIER_NAME[meta.buildTier]}</span></div>` : "") + `
    <div class="card">
      <h3>Runy ${stat(b.runes.wr, b.runes.n)}</h3>
      ${treeHtml(b.runes.pri, true)}
      ${treeHtml(b.runes.sec, false)}
      <div class="shards">${b.runes.mod.map((id) => `<span class="shard">${esc(runeName(id))}</span>`).join("")}</div>
    </div>
    <div class="card">
      <h3>Czary przywoływacza ${stat(b.sums.wr, b.sums.n)}</h3>
      <div class="sums">${b.sums.ids.map((id) => img(spellIcon(id), "", meta.spells[id] || id)).join("")}</div>
      <h3 style="margin-top:16px">Kolejność umiejętności</h3>
      <div class="prio">${[...b.skillPriority].join(' <span>›</span> ')}</div>
      ${skillsHtml(b.skillOrder)}
    </div>
    <div class="card">
      <h3>Przedmioty startowe ${stat(b.start.wr, b.start.n)}</h3>
      <div class="items">${itemsHtml(b.start.set, false)}</div>
    </div>
    <div class="card">
      <h3>Główny build ${b.core.wr != null ? stat(b.core.wr, b.core.n) : "<small>kolejne przedmioty, WR · gry</small>"}</h3>
      <div class="items">${itemsHtml(b.core.set, true)}</div>
      ${b.core.items ? `<div class="hint">${b.core.items.map(([id, wr, n]) => `${esc(itemName(id))}: ${fmt(wr)}% · ${games(n)}`).join("<br>")}</div>` : ""}
    </div>
    <div class="card wide">
      <h3>Kolejne przedmioty <small>najczęstsze wybory, WR · gry</small></h3>
      <div class="opts">
        <div><h4>4. przedmiot</h4>${optsHtml(b.item4)}</div>
        <div><h4>5. przedmiot</h4>${optsHtml(b.item5)}</div>
        <div><h4>6. przedmiot</h4>${optsHtml(b.item6)}</div>
      </div>
    </div>`;
  return true;
}

// ---------- tier lista ----------
async function renderTierlist() {
  const data = (await loadTierlist())[state.tier]?.[state.lane] || {};
  const rows = Object.entries(data)
    .filter(([k]) => shares(k)[state.lane])
    .map(([k, r]) => ({ k, name: name(k), rank: r[0], tier: r[1], wr: r[2], pr: r[3], br: r[4], games: r[5], pwr: r[6], ppr: r[7], prank: r[8] }));
  const tierOrder = (t) => "S+ S S- A+ A A- B+ B B- C+ C C- D+ D D-".split(" ").indexOf(t);
  const val = (r) => state.tlSort === "name" ? r.name : state.tlSort === "tier" ? tierOrder(r.tier) : r[state.tlSort];
  rows.sort((a, b) => {
    const x = val(a), y = val(b);
    const c = typeof x === "string" ? x.localeCompare(y) : x - y;
    return state.tlAsc ? c : -c;
  });
  $("#tlHint").textContent = `${LANE_NAME[state.lane]} · ${TIER_NAME[state.tier]} · patch ${meta.patch}. Strzałki: zmiana względem patcha ${meta.prevPatch}. Kliknij nagłówek, żeby posortować, a postać, żeby zobaczyć jej matchupy.`;
  $$("#tierlist th").forEach((th) => th.classList.toggle("on", th.dataset.s === state.tlSort));
  $("#tierlist tbody").innerHTML = rows.map((r, i) => `<tr data-k="${r.k}">
      <td class="muted">${i + 1}</td>
      <td class="l"><span class="tlc">${img(champIcon(r.k))}${esc(r.name)}</span></td>
      <td><span class="tb t-${r.tier[0]}">${esc(r.tier)}</span></td>
      <td>${fmt(r.wr, 2)}% ${trend(r.wr, r.pwr, "%")}</td>
      <td>${fmt(r.pr, 1)}% ${trend(r.pr, r.ppr, "%")}</td>
      <td>${fmt(r.br, 1)}%</td>
      <td class="hide-m">${games(r.games)}</td></tr>`).join("");
  return rows.length > 0;
}

// ---------- główny render ----------
async function render() {
  setSeg("lane", state.lane);
  setSeg("tier", state.tier);
  setSeg("tabs", state.tab);
  writeHash();
  const empty = $("#empty");
  const sections = { matchups: "#matchups", build: "#buildWrap", tierlist: "#tierlist" };
  Object.entries(sections).forEach(([t, sel]) => { if (t !== state.tab) $(sel).hidden = true; });
  $("#tabs").hidden = false;
  $("#tierNote").textContent = state.tab === "build" ? "Buildy zawsze z Platinum+" : "";

  if (state.champ) {
    $("#q").value = name(state.champ);
    $("#qIcon").src = champIcon(state.champ);
    $("#qIcon").hidden = false;
    $$("#lane button").forEach((b) => b.classList.toggle("na", !shares(state.champ)[b.dataset.v]));
    $$(".cname").forEach((e) => (e.textContent = name(state.champ)));
  } else {
    $$("#lane button").forEach((b) => b.classList.remove("na"));
    $("#qIcon").hidden = true;
  }

  if (state.tab === "tierlist") {
    $("#hero").hidden = true;
    const ok = await renderTierlist();
    $("#tierlist").hidden = !ok;
    empty.hidden = ok;
    if (!ok) empty.textContent = "Brak danych tier listy dla tej roli.";
    return;
  }

  if (!state.champ) {
    $("#hero").hidden = true;
    $(sections[state.tab]).hidden = true;
    empty.hidden = false;
    empty.textContent = "Wybierz postać, swoją albo przeciwnika. W zakładce Matchupy zobaczysz, kto ją kontruje i z kim wygrywa, w zakładce Build i runy, jak ją budować (także pod konkretnego przeciwnika), a Tier lista pokazuje najsilniejsze postacie na roli.";
    return;
  }

  const bl = (await loadBuilds())[state.lane]?.[state.champ];
  const tl = (await loadTierlist())[state.tier]?.[state.lane]?.[state.champ];
  const hero = $("#hero");
  hero.hidden = false;
  hero.innerHTML = `${img(champIcon(state.champ), "", name(state.champ))}
    <div><h2>${esc(name(state.champ))} · ${LANE_NAME[state.lane]}${tl ? `<span class="badge">${esc(tl[1])}</span>` : ""}</h2>
    <div class="muted">${tl ? `Winrate ${fmt(tl[2], 2)}% ${trend(tl[2], tl[6], "%")} · pick rate ${fmt(tl[3], 1)}% ${trend(tl[3], tl[7], "%")} · ban rate ${fmt(tl[4], 1)}% · ${TIER_NAME[state.tier]}`
      : bl ? `Winrate ${fmt(bl.wr, 2)}% · pick rate ${fmt(bl.pr, 2)}% · ${TIER_NAME[meta.buildTier]}` : ""}</div></div>`;

  let ok;
  if (state.tab === "matchups") {
    ok = await renderMatchups();
    $("#matchups").hidden = !ok;
  } else {
    ok = await renderBuild();
    $("#buildWrap").hidden = !ok;
  }
  writeHash();
  if (ok) { empty.hidden = true; return; }

  const main = mainLane(state.champ);
  empty.hidden = false;
  empty.innerHTML = `${esc(name(state.champ))} prawie nie gra na roli ${LANE_NAME[state.lane]} (poniżej 3% gier), więc nie ma tu wiarygodnych danych.` +
    (main && main !== state.lane ? ` <a href="#" id="switchLane">Pokaż ${LANE_NAME[main]}</a>.` : "");
  const sw = $("#switchLane");
  if (sw) sw.onclick = (e) => { e.preventDefault(); state.lane = main; render(); };
}

async function init() {
  meta = await (await fetch("data/meta.json", { cache: "no-cache" })).json();
  champList = Object.entries(meta.champions).map(([key, n]) => ({ key, name: n, norm: norm(n) + "|" + key }));
  const d = new Date(meta.updated);
  $("#meta").textContent = `Patch ${meta.patch} · dane z ${d.toLocaleString("pl-PL", { dateStyle: "medium", timeStyle: "short" })}`;
  if (Date.now() - d.getTime() > 2 * 24 * 3600 * 1000) $("#meta").textContent += " · uwaga: dane mają ponad 2 dni";
  readHash();

  const q = $("#q");
  q.addEventListener("input", () => showGrid(true));
  q.addEventListener("focus", () => { q.select(); showGrid(true); });
  q.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const first = $("#grid .champ");
      if (first && norm(q.value)) pick(first.dataset.k);
    } else if (e.key === "Escape") {
      if (state.champ) { showGrid(false); q.value = name(state.champ); q.blur(); }
    }
  });
  $("#grid").addEventListener("click", (e) => {
    const b = e.target.closest(".champ");
    if (b) pick(b.dataset.k);
  });
  document.addEventListener("click", (e) => {
    if (state.champ && !e.target.closest(".controls")) { showGrid(false); q.value = name(state.champ); }
  });

  $("#lane").addEventListener("click", (e) => { const v = e.target.closest("button")?.dataset.v; if (v) { state.lane = v; state.vs = null; state.pair = null; render(); } });
  $("#tier").addEventListener("click", (e) => { const v = e.target.dataset.v; if (v) { state.tier = v; render(); } });
  $("#tabs").addEventListener("click", (e) => { const v = e.target.dataset.v; if (v) { state.tab = v; render(); } });
  $("#minGames").addEventListener("change", (e) => { state.minGames = +e.target.value; render(); });
  $("#sort").addEventListener("change", (e) => { state.sort = e.target.value; render(); });
  $$(".more").forEach((b) => b.addEventListener("click", () => {
    state.expanded[b.dataset.list] = !state.expanded[b.dataset.list]; render();
  }));
  $("#matchups").addEventListener("click", (e) => {
    const li = e.target.closest("li.m");
    if (li) {
      state.pair = state.pair === li.dataset.k ? null : li.dataset.k;
      render().then(() => { if (state.pair) $("#pair").scrollIntoView({ behavior: "smooth", block: "nearest" }); });
      return;
    }
    if (e.target.closest("#pairClose")) { state.pair = null; render(); return; }
    const b = e.target.closest("[data-build]");
    if (b) {
      const [a, o] = b.dataset.build.split("|");
      state.champ = a; state.vs = o; state.pair = null; state.tab = "build"; state.expanded = {};
      render(); window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const op = e.target.closest("[data-open]");
    if (op) { pick(op.dataset.open); window.scrollTo({ top: 0, behavior: "smooth" }); }
  });
  const vsQ = $("#vsQ");
  const pickVs = (k) => { state.vs = k || null; $("#vsList").hidden = true; vsQ.blur(); render(); };
  vsQ.addEventListener("focus", () => { vsQ.select(); renderVsList(); });
  vsQ.addEventListener("input", renderVsList);
  vsQ.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { const li = $("#vsList li[data-vs]"); if (li && norm(vsQ.value)) pickVs(li.dataset.vs); }
    else if (e.key === "Escape") { $("#vsList").hidden = true; vsQ.blur(); renderVsPicker(); }
  });
  vsQ.addEventListener("blur", () => setTimeout(() => { $("#vsList").hidden = true; renderVsPicker(); }, 150));
  $("#vsList").addEventListener("mousedown", (e) => {
    const li = e.target.closest("li[data-vs]");
    if (li) { e.preventDefault(); pickVs(li.dataset.vs); }
  });
  $("#vsGeneral").addEventListener("click", () => pickVs(null));
  $("#vsClear").addEventListener("click", () => pickVs(null));
  $("#tierlist").addEventListener("click", (e) => {
    const th = e.target.closest("th");
    if (th) {
      const s = th.dataset.s;
      if (state.tlSort === s) state.tlAsc = !state.tlAsc;
      else { state.tlSort = s; state.tlAsc = ["rank", "name", "tier"].includes(s); }
      render(); return;
    }
    const tr = e.target.closest("tr[data-k]");
    if (tr) { pick(tr.dataset.k); window.scrollTo({ top: 0, behavior: "smooth" }); }
  });
  window.addEventListener("hashchange", () => { readHash(); render(); });
  showGrid(!state.champ && state.tab !== "tierlist");
  render();
}

init().catch((e) => { $("#meta").textContent = "Nie udało się wczytać danych: " + e.message; });
