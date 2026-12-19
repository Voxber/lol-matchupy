#!/usr/bin/env python3
"""Pobiera dane matchupów z LoLalytics i zapisuje je jako JSON dla strony.

Strony LoLalytics są renderowane przez Qwik i zawierają pełny stan w
<script type="qwik/json">. Odczytujemy z niego tablicę kontr zamiast parsować HTML.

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

BASE = "https://lolalytics.com/lol/{champ}/counters/?lane={lane}&vslane={lane}&tier={tier}"
LANES = ["top", "middle"]
TIERS = ["platinum_plus", "emerald_plus"]
# Postać trafia do danej linii, jeśli gra tam co najmniej tyle % swoich gier.
MIN_LANE_SHARE = 3.0
DELAY_S = 1.0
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


def parse_page(html):
    q = QwikState(html)
    ctx = q.find("tier", "patch", "champion", "currentPatch")
    block = q.find("stats", "counters", "response")
    stats = q.val(block["stats"])
    counters = q.val(block["counters"]) if isinstance(block["counters"], str) else [q.val(c) for c in block["counters"]]
    meta = q.find("champTitles", "champId", "champions")
    return {
        "tier": q.val(ctx["tier"]),
        "patch": q.val(ctx["patch"]),
        "lane": stats["lane"],
        "vsLane": stats["vsLane"],
        "wr": float(stats["wr"]),
        "pr": float(stats.get("pr") or 0),
        "lanes": stats.get("lanes") or {},
        "counters": counters,
        "champions": q.val(meta["champions"]),  # key -> nazwa
        "champPath": q.val(meta["champPath"]),  # cid -> key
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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="site/data")
    ap.add_argument("--limit", type=int, default=0, help="tylko N pierwszych postaci (test)")
    args = ap.parse_args()

    first = parse_page(fetch(BASE.format(champ="ahri", lane="middle", tier=TIERS[0])))
    champions = first["champions"]
    cid2key = {str(k): v for k, v in first["champPath"].items()}
    keys = sorted(champions)
    if args.limit:
        keys = keys[: args.limit]
    patch = first["patch"]
    print(f"patch {patch}, {len(keys)} postaci", flush=True)

    data = {t: {l: {} for l in LANES} for t in TIERS}
    errors = []
    requests = 0

    def grab(champ, lane, tier):
        nonlocal requests
        requests += 1
        time.sleep(DELAY_S)
        p = parse_page(fetch(BASE.format(champ=champ, lane=lane, tier=tier)))
        if p["lane"] != lane or p["tier"] != tier:
            raise ValueError(f"strona zwróciła lane={p['lane']} tier={p['tier']}")
        return p

    # Przebieg 1: każda postać na midzie w pierwszym tierze -> poznajemy udział linii.
    lane_share = {}
    for champ in keys:
        try:
            p = grab(champ, "middle", TIERS[0])
            lane_share[champ] = p["lanes"]
            if p["lanes"].get("middle", 0) >= MIN_LANE_SHARE:
                data[TIERS[0]]["middle"][champ] = {"wr": p["wr"], "pr": p["pr"], "vs": rows_from(p, cid2key)}
        except Exception as e:  # noqa: BLE001
            errors.append(f"{champ}/middle/{TIERS[0]}: {e}")
            print("BŁĄD", errors[-1], flush=True)

    # Przebieg 2: pozostałe kombinacje tylko dla postaci grających na danej linii.
    for tier in TIERS:
        for lane in LANES:
            if tier == TIERS[0] and lane == "middle":
                continue
            for champ in keys:
                if lane_share.get(champ, {}).get(lane, 0) < MIN_LANE_SHARE:
                    continue
                try:
                    p = grab(champ, lane, tier)
                    data[tier][lane][champ] = {"wr": p["wr"], "pr": p["pr"], "vs": rows_from(p, cid2key)}
                except Exception as e:  # noqa: BLE001
                    errors.append(f"{champ}/{lane}/{tier}: {e}")
                    print("BŁĄD", errors[-1], flush=True)

    total = sum(len(data[t][l]) for t in TIERS for l in LANES)
    print(f"zapytań: {requests}, zestawów: {total}, błędów: {len(errors)}", flush=True)

    # Kontrola jakości: przerwij bez zapisu, jeśli wynik wygląda na zepsuty.
    min_per_set = 5 if args.limit else 25
    bad = [f"{t}/{l}: {len(data[t][l])}" for t in TIERS for l in LANES if len(data[t][l]) < min_per_set]
    if bad or len(errors) > max(3, requests * 0.1):
        print("PRZERWANO: za mało danych lub za dużo błędów", bad, errors[:10], file=sys.stderr)
        sys.exit(2)

    os.makedirs(args.out, exist_ok=True)
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    meta = {"updated": now, "patch": patch, "tiers": TIERS, "lanes": LANES, "champions": champions,
            "source": "lolalytics.com", "errors": errors}
    for tier in TIERS:
        with open(os.path.join(args.out, f"{tier}.json"), "w", encoding="utf-8") as f:
            json.dump(data[tier], f, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(args.out, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    print("zapisano", args.out, flush=True)


if __name__ == "__main__":
    main()
