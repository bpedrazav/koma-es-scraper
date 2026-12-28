# Koma Spanish Scraper

External Spanish chapter microservice for **Koma — Manga Reader**.

## Contract

- `GET /health` — Service status
- `GET /chapters?title=<manga-title>&order=asc|desc` — Returns `{ data: ChapterItem[] }`
- `GET /pages?id=<chapter-id>` — Returns `{ chapter, title, pages: string[] }`

## Running Locally

```bash
npm install
npm run dev
```

Then set `SPANISH_PROVIDER_URL=http://localhost:4000` in Koma's backend environment.
