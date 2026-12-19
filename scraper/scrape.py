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
DDRAGON = "https://ddragon.leagueoflegends.com"
LANES = ["top", "jungle", "middle", "bottom", "support"]
TIERS = ["platinum_plus", "emerald_plus"]
BUILD_TIER = "platinum_plus"
# Postać trafia do danej linii, jeśli gra tam co najmniej tyle % swoich gier.
MIN_LANE_SHARE = 3.0
DELAY_S = 0.7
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


def parse_build(html):
    q = QwikState(html)
    ctx = q.get("tier", "patch", "champion", "currentPatch")
    nav = q.get("avgWr", "analysed", "cid", "lane", "defaultLane", "lanes")
    st = q.get("patch", "defaultLane", "cid", "lane", "queue", "wr", "avgWr", "pr", "n")
    s = q.get("skillpriority", "skillorder", "sums", "runes", "items")
    meta = q.get("patch", "champions", "items", "runes", "spells", "champPath")
    it = s["items"]
    top3 = lambda lst: [[x["id"], round(x["wr"], 2), x["n"]] for x in (lst or [])[:3]]
    build = {
        "wr": st["wr"], "pr": st["pr"], "n": st["n"], "rank": st.get("rank"), "rankTotal": st.get("rankTotal"),
        "tier": st.get("tier"),
        "runes": {"pri": s["runes"]["set"]["pri"], "sec": s["runes"]["set"]["sec"], "mod": s["runes"]["set"]["mod"],
                  "wr": s["runes"]["wr"], "n": s["runes"]["n"]},
        "sums": {"ids": s["sums"]["ids"], "wr": s["sums"]["wr"], "n": s["sums"]["n"]},
        "skillPriority": s["skillpriority"]["id"],
        "skillOrder": skill_string(s["skillorder"]["id"]),
        "start": {"set": it["start"]["set"], "wr": it["start"]["wr"], "n": it["start"]["n"]},
        "core": {"set": it["core"]["set"], "wr": it["core"]["wr"], "n": it["core"]["n"]},
        "item4": top3(it.get("item4")), "item5": top3(it.get("item5")), "item6": top3(it.get("item6")),
    }
    return {
        "tier": ctx["tier"], "patch": ctx["patch"], "lane": nav["lane"], "defaultLane": nav["defaultLane"],
        "lanes": nav["lanes"] or {}, "build": build,
        "champions": meta["champions"], "champPath": meta["champPath"],
        "items": meta["items"], "runeNames": meta["runes"], "spells": meta["spells"],
    }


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

    try:
        assets = ddragon_assets(cid2key)
    except Exception as e:  # noqa: BLE001
        print("PRZERWANO: Data Dragon niedostępny:", e, file=sys.stderr)
        sys.exit(2)

    sets = {f"{t}/{l}": len(counters[t][l]) for t in TIERS for l in LANES}
    sets.update({f"build/{l}": len(builds[l]) for l in LANES})
    print(f"zapytań: {requests}, błędów: {len(errors)}, zestawy: {sets}", flush=True)

    # Kontrola jakości: przerwij bez zapisu, jeśli wynik wygląda na zepsuty.
    min_per_set = 1 if args.limit else 15
    bad = [k for k, n in sets.items() if n < min_per_set]
    if bad or len(errors) > max(3, requests * 0.1):
        print("PRZERWANO: za mało danych lub za dużo błędów", bad, errors[:10], file=sys.stderr)
        sys.exit(2)

    # Słowniki tylko dla przedmiotów i run, które faktycznie występują w buildach.
    used_items, used_runes = set(), set()
    for l in LANES:
        for b in builds[l].values():
            used_items.update(map(str, b["start"]["set"] + b["core"]["set"]))
            for k in ("item4", "item5", "item6"):
                used_items.update(str(x[0]) for x in b[k])
            used_runes.update(map(str, b["runes"]["pri"] + b["runes"]["sec"] + b["runes"]["mod"]))
    items = {k: v for k, v in first["items"].items() if k in used_items}
    runes = {k: v for k, v in assets["runes"].items() if k in used_runes or v.get("tree")}
    for k in used_runes:  # odłamki statystyk (5001 itd.) nie mają ikon w Data Dragon
        if k not in runes and k in first["runeNames"]:
            runes[k] = {"name": first["runeNames"][k]}

    os.makedirs(args.out, exist_ok=True)
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    meta = {
        "updated": now, "patch": patch, "tiers": TIERS, "lanes": LANES, "buildTier": BUILD_TIER,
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
    with open(os.path.join(args.out, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"))
    print("zapisano", args.out, flush=True)


if __name__ == "__main__":
    main()
