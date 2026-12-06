import { isCrawlRunning, runLiveCrawl } from '../crawlers/orchestrator.js';
import { getProfile, getSettings } from '../db/database.js';

let intervalHandle: NodeJS.Timeout | null = null;

export function restartScheduler(): void {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }

  const settings = getSettings();
  if (!settings.crawlerEnabled) {
    console.log('[Scheduler] Background crawler is disabled in settings.');
    return;
  }

  const intervalMs = Math.max(5, settings.crawlIntervalMinutes) * 60 * 1000;
  console.log(`[Scheduler] Continuous crawler armed every ${settings.crawlIntervalMinutes} minutes.`);

  intervalHandle = setInterval(() => {
    const profile = getProfile();
    if (!profile || isCrawlRunning()) return;
    runLiveCrawl().catch((err) => {
      console.error('[Scheduler] Scheduled crawl failed:', err);
    });
  }, intervalMs);

  intervalHandle.unref();
}

export async function triggerCrawlNow(overrideFreshnessHours?: number): Promise<ReturnType<typeof runLiveCrawl>> {
  return runLiveCrawl(overrideFreshnessHours);
}
