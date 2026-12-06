import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { isCrawlRunning } from './crawlers/orchestrator.js';
import { getEffectiveGeminiApiKey, getProfile, initDatabase, listCrawlRuns } from './db/database.js';
import { crawlRouter, settingsRouter, sourcesRouter } from './routes/crawlAndSettings.js';
import { jobsRouter } from './routes/jobs.js';
import { profileRouter } from './routes/profile.js';
import { restartScheduler } from './services/scheduler.js';
import { sseBus } from './services/sseBus.js';

initDatabase();

const app = express();

app.use(
  cors({
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((s) => s.trim()),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Access-Token'],
  }),
);

app.use(express.json({ limit: '4mb' }));

// Optional personal access token for private cloud self-hosting (GitHub Pages -> your server)
app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next();
  if (!config.backendAccessToken) return next();

  const headerToken = req.header('X-Access-Token') || '';
  const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
  if (headerToken === config.backendAccessToken || queryToken === config.backendAccessToken) {
    return next();
  }
  res.status(401).json({ error: 'נדרש מפתח גישה (X-Access-Token) תואם לשרת הפרטי שלך.' });
});

app.get('/api/health', (_req, res) => {
  const runs = listCrawlRuns(1);
  res.json({
    ok: true,
    hasProfile: Boolean(getProfile()),
    hasGeminiKey: Boolean(getEffectiveGeminiApiKey()),
    crawlerRunning: isCrawlRunning(),
    lastCrawlAt: runs[0]?.finishedAt || runs[0]?.startedAt || null,
    authRequired: Boolean(config.backendAccessToken),
  });
});

app.get('/api/events', (req, res) => {
  sseBus.addClient(res);
});

app.use('/api/profile', profileRouter);
app.use('/api/jobs', jobsRouter);
app.use('/api/crawl', crawlRouter);
app.use('/api/sources', sourcesRouter);
app.use('/api/settings', settingsRouter);

// Optional static frontend serving when frontend/dist exists (Docker / Render / local build)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distCandidates = [
  path.resolve(__dirname, '../../frontend/dist'),
  path.resolve(__dirname, '../../../../frontend/dist'),
  path.resolve(process.cwd(), 'frontend/dist'),
  path.resolve(process.cwd(), '../frontend/dist'),
];
const frontendDist = distCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.html')));

if (frontendDist) {
  app.use(
    express.static(frontendDist, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
      },
    }),
  );
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.status(200).type('html').send(`<!doctype html>
<html lang="he" dir="rtl">
<head><meta charset="utf-8"><title>JobPulse IL API</title></head>
<body style="font-family:sans-serif;padding:2rem;line-height:1.6">
  <h1>שרת ה-API של JobPulse IL פעיל</h1>
  <p>במצב פיתוח, הממשק הגרפי זמין בכתובת: <a href="http://localhost:5173">http://localhost:5173</a></p>
</body>
</html>`);
  });
}

app.listen(config.port, () => {
  console.log(`[JobPulse IL] Backend running on http://localhost:${config.port}`);
  restartScheduler();
});
