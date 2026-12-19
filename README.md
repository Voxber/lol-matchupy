# LoL matchupy

Statyczna strona z matchupami, buildami (ogólnymi i pod konkretny matchup) i tier listą dla wszystkich ról (top, dżungla, mid, ADC, support): kto kontruje postać, z kim ona wygrywa, jakie runy, czary, kolejność skilli i przedmioty wybierać.
Dane pochodzą z [LoLalytics](https://lolalytics.com) (matchupy: Platinum+ i Emerald+, buildy: Platinum+, bieżący patch), ikony z Riot Data Dragon. Odświeżanie 2× dziennie przez GitHub Actions.

## Jak to działa

- `scraper/scrape.py` (sam Python, bez zależności) pobiera strony kontr i buildów z LoLalytics i odczytuje dane ze stanu Qwik osadzonego w HTML, a z Data Dragon nazwy plików ikon. Wieczorny przebieg to ok. 1170 zapytań i ok. 25 minut; poranny dodatkowo odświeża partię 2500 buildów pod matchup (`--vs-builds --vs-budget 2500`, ok. +50 minut). Buildy pod matchup obejmują każdą parę z min. 1000 gier w Platinum+ (ok. 7500 par), najpierw brakujące, potem z poprzedniego patcha, potem najstarsze, więc każda para odświeża się mniej więcej co 3 dni. Wynik trafia do `site/data/*.json`.
- `.github/workflows/update-data.yml` uruchamia scraper o 6:15 i 18:15 czasu polskiego, commituje nowe dane i publikuje stronę.
- Gdy pobieranie się nie uda, stare dane zostają, a workflow zakłada issue z etykietą `scraper-alert` (GitHub wyśle powiadomienie). Kolejny udany przebieg zamyka issue.
- `.github/workflows/pages.yml` publikuje katalog `site/` na GitHub Pages.

## Lokalnie

```sh
python scraper/scrape.py --limit 10      # szybki test na 10 postaciach
python -m http.server -d site 8000       # http://localhost:8000
```

## Dane

- `site/data/<tier>.json`: `{rola: {postać: {wr, pr, vs: [[przeciwnik, winrate postaci, gry, Δ1, Δ2], ...]}}}`.
- `site/data/builds.json`: `{rola: {postać: {runes, sums, skillOrder, start, core, item4..6, ...}}}`.
- `site/data/tierlist.json`: `{tier: {rola: {postać: [ranking, tier, WR, PR, BR, gry, WR poprz. patcha, PR poprz. patcha, ranking poprz. patcha]}}}`.
- `site/data/vs/index.json`: lista dostępnych buildów pod matchup `{champs: {rola: {postać: [przeciwnicy]}}}`.
- `site/data/vs/<rola>/<postać>.json`: buildy pod matchup `{builds: {przeciwnik: build}}` (`p` = patch, `t` = data pobrania).
- `site/data/meta.json`: nazwy postaci, przedmiotów i run, udział ról, mapowanie ikon Data Dragon.
Postać trafia do linii, jeśli gra tam co najmniej 3% swoich gier.
