#!/usr/bin/env python3
"""Pobiera z LoLalytics matchupy i buildy, a z Data Dragon (Riot) ikony, i zapisuje JSON dla strony.

Strony LoLalytics są renderowane przez Qwik i zawierają pełny stan w
<script type="qwik/json">. Odczytujemy dane z tego stanu zamiast parsować HTML.

Użycie: python scraper/scrape.py [--out site/data] [--limit N]
Kod wyjścia != 0, gdy pobieranie się nie powiodło (workflow wtedy zgłasza alert
i NIE nadpisuje poprzednich danych).
"""
import argparse
import gzip
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

COUNTERS = "https://lolalytics.com/lol/{champ}/counters/?lane={lane}&vslane={lane}&tier={tier}"
BUILD = "https://lolalytics.com/lol/{champ}/build/?tier={tier}{lanearg}"
VS_BUILD = "https://lolalytics.com/lol/{champ}/vs/{vs}/build/?lane={lane}&vslane={lane}&tier={tier}"
TIERLIST = "https://lolalytics.com/lol/tierlist/?lane={lane}&tier={tier}{patcharg}"
DDRAGON = "https://ddragon.leagueoflegends.com"
LANES = ["top", "jungle", "middle", "bottom", "support"]
TIERS = ["platinum_plus", "emerald_plus"]
BUILD_TIER = "platinum_plus"
# Postać trafia do danej linii, jeśli gra tam co najmniej tyle % swoich gier.
MIN_LANE_SHARE = 3.0
DELAY_S = 0.7
# Buildy pod matchup: wszystkie pary z co najmniej tyloma grami (mniej to statystyczny szum).
# Jeden przebieg odświeża najwyżej VS_BUDGET par: najpierw brakujące, potem z poprzedniego patcha, potem najstarsze.
VS_MIN_GAMES = 1000
VS_BUDGET = 2500
TIER_LETTERS = ["", "S+", "S", "S-", "A+", "A", "A-", "B+", "B", "B-", "C+", "C", "C-", "D+", "D", "D-"]
UA = "Mozilla/5.0 (X11; Linux x86_64) lol-matchupy/1.0 (prywatny projekt, 2x dziennie)"


def fetch(url, retries=3):
    last = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=40) as r:
                body = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    body = gzip.decompress(body)
                return body.decode("utf-8")
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last = e
            time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"fetch failed: {url}: {last}")


class QwikState:
    """Minimalny dekoder stanu Qwik: wartości w kontenerach to referencje base36 do objs."""

    def __init__(self, html):
        m = re.search(r'<script type="qwik/json">(.*?)</script>', html, re.S)
        if not m:
            raise ValueError("brak <script type=qwik/json> (zmienił się układ strony?)")
        self.objs = json.loads(m.group(1))["objs"]

    def ref(self, r):
        v = self.objs[int(r, 36)]
        if isinstance(v, dict):
            return {k: self.ref(x) for k, x in v.items()}
        if isinstance(v, list):
            return [self.ref(x) for x in v]
        return v

    def val(self, x):
        return self.ref(x) if isinstance(x, str) else x

    def find(self, *keys):
        for o in self.objs:
            if isinstance(o, dict) and all(k in o for k in keys):
                return o
        raise ValueError(f"brak obiektu z kluczami {keys} (zmienił się układ strony?)")

    def get(self, *keys):
        o = self.find(*keys)
        return {k: self.val(v) for k, v in o.items()}


def parse_counters(html):
    q = QwikState(html)
    ctx = q.find("tier", "patch", "champion", "currentPatch")
    block = q.find("stats", "counters", "response")
    stats = q.val(block["stats"])
    counters = q.val(block["counters"]) if isinstance(block["counters"], str) else [q.val(c) for c in block["counters"]]
    return {
        "tier": q.val(ctx["tier"]),
        "lane": stats["lane"],
        "wr": float(stats["wr"]),
        "pr": float(stats.get("pr") or 0),
        "counters": counters,
    }


def skill_string(order_id):
    # 213114121242233 -> "WQEQQRQWQWRWWEE" (1=Q, 2=W, 3=E, 4=R)
    return "".join("QWER"[int(d) - 1] for d in str(order_id) if d in "1234")


def build_from_summary(s):
    it = s["items"]
    top3 = lambda lst: [[x["id"], round(x["wr"], 2), x["n"]] for x in (lst or [])[:3]]
    if "core" in it:
        core = {"set": it["core"]["set"], "wr": it["core"]["wr"], "n": it["core"]["n"]}
    else:  # strona matchupu: item1..item3 osobno
        parts = [it[k] for k in ("item1", "item2", "item3") if it.get(k)]
        core = {"set": [x["id"] for x in parts], "items": [[x["id"], round(x["wr"], 2), x["n"]] for x in parts]}
    return {
        "runes": {"pri": s["runes"]["set"]["pri"], "sec": s["runes"]["set"]["sec"], "mod": s["runes"]["set"]["mod"],
                  "wr": s["runes"]["wr"], "n": s["runes"]["n"]},
        "sums": {"ids": s["sums"]["ids"], "wr": s["sums"]["wr"], "n": s["sums"]["n"]},
        "skillPriority": s["skillpriority"]["id"],
        "skillOrder": skill_string(s["skillorder"]["id"]),
        "start": {"set": it["start"]["set"], "wr": it["start"]["wr"], "n": it["start"]["n"]},
        "core": core,
        "item4": top3(it.get("item4")), "item5": top3(it.get("item5")), "item6": top3(it.get("item6")),
    }


def parse_build(html):
    q = QwikState(html)
    ctx = q.get("tier", "patch", "champion", "currentPatch")
    nav = q.get("avgWr", "analysed", "cid", "lane", "defaultLane", "lanes")
    st = q.get("patch", "defaultLane", "cid", "lane", "queue", "wr", "avgWr", "pr", "n")
    s = q.get("skillpriority", "skillorder", "sums", "runes", "items")
    meta = q.get("patch", "champions", "items", "runes", "spells", "champPath")
    build = {"wr": st["wr"], "pr": st["pr"], "br": st.get("br"), "n": st["n"], "rank": st.get("rank"),
             "rankTotal": st.get("rankTotal"), "tier": st.get("tier")}
    build.update(build_from_summary(s))
    return {
        "tier": ctx["tier"], "patch": ctx["patch"], "lane": nav["lane"], "defaultLane": nav["defaultLane"],
        "lanes": nav["lanes"] or {}, "build": build,
        "champions": meta["champions"], "champPath": meta["champPath"],
        "items": meta["items"], "runeNames": meta["runes"], "spells": meta["spells"],
    }


def parse_vs_build(html):
    q = QwikState(html)
    ctx = q.get("tier", "patch", "champion", "currentPatch", "vs", "vsLane", "lane")
    s = q.get("skillpriority", "skillorder", "sums", "runes", "items")
    return {"tier": ctx["tier"], "lane": ctx["lane"], "vs": ctx["vs"], "build": build_from_summary(s)}


def parse_tierlist(html, cid2key):
    q = QwikState(html)
    ctx = q.get("tier", "patch", "champion", "currentPatch", "lane")
    block = q.find("queue", "fields", "cid")
    rows = q.val(block["cid"])
    out = {}
    for cid, r in rows.items():
        key = cid2key.get(str(cid))
        if key and r.get("tier"):
            out[key] = r
    return {"patch": ctx["patch"], "lane": ctx["lane"], "tier": ctx["tier"], "rows": out}


def prev_patch(patch):
    major, minor = (int(x) for x in patch.split("."))
    return f"{major}.{minor - 1}" if minor > 1 else f"{major - 1}.24"


def rows_from(page, cid2key):
    out = []
    for c in page["counters"]:
        key = cid2key.get(str(c["cid"]))
        if not key:
            continue
        # [przeciwnik, WR tej postaci vs przeciwnik, gry, d1, d2]
        out.append([key, round(float(c["vsWr"]), 2), int(c["n"]), round(float(c["d1"]), 2), round(float(c["d2"]), 2)])
    return out


def ddragon_assets(cid2key):
    """Ikony z oficjalnego CDN Riota: postacie, czary przywoływacza, runy."""
    ver = json.loads(fetch(f"{DDRAGON}/api/versions.json"))[0]
    champs = json.loads(fetch(f"{DDRAGON}/cdn/{ver}/data/en_US/champion.json"))["data"]
    summ = json.loads(fetch(f"{DDRAGON}/cdn/{ver}/data/en_US/summoner.json"))["data"]
    trees = json.loads(fetch(f"{DDRAGON}/cdn/{ver}/data/en_US/runesReforged.json"))
    champ_img = {}
    for c in champs.values():
        key = cid2key.get(str(c["key"]))
        if key:
            champ_img[key] = c["image"]["full"]
    spell_img = {s["key"]: s["image"]["full"] for s in summ.values()}
    runes = {}
    for t in trees:
        runes[str(t["id"])] = {"name": t["name"], "icon": t["icon"], "tree": True}
        for slot in t["slots"]:
            for r in slot["runes"]:
                runes[str(r["id"])] = {"name": r["name"], "icon": r["icon"], "treeId": t["id"]}
    return {"version": ver, "champ": champ_img, "spell": spell_img, "runes": runes}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="site/data")
    ap.add_argument("--limit", type=int, default=0, help="tylko N pierwszych postaci (test)")
    ap.add_argument("--vs-builds", action="store_true",
                    help="odśwież też partię buildów pod matchupy (uruchamiane raz dziennie)")
    ap.add_argument("--vs-budget", type=int, default=VS_BUDGET, help="ile par odświeżyć w tym przebiegu")
    ap.add_argument("--prev", default="site/data", help="katalog z poprzednimi danymi (buildy pod matchup)")
    args = ap.parse_args()

    requests = 0
    errors = []

    def get(url):
        nonlocal requests
        requests += 1
        time.sleep(DELAY_S)
        return fetch(url)

    # Przebieg 1: domyślna strona buildu każdej postaci -> udział linii + build głównej linii + słowniki.
    first = parse_build(get(BUILD.format(champ="ahri", tier=BUILD_TIER, lanearg="")))
    champions = first["champions"]
    cid2key = {str(k): v for k, v in first["champPath"].items()}
    keys = sorted(champions)
    if args.limit:
        keys = keys[: args.limit]
    patch = first["patch"]
    print(f"patch {patch}, {len(keys)} postaci", flush=True)

    builds = {l: {} for l in LANES}
    counters = {t: {l: {} for l in LANES} for t in TIERS}
    lane_share = {}
    for champ in keys:
        try:
            p = parse_build(get(BUILD.format(champ=champ, tier=BUILD_TIER, lanearg="")))
            lane_share[champ] = p["lanes"]
            if p["lanes"].get(p["lane"], 0) >= MIN_LANE_SHARE:
                builds[p["lane"]][champ] = p["build"]
        except Exception as e:  # noqa: BLE001
            errors.append(f"{champ}/build: {e}")
            print("BŁĄD", errors[-1], flush=True)

    # Przebieg 2: buildy pozostałych linii i matchupy dla każdej linii, na której postać gra.
    for champ in keys:
        for lane in LANES:
            if lane_share.get(champ, {}).get(lane, 0) < MIN_LANE_SHARE:
                continue
            if champ not in builds[lane]:
                try:
                    p = parse_build(get(BUILD.format(champ=champ, tier=BUILD_TIER, lanearg=f"&lane={lane}")))
                    if p["lane"] != lane:
                        raise ValueError(f"strona zwróciła lane={p['lane']}")
                    builds[lane][champ] = p["build"]
                except Exception as e:  # noqa: BLE001
                    errors.append(f"{champ}/{lane}/build: {e}")
                    print("BŁĄD", errors[-1], flush=True)
            for tier in TIERS:
                try:
                    p = parse_counters(get(COUNTERS.format(champ=champ, lane=lane, tier=tier)))
                    if p["lane"] != lane or p["tier"] != tier:
                        raise ValueError(f"strona zwróciła lane={p['lane']} tier={p['tier']}")
                    counters[tier][lane][champ] = {"wr": p["wr"], "pr": p["pr"], "vs": rows_from(p, cid2key)}
                except Exception as e:  # noqa: BLE001
                    errors.append(f"{champ}/{lane}/{tier}: {e}")
                    print("BŁĄD", errors[-1], flush=True)

    # Tier lista każdej roli dla bieżącego i poprzedniego patcha (strzałki zmian).
    prev = prev_patch(patch)
    tierlist = {t: {} for t in TIERS}
    for tier in TIERS:
        for lane in LANES:
            try:
                cur = parse_tierlist(get(TIERLIST.format(lane=lane, tier=tier, patcharg="")), cid2key)
                if cur["lane"] != lane or cur["tier"] != tier:
                    raise ValueError(f"strona zwróciła lane={cur['lane']} tier={cur['tier']}")
                old = {}
                try:
                    o = parse_tierlist(get(TIERLIST.format(lane=lane, tier=tier, patcharg=f"&patch={prev}")), cid2key)
                    if o["patch"] == prev:
                        old = o["rows"]
                except Exception as e:  # noqa: BLE001  brak poprzedniego patcha nie blokuje zapisu
                    print("uwaga: brak tier listy poprzedniego patcha", lane, tier, e, flush=True)
                rows = {}
                for k, r in cur["rows"].items():
                    if keys and k not in keys:
                        continue
                    o = old.get(k)
                    # [ranking, tier (litery), WR, PR, BR, gry, WR poprzedni, PR poprzedni, ranking poprzedni]
                    rows[k] = [r["rank"], TIER_LETTERS[r["tier"]] if r["tier"] < len(TIER_LETTERS) else "?",
                               round(r["wr"], 2), round(r["pr"], 2), round(r["br"], 2), r["games"],
                               round(o["wr"], 2) if o else None, round(o["pr"], 2) if o else None,
                               o["rank"] if o else None]
                tierlist[tier][lane] = rows
            except Exception as e:  # noqa: BLE001
                errors.append(f"tierlist/{lane}/{tier}: {e}")
                print("BŁĄD", errors[-1], flush=True)

    # Buildy pod matchup: wszystkie pary z min. VS_MIN_GAMES grami, odświeżane partiami.
    vs_builds = None
    if args.vs_builds:
        vs_builds = {l: {} for l in LANES}
        targets = []
        for lane in LANES:
            for champ, entry in counters[BUILD_TIER][lane].items():
                old = {}
                path = os.path.join(args.prev, "vs", lane, f"{champ}.json")
                if os.path.exists(path):
                    with open(path, encoding="utf-8") as f:
                        old = json.load(f).get("builds", {})
                for r in entry["vs"]:
                    if r[2] < VS_MIN_GAMES or r[0] == champ:
                        continue
                    o = old.get(r[0])
                    if o:
                        o["wr"], o["n"] = r[1], r[2]
                        vs_builds[lane].setdefault(champ, {})[r[0]] = o
                    prio = (0 if not o else 1 if o.get("p") != patch else 2, (o or {}).get("t", ""))
                    targets.append((prio, lane, champ, r))
        targets.sort(key=lambda x: x[0])
        todo = targets[: args.vs_budget]
        print(f"buildy pod matchup: {len(targets)} par, odświeżam {len(todo)}", flush=True)
        stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        for _, lane, champ, r in todo:
            try:
                p = parse_vs_build(get(VS_BUILD.format(champ=champ, vs=r[0], lane=lane, tier=BUILD_TIER)))
                if p["lane"] != lane or p["vs"] != r[0]:
                    raise ValueError(f"strona zwróciła lane={p['lane']} vs={p['vs']}")
                b = p["build"]
                b["wr"], b["n"], b["p"], b["t"] = r[1], r[2], patch, stamp
                vs_builds[lane].setdefault(champ, {})[r[0]] = b
            except Exception as e:  # noqa: BLE001
                errors.append(f"{champ}/vs/{r[0]}/{lane}: {e}")
                print("BŁĄD", errors[-1], flush=True)

    try:
        assets = ddragon_assets(cid2key)
    except Exception as e:  # noqa: BLE001
        print("PRZERWANO: Data Dragon niedostępny:", e, file=sys.stderr)
        sys.exit(2)

    sets = {f"{t}/{l}": len(counters[t][l]) for t in TIERS for l in LANES}
    sets.update({f"build/{l}": len(builds[l]) for l in LANES})
    sets.update({f"tierlist/{t}/{l}": len(tierlist[t].get(l, {})) for t in TIERS for l in LANES})
    if vs_builds is not None:
        sets.update({f"vs/{l}": sum(len(v) for v in vs_builds[l].values()) for l in LANES})
    print(f"zapytań: {requests}, błędów: {len(errors)}, zestawy: {sets}", flush=True)

    # Kontrola jakości: przerwij bez zapisu, jeśli wynik wygląda na zepsuty.
    min_per_set = 1 if args.limit else 15
    bad = [k for k, n in sets.items() if n < min_per_set and not k.startswith("vs/")]
    if bad or len(errors) > max(3, requests * 0.1):
        print("PRZERWANO: za mało danych lub za dużo błędów", bad, errors[:10], file=sys.stderr)
        sys.exit(2)

    # Pełne słowniki: buildy pod matchup z poprzednich przebiegów też muszą mieć nazwy.
    items = first["items"]
    runes = dict(assets["runes"])
    for k, v in first["runeNames"].items():  # odłamki statystyk (5001 itd.) nie mają ikon w Data Dragon
        runes.setdefault(k, {"name": v})

    os.makedirs(args.out, exist_ok=True)
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    meta = {
        "updated": now, "patch": patch, "prevPatch": prev, "tiers": TIERS, "lanes": LANES, "buildTier": BUILD_TIER,
        "champions": champions,
        "laneShare": {k: {l: v for l, v in s.items() if v >= MIN_LANE_SHARE} for k, s in lane_share.items()},
        "ddragon": {"version": assets["version"], "champ": assets["champ"], "spell": assets["spell"]},
        "items": items, "runes": runes, "spells": first["spells"],
        "source": "lolalytics.com", "errors": errors,
    }
    for tier in TIERS:
        with open(os.path.join(args.out, f"{tier}.json"), "w", encoding="utf-8") as f:
            json.dump(counters[tier], f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(args.out, "builds.json"), "w", encoding="utf-8") as f:
        json.dump(builds, f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(args.out, "tierlist.json"), "w", encoding="utf-8") as f:
        json.dump(tierlist, f, ensure_ascii=False, separators=(",", ":"))
    if vs_builds is not None:
        index = {}
        for lane in LANES:
            os.makedirs(os.path.join(args.out, "vs", lane), exist_ok=True)
            index[lane] = {}
            for champ, opps in vs_builds[lane].items():
                index[lane][champ] = sorted(opps)
                with open(os.path.join(args.out, "vs", lane, f"{champ}.json"), "w", encoding="utf-8") as f:
                    json.dump({"tier": BUILD_TIER, "builds": opps}, f, ensure_ascii=False, separators=(",", ":"))
        with open(os.path.join(args.out, "vs", "index.json"), "w", encoding="utf-8") as f:
            json.dump({"updated": now, "tier": BUILD_TIER, "minGames": VS_MIN_GAMES, "champs": index}, f,
                      ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(args.out, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"))
    print("zapisano", args.out, flush=True)


if __name__ == "__main__":
    main()
