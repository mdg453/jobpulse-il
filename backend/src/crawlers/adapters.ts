import type { CompanySource } from '../../../shared/types.js';
import { crawlAshby } from './ashby.js';
import { resolveAtsForCompany, type ResolvedAts } from './atsResolver.js';
import { crawlAmazonJobs, crawlMicrosoftCareers } from './bigTech.js';
import { crawlComeet } from './comeet.js';
import { crawlGreenhouse } from './greenhouse.js';
import { crawlCustomCareerUrl, crawlDrushim, crawlRemotive, crawlSecretTelAviv } from './israeliBoards.js';
import { crawlAllJobs, crawlGovIl, crawlJobMaster, crawlJobNet, crawlShatil } from './israeliPublicBoards.js';
import { crawlLever } from './lever.js';
import { crawlLinkedInPublic } from './linkedinPublic.js';
import { crawlSmartRecruiters } from './smartrecruiters.js';
import type { AdapterContext, RawJob } from './types.js';
import { crawlWorkable } from './workable.js';
import { crawlWorkday } from './workday.js';

export type AdapterResult = { total: number; jobs: RawJob[] };

/** ATS types whose 404 means "wrong slug" and can be repaired by auto-discovery. */
export const RESOLVABLE_ATS = new Set(['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters', 'comeet', 'auto']);

export async function runAdapter(ctx: AdapterContext): Promise<AdapterResult> {
  switch (ctx.source.atsType) {
    case 'greenhouse':
      return crawlGreenhouse(ctx);
    case 'lever':
      return crawlLever(ctx);
    case 'ashby':
      return crawlAshby(ctx);
    case 'workable':
      return crawlWorkable(ctx);
    case 'comeet':
      return crawlComeet(ctx);
    case 'workday':
      return crawlWorkday(ctx);
    case 'smartrecruiters':
      return crawlSmartRecruiters(ctx);
    case 'amazon_jobs':
      return crawlAmazonJobs(ctx);
    case 'microsoft_careers':
      return crawlMicrosoftCareers(ctx);
    case 'linkedin':
      return crawlLinkedInPublic(ctx);
    case 'drushim':
      return crawlDrushim(ctx);
    case 'alljobs':
      return crawlAllJobs(ctx);
    case 'jobmaster':
      return crawlJobMaster(ctx);
    case 'shatil':
      return crawlShatil(ctx);
    case 'jobnet':
      return crawlJobNet(ctx);
    case 'gov_il':
      return crawlGovIl(ctx);
    case 'secret_tel_aviv':
      return crawlSecretTelAviv(ctx);
    case 'remotive':
      return crawlRemotive(ctx);
    case 'custom_url':
      return crawlCustomCareerUrl(ctx);
    case 'auto':
      throw new Error('HTTP 404 (טרם זוהתה מערכת הגיוס)');
    default:
      return { total: 0, jobs: [] };
  }
}

export interface CrawlWithRepairOutcome {
  result: AdapterResult;
  repaired?: ResolvedAts;
  source: CompanySource;
}

/**
 * Runs the adapter; if it fails with a 404 (stale slug / company moved ATS) or the source is 'auto',
 * tries to auto-discover the correct ATS board and re-crawls with it.
 */
export async function crawlWithAutoRepair(ctx: AdapterContext): Promise<CrawlWithRepairOutcome> {
  try {
    const result = await runAdapter(ctx);
    return { result, source: ctx.source };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const is404 = msg.includes('404');
    if (!is404 || !RESOLVABLE_ATS.has(ctx.source.atsType)) throw err;

    const resolved = await resolveAtsForCompany(ctx.source.name, ctx.source.identifier);
    if (!resolved) {
      throw new Error(`לא נמצא לוח משרות או אתר קריירה נגיש (${msg}).`);
    }

    const repairedSource: CompanySource = {
      ...ctx.source,
      atsType: resolved.atsType,
      identifier: resolved.identifier,
      url: resolved.url,
    };
    const result = await runAdapter({ ...ctx, source: repairedSource });
    return { result, repaired: resolved, source: repairedSource };
  }
}
