import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { isCrawlRunning, resolveBrokenSources } from '../crawlers/orchestrator.js';
import {
  deleteSource,
  getEffectiveGeminiApiKey,
  getProfile,
  getSettings,
  listCrawlRuns,
  listSources,
  toggleSource,
  updateSettings,
  upsertSource,
} from '../db/database.js';
import { listAvailableGeminiModels, rescoreExistingJobs, testGeminiConnection } from '../services/geminiService.js';
import { restartScheduler, triggerCrawlNow } from '../services/scheduler.js';
import type { AtsType, UpdateSettingsPayload } from '../../../shared/types.js';

export const crawlRouter = Router();

crawlRouter.post('/run', async (req, res) => {
  if (isCrawlRunning()) {
    res.status(409).json({ error: 'סריקה חיה כבר פעילה כרגע.' });
    return;
  }
  const rawHours = Number(req.body?.freshnessHours);
  const overrideHours = Number.isFinite(rawHours) && rawHours >= 1 && rawHours <= 168 ? rawHours : undefined;
  if (overrideHours !== undefined) {
    updateSettings({ freshnessHours: overrideHours });
  }
  // Launch asynchronously and stream live events via SSE, also return run summary if quick or started state
  const promise = triggerCrawlNow(overrideHours);
  const waitFlag = req.query.wait === 'true';
  if (waitFlag) {
    try {
      const run = await promise;
      res.json({ run });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'שגיאה בסריקה' });
    }
    return;
  }

  promise.catch((err) => console.error('[CrawlRoute] Async crawl error:', err));
  res.status(202).json({ started: true, message: 'הסריקה החיה התחילה ברקע!' });
});

crawlRouter.get('/runs', (_req, res) => {
  res.json({
    running: isCrawlRunning(),
    runs: listCrawlRuns(20),
  });
});

export const sourcesRouter = Router();

sourcesRouter.get('/', (_req, res) => {
  res.json({ sources: listSources() });
});

sourcesRouter.post('/resolve-all', async (_req, res) => {
  try {
    const results = await resolveBrokenSources();
    res.json({
      repaired: results.filter((r) => r.status === 'repaired').length,
      notFound: results.filter((r) => r.status === 'not_found').length,
      results,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'שגיאה בתיקון המקורות' });
  }
});

sourcesRouter.post('/', (req, res) => {
  const { name, atsType, identifier, url } = req.body as {
    name?: string;
    atsType?: AtsType;
    identifier?: string;
    url?: string;
  };
  if (!name?.trim() || !atsType) {
    res.status(400).json({ error: 'יש לספק שם חברה וסוג מערכת גיוס.' });
    return;
  }
  const cleanId = (identifier || url || name).trim();
  const cleanUrl =
    url?.trim() ||
    (atsType === 'greenhouse'
      ? `https://boards.greenhouse.io/${cleanId}`
      : atsType === 'lever'
        ? `https://jobs.lever.co/${cleanId}`
        : atsType === 'ashby'
          ? `https://jobs.ashbyhq.com/${cleanId}`
          : atsType === 'workable'
            ? `https://apply.workable.com/${cleanId}/`
            : atsType === 'smartrecruiters'
              ? `https://jobs.smartrecruiters.com/${cleanId}`
              : atsType === 'workday'
                ? `https://${cleanId.split('|')[0]}/${cleanId.split('|')[2] || ''}`
                : cleanId);

  const created = upsertSource({
    id: `custom-${uuidv4().slice(0, 8)}`,
    name: name.trim(),
    atsType,
    identifier: cleanId,
    url: cleanUrl,
    enabled: true,
    lastStatus: 'idle',
  });
  res.status(201).json({ source: created });
});

sourcesRouter.patch('/:id', (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  const updated = toggleSource(req.params.id, enabled);
  if (!updated) {
    res.status(404).json({ error: 'מקור לא נמצא.' });
    return;
  }
  res.json({ source: updated });
});

sourcesRouter.delete('/:id', (req, res) => {
  deleteSource(req.params.id);
  res.json({ ok: true });
});

export const settingsRouter = Router();

settingsRouter.get('/', (_req, res) => {
  res.json({ settings: getSettings() });
});

settingsRouter.put('/', (req, res) => {
  const payload = req.body as UpdateSettingsPayload;
  const updated = updateSettings(payload);
  restartScheduler();
  if ((payload.geminiApiKey || payload.geminiModel) && getEffectiveGeminiApiKey() && getProfile()) {
    rescoreExistingJobs(48).catch((err) => console.error('[Settings] Auto-rescore failed:', err));
  }
  res.json({ settings: updated });
});

settingsRouter.post('/test-gemini', async (req, res) => {
  const { geminiApiKey, geminiModel } = (req.body || {}) as {
    geminiApiKey?: string;
    geminiModel?: string;
  };
  const result = await testGeminiConnection(geminiApiKey, geminiModel);
  res.json(result);
});

settingsRouter.get('/models', async (_req, res) => {
  const models = await listAvailableGeminiModels();
  res.json({ models });
});
