import type { AtsType } from '../../../shared/types.js';
import { fetchWithTimeout } from './types.js';

export interface ResolvedAts {
  atsType: AtsType;
  identifier: string;
  url: string;
  jobCount: number;
}

const SUFFIXES = ['', 'hq', 'inc', 'io', 'com', 'dotcom', 'israel'];

/** Builds likely ATS board slugs from a company name / old identifier. */
export function generateSlugVariants(name: string, identifier = ''): string[] {
  const bases = new Set<string>();
  for (const raw of [identifier, name]) {
    const clean = raw
      .toLowerCase()
      .replace(/\(.*?\)/g, '')
      .replace(/https?:\/\/[^/]+\//, '')
      .replace(/\.(com|io|co\.il|ai)$/g, '')
      .trim();
    if (!clean || clean.includes('/') || clean.includes('|')) continue;
    const compact = clean.replace(/[^a-z0-9]/g, '');
    const hyphen = clean.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (compact) bases.add(compact);
    if (hyphen && hyphen !== compact) bases.add(hyphen);
  }
  const out: string[] = [];
  for (const b of bases) {
    for (const s of SUFFIXES) {
      const v = s ? `${b}${s}` : b;
      if (!out.includes(v)) out.push(v);
    }
  }
  return out.slice(0, 12);
}

async function probeJson(url: string): Promise<unknown | null> {
  try {
    const res = await fetchWithTimeout(url, {}, 6000);
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('json')) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function probeSlug(slug: string): Promise<ResolvedAts[]> {
  const s = encodeURIComponent(slug);
  const [gh, lv, ab, wk, sr] = await Promise.all([
    probeJson(`https://boards-api.greenhouse.io/v1/boards/${s}/jobs`),
    probeJson(`https://api.lever.co/v0/postings/${s}?mode=json`),
    probeJson(`https://api.ashbyhq.com/posting-api/job-board/${s}`),
    probeJson(`https://apply.workable.com/api/v1/widget/accounts/${s}`),
    probeJson(`https://api.smartrecruiters.com/v1/companies/${s}/postings?limit=1`),
  ]);

  const found: ResolvedAts[] = [];
  const ghJobs = (gh as { jobs?: unknown[] } | null)?.jobs;
  if (Array.isArray(ghJobs)) {
    found.push({ atsType: 'greenhouse', identifier: slug, url: `https://boards.greenhouse.io/${slug}`, jobCount: ghJobs.length });
  }
  if (Array.isArray(lv)) {
    found.push({ atsType: 'lever', identifier: slug, url: `https://jobs.lever.co/${slug}`, jobCount: lv.length });
  }
  const abJobs = (ab as { jobs?: unknown[] } | null)?.jobs;
  if (Array.isArray(abJobs)) {
    found.push({ atsType: 'ashby', identifier: slug, url: `https://jobs.ashbyhq.com/${slug}`, jobCount: abJobs.length });
  }
  const wkJobs = (wk as { jobs?: unknown[] } | null)?.jobs;
  if (Array.isArray(wkJobs)) {
    found.push({ atsType: 'workable', identifier: slug, url: `https://apply.workable.com/${slug}/`, jobCount: wkJobs.length });
  }
  // SmartRecruiters returns 200 + empty list for unknown companies, so require real postings
  const srTotal = (sr as { totalFound?: number } | null)?.totalFound ?? 0;
  if (srTotal > 0) {
    found.push({ atsType: 'smartrecruiters', identifier: slug, url: `https://jobs.smartrecruiters.com/${slug}`, jobCount: srTotal });
  }
  return found;
}

/**
 * Probes Greenhouse, Lever, Ashby, Workable and SmartRecruiters with slug variants of the company name.
 * Returns the board with the most open jobs, or null if the company has no public ATS board.
 */
export async function resolveAtsForCompany(name: string, identifier = ''): Promise<ResolvedAts | null> {
  const variants = generateSlugVariants(name, identifier);
  let best: ResolvedAts | null = null;
  // Probe in small groups to stay polite to the ATS providers
  for (let i = 0; i < variants.length; i += 3) {
    const group = variants.slice(i, i + 3);
    const results = (await Promise.all(group.map((v) => probeSlug(v)))).flat();
    for (const r of results) {
      if (!best || r.jobCount > best.jobCount) best = r;
    }
    if (best && best.jobCount > 0) break;
  }
  return best;
}
