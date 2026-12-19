"use strict";
const $ = (s) => document.querySelector(s);
const ICON = (k) => `https://cdn5.lolalytics.com/champx46/${k}.webp`;
const LANE_PL = { top: "top", middle: "mid" };
const TOP_N = 10;

const state = { champ: null, lane: "middle", tier: "platinum_plus", minGames: 300, sort: "wr", expanded: {} };
let meta = null;
const tierData = {};
let champList = []; // [{key, name, norm}]

const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
const name = (k) => (meta && meta.champions[k]) || k;
const fmt = (x, d = 1) => x.toFixed(d).replace(".", ",");
const sign = (x) => (x > 0 ? "+" : x < 0 ? "−" : "") + fmt(Math.abs(x));

async function loadTier(t) {
  if (!tierData[t]) {
    const r = await fetch(`data/${t}.json?v=${encodeURIComponent(meta.updated)}`);
    tierData[t] = await r.json();
  }
  return tierData[t];
}

function readHash() {
  const [c, l, t] = decodeURIComponent(location.hash.slice(1)).split("/");
  if (c && meta.champions[c]) state.champ = c;
  if (l && LANE_PL[l]) state.lane = l;
  if (t && meta.tiers.includes(t)) state.tier = t;
}
function writeHash() {
  if (state.champ) history.replaceState(null, "", `#${state.champ}/${state.lane}/${state.tier}`);
}

function setSeg(id, v) {
  document.querySelectorAll(`#${id} button`).forEach((b) => b.classList.toggle("on", b.dataset.v === v));
}

function rowHtml(key, wr, n, d, bad) {
  const low = n < 1000 ? " low" : "";
  const color = bad ? "var(--bad)" : "var(--good)";
  const width = Math.max(2, Math.min(100, (wr - 35) * (100 / 30))); // 35%..65% -> 0..100
  return `<li class="m${low}" data-k="${key}" title="Kliknij, aby zobaczyć matchupy ${name(key)}">
    <img class="ic" src="${ICON(key)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
    <span class="nm">${name(key)}</span>
    <span class="nums">${fmt(wr)}% <span class="${d >= 0 ? "pos" : "neg"}">Δ ${sign(d)}</span><small>${n.toLocaleString("pl-PL")} gier</small></span>
    <span class="bar"><i style="width:${width}%;background:${color}"></i></span>
  </li>`;
}

async function render() {
  setSeg("lane", state.lane);
  setSeg("tier", state.tier);
  const empty = $("#empty");
  if (!state.champ) {
    $("#lists").hidden = true; $("#hero").hidden = true;
    empty.hidden = false;
    empty.textContent = "Wpisz postać swoją albo przeciwnika. Lista po lewej to kontry na nią, po prawej postacie, z którymi ona wygrywa.";
    return;
  }
  writeHash();
  $("#q").value = name(state.champ);
  const data = await loadTier(state.tier);
  const entry = data[state.lane] && data[state.lane][state.champ];
  document.querySelectorAll(".cname").forEach((e) => (e.textContent = name(state.champ)));

  if (!entry) {
    $("#lists").hidden = true; $("#hero").hidden = true;
    const other = state.lane === "top" ? "middle" : "top";
    const hasOther = data[other] && data[other][state.champ];
    empty.hidden = false;
    empty.innerHTML = `${name(state.champ)} prawie nie gra na ${LANE_PL[state.lane]}ie (poniżej 3% gier), więc nie ma tu wiarygodnych danych.` +
      (hasOther ? ` <a href="#" id="switchLane">Pokaż ${LANE_PL[other]}</a>.` : "");
    const s = $("#switchLane");
    if (s) s.onclick = (e) => { e.preventDefault(); state.lane = other; render(); };
    return;
  }
  empty.hidden = true;

  const hero = $("#hero");
  hero.hidden = false;
  hero.innerHTML = `<img src="${ICON(state.champ)}" alt="" onerror="this.style.visibility='hidden'">
    <div><h2>${name(state.champ)} · ${LANE_PL[state.lane]}</h2>
    <div class="muted">Winrate ${fmt(entry.wr, 2)}% · pick rate ${fmt(entry.pr, 2)}% · ${state.tier === "emerald_plus" ? "Emerald+" : "Platinum+"}</div></div>`;

  // vs: [opp, wrChamp, n, d1, d2] z perspektywy wybranej postaci
  const rows = entry.vs.filter((r) => r[2] >= state.minGames && r[0] !== state.champ);
  // Sortowanie po Δ2 (indeks 4, próg 0) albo po winrate (indeks 1, próg 50%).
  const [key, mid] = state.sort === "wr" ? [1, 50] : [4, 0];
  const counters = rows.filter((r) => r[key] < mid).sort((a, b) => a[key] - b[key]);
  const beats = rows.filter((r) => r[key] > mid).sort((a, b) => b[key] - a[key]);

  const fill = (id, list, flip) => {
    const shown = state.expanded[id] ? list : list.slice(0, TOP_N);
    $("#" + id).innerHTML = shown.length
      ? shown.map((r) => (flip ? rowHtml(r[0], 100 - r[1], r[2], -r[4], true) : rowHtml(r[0], r[1], r[2], r[4]))).join("")
      : `<li class="muted" style="padding:8px 0">Brak matchupów przy progu ${state.minGames} gier.</li>`;
    const btn = document.querySelector(`.more[data-list="${id}"]`);
    btn.hidden = list.length <= TOP_N;
    btn.textContent = state.expanded[id] ? "Pokaż mniej" : `Pokaż wszystkie (${list.length})`;
  };
  fill("counters", counters, true);
  fill("beats", beats, false);
  $("#lists").hidden = false;
}

// --- wyszukiwarka ---
let sugIdx = 0;
function suggest() {
  const q = norm($("#q").value);
  const ul = $("#suggest");
  if (!q) { ul.hidden = true; return; }
  const hits = champList
    .filter((c) => c.norm.includes(q))
    .sort((a, b) => (b.norm.startsWith(q) - a.norm.startsWith(q)) || a.name.localeCompare(b.name))
    .slice(0, 8);
  sugIdx = 0;
  ul.innerHTML = hits.map((c, i) => `<li role="option" data-k="${c.key}" class="${i ? "" : "on"}"><img class="ic" src="${ICON(c.key)}" alt="" loading="lazy">${c.name}</li>`).join("");
  ul.hidden = !hits.length;
}
function pick(k) {
  state.champ = k;
  state.expanded = {};
  $("#suggest").hidden = true;
  $("#q").blur();
  render();
}

async function init() {
  meta = await (await fetch("data/meta.json", { cache: "no-cache" })).json();
  champList = Object.entries(meta.champions).map(([key, n]) => ({ key, name: n, norm: norm(n) + "|" + key }));
  const d = new Date(meta.updated);
  $("#meta").textContent = `Patch ${meta.patch} · dane z ${d.toLocaleString("pl-PL", { dateStyle: "medium", timeStyle: "short" })}`;
  if (Date.now() - d.getTime() > 2 * 24 * 3600 * 1000) $("#meta").textContent += " · uwaga: dane mają ponad 2 dni";
  readHash();

  const q = $("#q");
  q.addEventListener("input", suggest);
  q.addEventListener("focus", () => { q.select(); });
  q.addEventListener("keydown", (e) => {
    const items = [...document.querySelectorAll("#suggest li")];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!items.length) return;
      sugIdx = (sugIdx + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items.forEach((li, i) => li.classList.toggle("on", i === sugIdx));
    } else if (e.key === "Enter" && items[sugIdx]) {
      pick(items[sugIdx].dataset.k);
    } else if (e.key === "Escape") {
      $("#suggest").hidden = true;
    }
  });
  $("#suggest").addEventListener("mousedown", (e) => {
    const li = e.target.closest("li");
    if (li) { e.preventDefault(); pick(li.dataset.k); }
  });
  q.addEventListener("blur", () => setTimeout(() => ($("#suggest").hidden = true), 100));

  $("#lane").addEventListener("click", (e) => { const v = e.target.dataset.v; if (v) { state.lane = v; render(); } });
  $("#tier").addEventListener("click", (e) => { const v = e.target.dataset.v; if (v) { state.tier = v; render(); } });
  $("#minGames").addEventListener("change", (e) => { state.minGames = +e.target.value; render(); });
  $("#sort").addEventListener("change", (e) => { state.sort = e.target.value; render(); });
  document.querySelectorAll(".more").forEach((b) => b.addEventListener("click", () => {
    state.expanded[b.dataset.list] = !state.expanded[b.dataset.list]; render();
  }));
  $("#lists").addEventListener("click", (e) => {
    const li = e.target.closest("li.m");
    if (li) { pick(li.dataset.k); window.scrollTo({ top: 0, behavior: "smooth" }); }
  });
  window.addEventListener("hashchange", () => { readHash(); render(); });
  render();
}

init().catch((e) => { $("#meta").textContent = "Nie udało się wczytać danych: " + e.message; });
