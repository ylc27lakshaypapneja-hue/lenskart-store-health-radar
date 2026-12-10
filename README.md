# Lenskart Store Health Radar

A static, zero-backend customer experience (CX) analytics dashboard tracking sampled public Google Maps health across Lenskart stores in India. Designed for one-click deployment to **GitHub Pages** (`lenskart-store-health-radar`) with all data baked in as static JSON.

> **Disclaimer:** Independent public-data sample analysis. Not affiliated with, sponsored by, or endorsed by Lenskart Solutions Pvt. Ltd. Every figure on this dashboard is a sample estimate, not an official Lenskart metric. Zero reviewer names or personal identifiers are stored.

## Views

1. **National Table** — Full sortable and filterable table across all active Lenskart India stores (filter by state, city, complaint theme, health band, or search; includes 24-month 1–2★ trend chart, 8-theme breakdown chart, and CSV export).
2. **Falling Fastest** — Top 50 stores with the sharpest 90-day sampled rating drop, each paired with its primary driving complaint theme and up to 3 anonymized verbatim quotes.
3. **New Stores (18m)** — Stores opened in the last 18 months (confirmed locator opening dates + inferred low-volume recent stores), flagged wherever their rating sits below their own city's median.
4. **City View** — Store health band distribution (`Critical <55`, `Watch 55–74`, `Healthy 75–87`, `Strong 88+`) across Indian cities, with one-click drilldown into the National Table.
5. **Methodology & Sampling** — Full transparency on what was sampled, what wasn't, theme classification (keywords + Gemini LLM pass), health score formula, and privacy verification.

## Project Structure

```text
lenskart-store-health-radar/
├── index.html                        # Static single-page dashboard
├── assets/
│   ├── styles.css                    # Clean card-based analytics UI
│   └── app.js                        # Client-side charts, filters, tables
├── data/
│   ├── dashboard-data.json           # Pre-computed static payload read by index.html
│   ├── stores-latest.json            # Latest active India store catalog
│   ├── reviews-latest.json           # Latest anonymized Google Places review sample
│   └── snapshots/                    # Dated monthly pulls (stores-, reviews-, dashboard-YYYY-MM-DD.json)
├── scripts/                          # Standalone rerunnable data pipeline (separate from site)
│   ├── 1-scrape-stores.mjs           # Pulls all active India stores from lenskart.com/stores API
│   ├── 2-fetch-google-reviews.mjs    # Fetches live Google ratings + sampled reviews via Google Places API (New)
│   ├── 3-tag-and-compute.mjs         # Keyword + Gemini LLM theme tagging & store/city/national metrics
│   ├── 4-verify-privacy-and-data.mjs # Audits all JSON outputs for zero reviewer PII & metric integrity
│   └── run-monthly-refresh.sh        # One-command monthly snapshot runner
└── .github/workflows/pages.yml       # GitHub Pages static deployment workflow
```

## Re-Running the Monthly Data Pipeline

Requires **Node.js 20+** (zero npm dependencies).

1. Copy `.env.example` to `.env` and add your keys (`.env` is gitignored):
   ```bash
   cp .env.example .env
   ```
   - `GOOGLE_PLACES_API_KEY`: Google Places API (New) key.
   - `GEMINI_API_KEY` (optional): Gemini API key for the LLM theme classification pass (`gemini-3.5-flash-lite`); falls back to deterministic keyword rules if omitted.

2. Run the standalone monthly refresh:
   ```bash
   ./scripts/run-monthly-refresh.sh
   ```
   Every run saves dated snapshots to `data/snapshots/` (`stores-YYYY-MM-DD.json`, `reviews-YYYY-MM-DD.json`, `dashboard-YYYY-MM-DD.json`) so consecutive months can be compared directly.

## Local Preview & GitHub Pages Deployment

Preview locally:
```bash
python3 -m http.server 8080
# Open http://localhost:8080
```

Deploy to GitHub Pages:
1. Create a GitHub repository named `lenskart-store-health-radar` and push `main`.
2. In **Settings → Pages**, choose **GitHub Actions** (uses `.github/workflows/pages.yml`) or **Deploy from a branch** (`main` / root).
