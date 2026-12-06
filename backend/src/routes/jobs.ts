import { Router } from 'express';
import fs from 'node:fs';
import { enqueueApplications, preparePackForJob } from '../appliers/index.js';
import {
  getApplicationPackByJobId,
  getJobById,
  listJobs,
  updateJobApplicationState,
  updateJobDecision,
} from '../db/database.js';
import { rescoreExistingJobs } from '../services/geminiService.js';
import { sseBus } from '../services/sseBus.js';
import type { UserDecision } from '../../../shared/types.js';

export const jobsRouter = Router();

jobsRouter.get('/', (req, res) => {
  const hours = req.query.hours !== undefined ? Number(req.query.hours) : 24;
  const minScore = req.query.minScore !== undefined ? Number(req.query.minScore) : undefined;
  const decision = (req.query.decision as UserDecision | 'all') || 'all';
  const atsType = (req.query.atsType as string) || 'all';
  const search = (req.query.search as string) || '';
  const onlyRelevant = req.query.onlyRelevant === 'true';

  const jobs = listJobs({ hours, minScore, decision, atsType, search, onlyRelevant });
  res.json({ jobs });
});

jobsRouter.get('/:id', (req, res) => {
  const job = getJobById(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'המשרה לא נמצאה.' });
    return;
  }
  const pack = getApplicationPackByJobId(job.id);
  res.json({ job, pack });
});

jobsRouter.patch('/:id/decision', (req, res) => {
  const decision = req.body?.decision as UserDecision;
  if (!['pending', 'approved', 'rejected'].includes(decision)) {
    res.status(400).json({ error: 'סטטוס החלטה לא חוקי.' });
    return;
  }
  const job = updateJobDecision(req.params.id, decision);
  if (!job) {
    res.status(404).json({ error: 'המשרה לא נמצאה.' });
    return;
  }
  sseBus.emit('application_update', { job });
  res.json({ job });
});

jobsRouter.patch('/:id/status', (req, res) => {
  const status = req.body?.status;
  const log = req.body?.log;
  const job = updateJobApplicationState(req.params.id, status, log);
  if (!job) {
    res.status(404).json({ error: 'המשרה לא נמצאה.' });
    return;
  }
  sseBus.emit('application_update', { job });
  res.json({ job });
});

jobsRouter.post('/rescore', async (req, res) => {
  try {
    const hours = Number(req.body?.hours || 48);
    const force = Boolean(req.body?.force);
    const result = await rescoreExistingJobs(hours, force);
    res.json(result);
  } catch (err) {
    res.status(500).json({
      rescored: 0,
      usedGemini: false,
      error: err instanceof Error ? err.message : 'שגיאה בדירוג המשרות מחדש',
    });
  }
});

jobsRouter.post('/apply-batch', (req, res) => {
  const jobIds = Array.isArray(req.body?.jobIds) ? (req.body.jobIds as string[]) : [];
  if (jobIds.length === 0) {
    res.status(400).json({ error: 'יש לסמן לפחות משרה אחת ב-וי.' });
    return;
  }
  enqueueApplications(jobIds);
  res.json({ queued: jobIds.length, jobIds });
});

jobsRouter.post('/:id/prepare-pack', async (req, res) => {
  try {
    const pack = await preparePackForJob(req.params.id);
    const job = getJobById(req.params.id);
    res.json({ job, pack });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'שגיאה ביצירת חבילת הגשה',
    });
  }
});

jobsRouter.get('/:id/tailored-cv.pdf', (req, res) => {
  const pack = getApplicationPackByJobId(req.params.id);
  if (!pack) {
    res.status(404).json({ error: 'חבילת הגשה לא נמצאה עבור משרה זו.' });
    return;
  }

  if (pack.tailoredCvPdfPath && fs.existsSync(pack.tailoredCvPdfPath)) {
    if (pack.tailoredCvPdfPath.endsWith('.pdf')) {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="tailored-cv-${req.params.id.slice(0, 8)}.pdf"`);
      fs.createReadStream(pack.tailoredCvPdfPath).pipe(res);
      return;
    }
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(pack.tailoredCvHtml);
});

jobsRouter.get('/:id/screenshot', (req, res) => {
  const pack = getApplicationPackByJobId(req.params.id);
  if (!pack?.screenshotPath || !fs.existsSync(pack.screenshotPath)) {
    res.status(404).json({ error: 'לא נשמר צילום מסך להגשה זו.' });
    return;
  }
  res.setHeader('Content-Type', 'image/png');
  fs.createReadStream(pack.screenshotPath).pipe(res);
});
