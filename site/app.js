"use strict";
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const LANE_NAME = { top: "Top", jungle: "Dżungla", middle: "Mid", bottom: "ADC", support: "Support" };
const TIER_NAME = { platinum_plus: "Platinum+", emerald_plus: "Emerald+" };
const TOP_N = 10;
const DD = "https://ddragon.leagueoflegends.com/cdn";

const state = { champ: null, lane: "middle", tier: "platinum_plus", tab: "matchups", minGames: 300, sort: "wr", expanded: {} };
let meta = null;
let builds = null;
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
async function loadBuilds() {
  if (!builds) builds = await (await fetch(`data/builds.json?v=${encodeURIComponent(meta.updated)}`)).json();
  return builds;
}

function readHash() {
  const [c, l, t, tab] = decodeURIComponent(location.hash.slice(1)).split("/");
  if (c && meta.champions[c]) state.champ = c;
  if (l && LANE_NAME[l]) state.lane = l;
  if (t && TIER_NAME[t]) state.tier = t;
  if (tab === "build" || tab === "matchups") state.tab = tab;
}
function writeHash() {
  if (state.champ) history.replaceState(null, "", `#${state.champ}/${state.lane}/${state.tier}/${state.tab}`);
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
  if (!shares(k)[state.lane] && mainLane(k)) state.lane = mainLane(k);
  showGrid(false);
  $("#q").blur();
  render();
}

// ---------- matchupy ----------
function rowHtml(key, wr, n, d, bad) {
  const low = n < 1000 ? " low" : "";
  const width = Math.max(2, Math.min(100, (wr - 35) * (100 / 30))); // 35%..65% -> 0..100
  return `<li class="m${low}" data-k="${key}" title="Kliknij, aby zobaczyć ${esc(name(key))}">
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
  return true;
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

async function renderBuild() {
  const b = (await loadBuilds())[state.lane]?.[state.champ];
  const el = $("#build");
  if (!b) return false;
  el.innerHTML = `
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
      <h3>Główny build ${stat(b.core.wr, b.core.n)}</h3>
      <div class="items">${itemsHtml(b.core.set, true)}</div>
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

// ---------- główny render ----------
async function render() {
  setSeg("lane", state.lane);
  setSeg("tabs", state.tab);
  const empty = $("#empty");
  const hide = () => { $("#hero").hidden = $("#tabs").hidden = $("#matchups").hidden = $("#build").hidden = true; };
  if (!state.champ) {
    hide();
    $$("#lane button").forEach((b) => b.classList.remove("na"));
    $("#qIcon").hidden = true;
    empty.hidden = false;
    empty.textContent = "Wybierz postać, swoją albo przeciwnika. W zakładce Matchupy zobaczysz, kto ją kontruje i z kim wygrywa, a w zakładce Build i runy, jak ją budować.";
    return;
  }
  writeHash();
  $("#q").value = name(state.champ);
  $("#qIcon").src = champIcon(state.champ);
  $("#qIcon").hidden = false;
  $$("#lane button").forEach((b) => b.classList.toggle("na", !shares(state.champ)[b.dataset.v]));
  $$(".cname").forEach((e) => (e.textContent = name(state.champ)));

  const bl = (await loadBuilds())[state.lane]?.[state.champ];
  const hero = $("#hero");
  hero.hidden = false;
  hero.innerHTML = `${img(champIcon(state.champ), "", name(state.champ))}
    <div><h2>${esc(name(state.champ))} · ${LANE_NAME[state.lane]}${bl && bl.tier ? `<span class="badge">${esc(bl.tier)}</span>` : ""}</h2>
    <div class="muted">${bl ? `Winrate ${fmt(bl.wr, 2)}% · pick rate ${fmt(bl.pr, 2)}% · ${games(bl.n)} gier · ${TIER_NAME[meta.buildTier]}` : ""}</div></div>`;

  $("#tabs").hidden = false;
  let ok;
  if (state.tab === "matchups") {
    $("#build").hidden = true;
    ok = await renderMatchups();
    $("#matchups").hidden = !ok;
  } else {
    $("#matchups").hidden = true;
    ok = await renderBuild();
    $("#build").hidden = !ok;
  }
  if (ok) { empty.hidden = true; return; }

  const main = mainLane(state.champ);
  empty.hidden = false;
  empty.innerHTML = `${esc(name(state.champ))} prawie nie gra na roli ${LANE_NAME[state.lane]} (poniżej 3% gier), więc nie ma tu wiarygodnych danych.` +
    (main && main !== state.lane ? ` <a href="#" id="switchLane">Pokaż ${LANE_NAME[main]}</a>.` : "");
  const s = $("#switchLane");
  if (s) s.onclick = (e) => { e.preventDefault(); state.lane = main; render(); };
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

  $("#lane").addEventListener("click", (e) => { const v = e.target.closest("button")?.dataset.v; if (v) { state.lane = v; render(); } });
  $("#tier").addEventListener("click", (e) => { const v = e.target.dataset.v; if (v) { state.tier = v; render(); } });
  $("#tabs").addEventListener("click", (e) => { const v = e.target.dataset.v; if (v) { state.tab = v; render(); } });
  $("#minGames").addEventListener("change", (e) => { state.minGames = +e.target.value; render(); });
  $("#sort").addEventListener("change", (e) => { state.sort = e.target.value; render(); });
  $$(".more").forEach((b) => b.addEventListener("click", () => {
    state.expanded[b.dataset.list] = !state.expanded[b.dataset.list]; render();
  }));
  $("#matchups").addEventListener("click", (e) => {
    const li = e.target.closest("li.m");
    if (li) { pick(li.dataset.k); window.scrollTo({ top: 0, behavior: "smooth" }); }
  });
  window.addEventListener("hashchange", () => { readHash(); render(); });
  showGrid(!state.champ);
  render();
}

init().catch((e) => { $("#meta").textContent = "Nie udało się wczytać danych: " + e.message; });
