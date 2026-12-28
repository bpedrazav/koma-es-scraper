import cors from 'cors';
import 'dotenv/config';
import express from 'express';

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

export interface SpanishChapterItem {
  id: string;
  chapter: string | null;
  title?: string | null;
  thumbnailUrl?: string | null;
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

  // TODO: Plug in Spanish source adapters here
  res.json({ data: [] as SpanishChapterItem[], title, order });
});

app.get('/pages', async (req, res) => {
  const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';

  if (!id) {
    res.status(400).json({ error: 'Query parameter "id" is required.' });
    return;
  }

  res.status(404).json({ error: 'Chapter not found', id });
});

app.listen(PORT, () => {
  console.log(`koma-es-scraper running on http://localhost:${PORT}`);
});
