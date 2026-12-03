import {
  getApplicationPackByJobId,
  getJobById,
  getProfile,
  getSettings,
  saveApplicationPack,
  updateJobApplicationState,
  updateJobDecision,
  updatePackScreenshot,
} from '../db/database.js';
import { generateTailoredApplicationPack } from '../services/geminiService.js';
import { sseBus } from '../services/sseBus.js';
import type { ApplicationPack } from '../../../shared/types.js';
import { applyViaEmail } from './emailApplier.js';
import { applyWithPlaywright } from './playwrightApplier.js';

const queue: string[] = [];
let processing = false;

function emitAppUpdate(jobId: string): void {
  const job = getJobById(jobId);
  if (job) {
    sseBus.emit('application_update', { job });
  }
}

export async function preparePackForJob(jobId: string): Promise<ApplicationPack> {
  const job = getJobById(jobId);
  const profile = getProfile();
  if (!job) throw new Error('המשרה לא נמצאה');
  if (!profile) throw new Error('לא הועלו קורות חיים לפרופיל');

  const pack = await generateTailoredApplicationPack(profile, job, [], 'prepared');
  const saved = saveApplicationPack(pack);
  emitAppUpdate(jobId);
  return saved;
}

async function processSingleApplication(jobId: string): Promise<void> {
  const job = getJobById(jobId);
  const profile = getProfile();
  if (!job || !profile) return;

  const settings = getSettings();

  try {
    updateJobApplicationState(jobId, 'tailoring', 'מייצר קורות חיים מותאמים, PDF, מכתב מקדים ותשובות לסינון...');
    emitAppUpdate(jobId);

    let pack = getApplicationPackByJobId(jobId);
    if (!pack) {
      pack = await generateTailoredApplicationPack(profile, job, [], job.atsType);
      saveApplicationPack(pack);
    }

    updateJobApplicationState(jobId, 'applying', 'מריץ הגשה היברידית...');
    emitAppUpdate(jobId);

    // LinkedIn / Israeli boards that require personal account session -> never bypass auth, provide full ready pack
    if (job.atsType === 'linkedin' || job.atsType === 'drushim' || job.atsType === 'secret_tel_aviv') {
      updateJobApplicationState(
        jobId,
        'ready_for_manual_submit',
        'הפלטפורמה דורשת חיבור לחשבון אישי. חבילת ההגשה (קו"ח מותאמים PDF + מכתב מקדים + תשובות) מוכנה עבורך לשליחה בלחיצה.',
      );
      emitAppUpdate(jobId);
      return;
    }

    if (job.applyEmail && !job.applyUrl.includes('boards.greenhouse') && !job.applyUrl.includes('lever.co')) {
      const emailRes = await applyViaEmail(job, profile, pack);
      updateJobApplicationState(jobId, emailRes.status, emailRes.log);
      emitAppUpdate(jobId);
      return;
    }

    const pwRes = await applyWithPlaywright(job, profile, pack, settings.applyMode);
    if (pwRes.screenshotPath) {
      updatePackScreenshot(jobId, pwRes.screenshotPath);
    }
    updateJobApplicationState(jobId, pwRes.status, pwRes.log);
    emitAppUpdate(jobId);
  } catch (err) {
    updateJobApplicationState(
      jobId,
      'failed',
      `שגיאה בתהליך ההגשה: ${err instanceof Error ? err.message : 'unknown'}`,
    );
    emitAppUpdate(jobId);
  }
}

async function drainQueue(): Promise<void> {
  if (processing) return;
  processing = true;
  try {
    while (queue.length > 0) {
      const nextId = queue.shift()!;
      await processSingleApplication(nextId);
    }
  } finally {
    processing = false;
  }
}

export function enqueueApplications(jobIds: string[]): void {
  for (const id of jobIds) {
    updateJobDecision(id, 'approved');
    updateJobApplicationState(id, 'queued', 'ממתין בתור להגשה אוטומטית...');
    emitAppUpdate(id);
    if (!queue.includes(id)) {
      queue.push(id);
    }
  }
  drainQueue().catch((err) => console.error('[ApplyQueue] Drain error:', err));
}
