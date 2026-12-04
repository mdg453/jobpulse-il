import type { AtsType } from '../../../shared/types.js';
import { crawlCareerPageWithPlaywright } from './careerSitePlaywright.js';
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
 * Probes Greenhouse, Lever, Ashby, Workable and SmartRecruiters with slug variants of the company name,
 * then falls back to reading the company's own careers page to detect embedded boards
 * (Comeet — the most common ATS in Israel — Workday, Greenhouse/Lever/Ashby embeds, etc.).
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
  if (best && best.jobCount > 0) return best;

  const fromSite = await discoverFromCareersSite(name, identifier);
  return fromSite || best;
}

// ---------------------------------------------------------------------------
// Careers-site sniffing
// ---------------------------------------------------------------------------

/** Known company domains where the name alone is ambiguous. */
const DOMAIN_HINTS: Record<string, string[]> = {
  checkpoint: ['checkpoint.com', 'careers.checkpoint.com'],
  cyberark: ['cyberark.com', 'careers.cyberark.com'],
  nice: ['nice.com'],
  elbitsystems: ['elbitsystems.com'],
  mobileye: ['mobileye.com', 'careers.mobileye.com'],
  teva: ['tevapharm.com', 'careers.tevapharm.com'],
  imperva: ['imperva.com'],
  globale: ['global-e.com'],
  hippo: ['hippo.com'],
  kornit: ['kornit.com'],
  hailo: ['hailo.ai'],
  innoviz: ['innoviz.tech'],
  hunters: ['hunters.security'],
  firebolt: ['firebolt.io'],
  coralogix: ['coralogix.com'],
  claroty: ['claroty.com'],
  granulate: ['granulate.io'],
  lusha: ['lusha.com'],
  papayaglobal: ['papayaglobal.com'],
  starkware: ['starkware.co'],
  verbit: ['verbit.ai'],
  env0: ['env0.com'],
  wix: ['careers.wix.com', 'wix.com'],
  monday: ['monday.com'],
  mondaydotcom: ['monday.com'],
  mondaycom: ['monday.com'],
  sentinelone: ['sentinelone.com'],
  solaredge: ['solaredge.com'],
  playtika: ['playtika.com'],
  moonactive: ['moonactive.com'],
  lightricks: ['lightricks.com'],
  via: ['ridewithvia.com'],
  nextinsurance: ['nextinsurance.com'],
  sapiens: ['sapiens.com'],
  kaltura: ['corp.kaltura.com', 'kaltura.com'],
  cellebrite: ['cellebrite.com'],
  nayax: ['nayax.com'],
  tabnine: ['tabnine.com'],
  ai21labs: ['ai21.com'],
  arbe: ['arberobotics.com'],
  etoro: ['etoro.com'],
  plus500: ['plus500.com'],
  towersemiconductor: ['towersemi.com'],
  nova: ['novami.com'],
  vizai: ['viz.ai'],
  navan: ['navan.com'],
  upwind: ['upwind.io'],
  aquasecurity: ['aquasec.com'],
  silverfort: ['silverfort.com'],
  pentera: ['pentera.io'],
  spotio: ['spot.io'],
  zesty: ['zesty.co'],
  unit: ['unit.co'],
  obligo: ['myobligo.com'],
  nuvei: ['nuvei.com'],
  forter: ['forter.com'],
  personetics: ['personetics.com'],
  sygnia: ['sygnia.co'],
  armis: ['armis.com'],
  varonis: ['varonis.com'],
  transmitsecurity: ['transmitsecurity.com'],
  pecan: ['pecan.ai'],
  yotpo: ['yotpo.com'],
  bringg: ['bringg.com'],
};

/** Direct career portal URLs for major Israeli employers so we never ask the user to add them manually. */
export const KNOWN_CAREER_PAGES: Record<string, string> = {
  checkpoint: 'https://careers.checkpoint.com/index.php?m=cpcareers&a=search&country=Israel',
  mobileye: 'https://careers.mobileye.com/jobs',
  cyberark: 'https://www.cyberark.com/careers/open-positions/',
  elbitsystems: 'https://elbitsystems.com/careers/',
  wix: 'https://careers.wix.com/positions',
  monday: 'https://monday.com/careers',
  mondaydotcom: 'https://monday.com/careers',
  mondaycom: 'https://monday.com/careers',
  teva: 'https://careers.tevapharm.com/search/?locationsearch=Israel',
  solaredge: 'https://www.solaredge.com/en/careers/open-positions',
  playtika: 'https://www.playtika.com/careers/',
  sentinelone: 'https://www.sentinelone.com/jobs/',
  claroty: 'https://claroty.com/company/careers',
  imperva: 'https://www.imperva.com/company/careers/',
  varonis: 'https://www.varonis.com/careers',
  rapyd: 'https://www.rapyd.net/careers/',
  tipalti: 'https://tipalti.com/careers/',
  etoro: 'https://www.etoro.com/about/careers/',
  tabnine: 'https://www.tabnine.com/careers/',
  silverfort: 'https://www.silverfort.com/careers/',
  upwind: 'https://www.upwind.io/careers',
  zesty: 'https://zesty.co/careers/',
  aquasecurity: 'https://www.aquasec.com/about-us/careers/',
  cellebrite: 'https://cellebrite.com/en/careers/',
  hailo: 'https://hailo.ai/careers/',
  innoviz: 'https://innoviz.tech/careers',
  kornit: 'https://kornit.com/careers/',
  navan: 'https://navan.com/careers',
  nayax: 'https://www.nayax.com/careers/',
  nextinsurance: 'https://www.nextinsurance.com/careers/',
  nova: 'https://www.novami.com/careers/',
  nuvei: 'https://nuvei.com/company/careers/',
  pecan: 'https://www.pecan.ai/careers/',
  pentera: 'https://pentera.io/careers/',
  personetics: 'https://personetics.com/careers/',
  plus500: 'https://www.plus500.com/en/aboutus/careers',
  sapiens: 'https://www.sapiens.com/careers/',
  sygnia: 'https://www.sygnia.co/careers/',
  towersemiconductor: 'https://towersemi.com/careers/',
  lusha: 'https://www.lusha.com/careers/',
  papayaglobal: 'https://www.papayaglobal.com/careers/',
  starkware: 'https://starkware.co/careers/',
  verbit: 'https://verbit.ai/careers/',
  env0: 'https://www.env0.com/careers',
  cyera: 'https://www.cyera.io/careers',
  aidoc: 'https://www.aidoc.com/about/careers/',
  cynet: 'https://www.cynet.com/careers/',
  granulate: 'https://granulate.io/careers/',
  arbe: 'https://arberobotics.com/careers/',
};

export function getKnownCareerPageUrl(name: string, identifier = ''): string | null {
  for (const raw of [identifier, name]) {
    const key = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (key && KNOWN_CAREER_PAGES[key]) return KNOWN_CAREER_PAGES[key];
  }
  return null;
}

function candidateDomains(name: string, identifier: string): string[] {
  const keys = [identifier, name].map((s) => s.toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean);
  const out: string[] = [];
  for (const k of keys) {
    for (const d of DOMAIN_HINTS[k] || []) if (!out.includes(d)) out.push(d);
  }
  const base = keys[keys.length - 1] || keys[0];
  if (base) {
    for (const tld of ['com', 'io', 'ai', 'co.il']) {
      const d = `${base}.${tld}`;
      if (!out.includes(d)) out.push(d);
    }
  }
  return out.slice(0, 6);
}

export interface AtsHint {
  atsType: AtsType;
  identifier: string;
  url: string;
}

/** Extracts ATS boards referenced from a careers page HTML (links, iframes, embed scripts). */
export function extractAtsFromHtml(html: string): AtsHint[] {
  const hints: AtsHint[] = [];
  const push = (h: AtsHint) => {
    if (!hints.some((x) => x.atsType === h.atsType && x.identifier === h.identifier)) hints.push(h);
  };

  // Comeet hosted page: comeet.com/jobs/{slug}/{UID}
  for (const m of html.matchAll(/comeet\.com\/jobs\/([a-z0-9-]+)\/([0-9A-Z]{2}\.[0-9A-Z]{3})/gi)) {
    const url = `https://www.comeet.com/jobs/${m[1]}/${m[2]}`;
    push({ atsType: 'comeet', identifier: url, url });
  }
  // Comeet careers API with token
  for (const m of html.matchAll(/careers-api\/2\.0\/company\/([0-9A-Z.]+)\/positions\?token=([0-9A-Z]+)/gi)) {
    push({ atsType: 'comeet', identifier: `${m[1]}:${m[2]}`, url: 'https://www.comeet.com' });
  }
  // Comeet embed widget config
  const uid = html.match(/["']?company[-_]uid["']?\s*[:=]\s*["']([0-9A-Z]{2}\.[0-9A-Z]{3})["']/i)?.[1];
  const token = html.match(/["']?token["']?\s*[:=]\s*["']([0-9A-F]{16,})["']/i)?.[1];
  if (uid && token) push({ atsType: 'comeet', identifier: `${uid}:${token}`, url: 'https://www.comeet.com' });

  for (const m of html.matchAll(
    /(?:boards|job-boards)\.greenhouse\.io\/(?:embed\/job_board(?:\/js)?\?for=)?([a-z0-9_-]+)/gi,
  )) {
    if (!['embed', 'v1'].includes(m[1].toLowerCase())) {
      push({ atsType: 'greenhouse', identifier: m[1].toLowerCase(), url: `https://boards.greenhouse.io/${m[1].toLowerCase()}` });
    }
  }
  for (const m of html.matchAll(/jobs\.lever\.co\/([a-z0-9_-]+)/gi)) {
    push({ atsType: 'lever', identifier: m[1].toLowerCase(), url: `https://jobs.lever.co/${m[1].toLowerCase()}` });
  }
  for (const m of html.matchAll(/jobs\.ashbyhq\.com\/([A-Za-z0-9_.-]+)/g)) {
    if (m[1] !== 'api') push({ atsType: 'ashby', identifier: m[1], url: `https://jobs.ashbyhq.com/${m[1]}` });
  }
  for (const m of html.matchAll(/apply\.workable\.com\/([a-z0-9_-]+)/gi)) {
    if (m[1].toLowerCase() !== 'api') {
      push({ atsType: 'workable', identifier: m[1].toLowerCase(), url: `https://apply.workable.com/${m[1].toLowerCase()}/` });
    }
  }
  for (const m of html.matchAll(/(?:jobs|careers)\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/g)) {
    push({ atsType: 'smartrecruiters', identifier: m[1], url: `https://jobs.smartrecruiters.com/${m[1]}` });
  }
  for (const m of html.matchAll(
    /https?:\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([A-Za-z0-9_-]+)/g,
  )) {
    const host = `${m[1]}.${m[2]}.myworkdayjobs.com`;
    push({ atsType: 'workday', identifier: `${host}|${m[1]}|${m[3]}`, url: `https://${host}/${m[3]}` });
  }
  return hints;
}

async function fetchHtml(url: string): Promise<string | null> {
  try {
    const res = await fetchWithTimeout(url, { headers: { Accept: 'text/html,*/*' } }, 8000);
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('html')) return null;
    return (await res.text()).slice(0, 600_000);
  } catch {
    return null;
  }
}

async function validateHint(h: AtsHint): Promise<ResolvedAts | null> {
  if (h.atsType === 'comeet') {
    if (h.identifier.startsWith('http')) {
      const html = await fetchHtml(h.identifier);
      if (html && (html.includes('COMPANY_POSITIONS_DATA') || html.includes('/jobs/'))) {
        return { ...h, jobCount: (html.match(/"uid"\s*:/g) || []).length };
      }
      return null;
    }
    const [uidPart, tokenPart] = h.identifier.split(':');
    const data = await probeJson(
      `https://www.comeet.co/careers-api/2.0/company/${encodeURIComponent(uidPart)}/positions?token=${encodeURIComponent(tokenPart)}`,
    );
    return Array.isArray(data) ? { ...h, jobCount: data.length } : null;
  }
  if (h.atsType === 'workday') {
    const [host, tenant, site] = h.identifier.split('|');
    try {
      const res = await fetchWithTimeout(
        `https://${host}/wday/cxs/${tenant}/${site}/jobs`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ appliedFacets: {}, limit: 1, offset: 0, searchText: '' }),
        },
        8000,
      );
      if (!res.ok) return null;
      const json = (await res.json()) as { total?: number };
      return { ...h, jobCount: json.total ?? 0 };
    } catch {
      return null;
    }
  }
  const found = await probeSlug(h.identifier);
  return found.find((f) => f.atsType === h.atsType) || null;
}

const CAREER_PATHS = ['/careers', '/careers/', '/company/careers', '/about/careers', '/jobs', '/join-us'];

/** Reads the company's homepage / careers pages and detects which ATS powers them. */
export async function discoverFromCareersSite(name: string, identifier = ''): Promise<ResolvedAts | null> {
  for (const domain of candidateDomains(name, identifier)) {
    const base = domain.startsWith('careers.') ? `https://${domain}` : `https://www.${domain}`;
    const home = await fetchHtml(base);
    if (!home && !domain.startsWith('careers.')) continue;

    const pages: string[] = [];
    if (home) {
      pages.push(home);
      // follow up to 2 careers/jobs links found on the homepage
      const links = Array.from(home.matchAll(/href=["']([^"'#]*(?:career|jobs|join)[^"'#]*)["']/gi))
        .map((m) => m[1])
        .filter((l) => !l.startsWith('mailto:'))
        .slice(0, 2);
      for (const l of links) {
        try {
          const html = await fetchHtml(new URL(l, base).toString());
          if (html) pages.push(html);
        } catch {
          // ignore bad urls
        }
      }
    }

    let hints = pages.flatMap((p) => extractAtsFromHtml(p));
    if (hints.length === 0) {
      for (const p of CAREER_PATHS) {
        const html = await fetchHtml(`${base}${p}`);
        if (html) {
          hints = extractAtsFromHtml(html);
          if (hints.length > 0) break;
        }
      }
    }

    for (const h of hints.slice(0, 4)) {
      const v = await validateHint(h);
      if (v) return v;
    }
  }

  // Fallback for JS-rendered company career portals (Mobileye, Check Point, Wix, monday.com, etc.):
  // Render with Playwright to detect dynamically injected ATS widgets or use the career page directly as custom_url
  const knownUrl = getKnownCareerPageUrl(name, identifier);
  if (knownUrl) {
    try {
      const pw = await crawlCareerPageWithPlaywright(knownUrl, name);
      const jsHints = extractAtsFromHtml(pw.html);
      for (const h of jsHints.slice(0, 3)) {
        const v = await validateHint(h);
        if (v) return v;
      }
      if (pw.jobs.length > 0) {
        return { atsType: 'custom_url', identifier: knownUrl, url: knownUrl, jobCount: pw.jobs.length };
      }
    } catch {
      // still register known career page as custom_url so it's tracked automatically
    }
    return { atsType: 'custom_url', identifier: knownUrl, url: knownUrl, jobCount: 0 };
  }

  return null;
}
