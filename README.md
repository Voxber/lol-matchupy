# LoL matchupy

Statyczna strona pokazująca kontry dla postaci na topie i midzie: kto ją kontruje i z kim ona wygrywa.
Dane pochodzą z [LoLalytics](https://lolalytics.com) (Platinum+ i Emerald+, bieżący patch) i są odświeżane 2× dziennie przez GitHub Actions.

## Jak to działa

- `scraper/scrape.py` (sam Python, bez zależności) pobiera strony kontr z LoLalytics i odczytuje dane ze stanu Qwik osadzonego w HTML. Wynik trafia do `site/data/*.json`.
- `.github/workflows/update-data.yml` uruchamia scraper o 6:15 i 18:15 czasu polskiego, commituje nowe dane i publikuje stronę.
- Gdy pobieranie się nie uda, stare dane zostają, a workflow zakłada issue z etykietą `scraper-alert` (GitHub wyśle powiadomienie). Kolejny udany przebieg zamyka issue.
- `.github/workflows/pages.yml` publikuje katalog `site/` na GitHub Pages.

## Lokalnie

```sh
python scraper/scrape.py --limit 10      # szybki test na 10 postaciach
python -m http.server -d site 8000       # http://localhost:8000
```

## Dane

`site/data/<tier>.json`: `{lane: {postać: {wr, pr, vs: [[przeciwnik, winrate postaci, gry, Δ1, Δ2], ...]}}}`.
Postać trafia do linii, jeśli gra tam co najmniej 3% swoich gier.
