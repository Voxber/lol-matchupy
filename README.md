# LoL matchupy

Statyczna strona z matchupami i buildami dla wszystkich ról (top, dżungla, mid, ADC, support): kto kontruje postać, z kim ona wygrywa, jakie runy, czary, kolejność skilli i przedmioty wybierać.
Dane pochodzą z [LoLalytics](https://lolalytics.com) (matchupy: Platinum+ i Emerald+, buildy: Platinum+, bieżący patch), ikony z Riot Data Dragon. Odświeżanie 2× dziennie przez GitHub Actions.

## Jak to działa

- `scraper/scrape.py` (sam Python, bez zależności) pobiera strony kontr i buildów z LoLalytics i odczytuje dane ze stanu Qwik osadzonego w HTML, a z Data Dragon nazwy plików ikon. Jeden przebieg to ok. 1150 zapytań i ok. 25 minut. Wynik trafia do `site/data/*.json`.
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
- `site/data/meta.json`: nazwy postaci, przedmiotów i run, udział ról, mapowanie ikon Data Dragon.
Postać trafia do linii, jeśli gra tam co najmniej 3% swoich gier.
