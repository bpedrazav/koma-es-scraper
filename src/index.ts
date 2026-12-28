import cors from 'cors';
import 'dotenv/config';
import express from 'express';
import {
  fetchManhwaWebChapters,
  fetchManhwaWebPages,
  type SpanishChapterItem,
} from './sources/manhwaweb.js';
import { fetchOlympusChapters, fetchOlympusPages } from './sources/olympus.js';

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

function getBaseUrl(req: express.Request): string {
  const configured = process.env.PUBLIC_URL?.trim().replace(/\/+$/, '');
  if (configured) return configured;
  const proto = req.headers['x-forwarded-proto']?.toString().split(',')[0]?.trim() || req.protocol;
  return `${proto}://${req.get('host')}`;
}

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'koma-es-scraper' });
});

app.get('/chapters', async (req, res) => {
  const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
  const order = req.query.order === 'desc' ? 'desc' : 'asc';

  if (!title) {
    res.status(400).json({ error: 'Query parameter "title" is required.' });
    return;
  }

  try {
    let chapters: SpanishChapterItem[] = await fetchManhwaWebChapters(title, order);
    if (chapters.length === 0) {
      chapters = await fetchOlympusChapters(title, order);
    }
    res.json({ data: chapters, title, order });
  } catch (err) {
    console.error('Error in /chapters:', err);
    res.status(502).json({ error: 'Failed to fetch Spanish chapters' });
  }
});

app.get('/pages', async (req, res) => {
  const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';

  if (!id) {
    res.status(400).json({ error: 'Query parameter "id" is required.' });
    return;
  }

  try {
    const result = id.startsWith('ol:')
      ? await fetchOlympusPages(id)
      : await fetchManhwaWebPages(id);
    if (!result) {
      res.status(404).json({ error: 'Chapter not found', id });
      return;
    }

    const baseUrl = getBaseUrl(req);
    const proxiedPages = result.pages.map(
      (pageUrl) => `${baseUrl}/image?url=${encodeURIComponent(pageUrl)}`
    );

    res.json({
      chapter: result.chapter,
      title: result.title,
      pages: proxiedPages,
    });
  } catch (err) {
    console.error('Error in /pages:', err);
    res.status(502).json({ error: 'Failed to fetch Spanish chapter pages' });
  }
});

app.get('/image', async (req, res) => {
  const targetUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!targetUrl) {
    res.status(400).json({ error: 'Query parameter "url" is required.' });
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    res.status(400).json({ error: 'Invalid URL.' });
    return;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    res.status(400).json({ error: 'Unsupported protocol.' });
    return;
  }

  try {
    const referer = parsed.hostname.includes('imolbl') || parsed.hostname.includes('olympus')
      ? 'https://olympusbiblioteca.com/'
      : 'https://manhwaweb.com/';
    const upstream = await fetch(parsed.toString(), {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Referer: referer,
      },
    });

    if (!upstream.ok) {
      res.status(upstream.status).json({ error: 'Failed to fetch upstream image' });
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'image/webp';
    const arrayBuffer = await upstream.arrayBuffer();
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(Buffer.from(arrayBuffer));
  } catch (err) {
    console.error('Error in /image:', err);
    res.status(502).json({ error: 'Image proxy error' });
  }
});

app.listen(PORT, () => {
  console.log(`koma-es-scraper running on http://localhost:${PORT}`);
});
