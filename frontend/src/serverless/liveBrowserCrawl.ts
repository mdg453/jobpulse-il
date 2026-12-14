import type { CompanySource, JobPosting, WorkModel } from '../../../shared/types';

export interface LiveCrawledJob {
  id: string;
  dedupKey: string;
  externalId: string;
  source: string;
  atsType: JobPosting['atsType'];
  company: string;
  title: string;
  location: string;
  workModel: WorkModel;
  publishedAt: string;
  firstSeenAt: string;
  isExactTimestamp: boolean;
  url: string;
  applyUrl: string;
  applyEmail?: string;
  description: string;
}

const CORS_ATS_TYPES = new Set<CompanySource['atsType']>([
  'greenhouse',
  'lever',
  'ashby',
  'smartrecruiters',
  'remotive',
]);

const ISRAEL_KEYWORDS = [
  'israel',
  'tel aviv',
  'tel-aviv',
  'tlv',
  'herzliya',
  'herzlya',
  'raanana',
  "ra'anana",
  'haifa',
  'jerusalem',
  'petah tikva',
  'petach tikva',
  'ramat gan',
  'netanya',
  'rehovot',
  'beer sheva',
  'yokneam',
  'kfar saba',
  'hod hasharon',
  'modiin',
  'rishon lezion',
  'holon',
  'bnei brak',
  'ישראל',
  'תל אביב',
  'הרצליה',
  'רעננה',
  'חיפה',
  'ירושלים',
  'פתח תקווה',
  'רמת גן',
  'רחובות',
  'באר שבע',
];

function stripHtmlBasic(html: string): string {
  if (!html) return '';
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function inferWorkModel(location: string, description: string): WorkModel {
  const txt = `${location} ${description}`.toLowerCase();
  if (txt.includes('hybrid') || txt.includes('היבריד')) return 'hybrid';
  if (txt.includes('remote') || txt.includes('מרחוק') || txt.includes('מהבית')) return 'remote';
  if (txt.includes('on-site') || txt.includes('onsite') || txt.includes('משרד')) return 'onsite';
  return 'unknown';
}

function isWithinFreshnessWindow(publishedAtIso: string, hours: number, nowMs = Date.now()): boolean {
  const ts = Date.parse(publishedAtIso);
  if (Number.isNaN(ts)) return false;
  const diffMs = nowMs - ts;
  return diffMs >= -10 * 60 * 1000 && diffMs <= hours * 3600 * 1000;
}

function matchesIsraelOrRemote(location: string, description: string, includeRemoteGlobal: boolean): boolean {
  const loc = (location || '').toLowerCase();
  const combined = `${loc} ${(description || '').slice(0, 600).toLowerCase()}`;
  if (ISRAEL_KEYWORDS.some((kw) => loc.includes(kw))) return true;
  if (ISRAEL_KEYWORDS.some((kw) => combined.includes(kw))) return true;
  if (includeRemoteGlobal) {
    const isRemote =
      loc.includes('remote') || loc.includes('worldwide') || loc.includes('anywhere') || loc.includes('emea');
    if (isRemote && !loc.includes('us only') && !loc.includes('united states only') && !loc.includes('canada only')) {
      return true;
    }
  }
  return false;
}

function normalizeDedupKey(company: string, title: string, url: string): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u0590-\u05FF]+/g, ' ').trim();
  const urlBase = url.split('?')[0].replace(/\/+$/, '').toLowerCase();
  return `${clean(company)}|${clean(title)}|${urlBase}`;
}

function makeJobId(prefix: string, externalId: string): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${prefix}-${externalId}-${Math.random().toString(36).slice(2, 8)}`;
}

async function fetchJsonTimeout<T>(url: string, timeoutMs = 9000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function crawlSingleBrowserSource(
  source: CompanySource,
  freshnessHours: number,
  includeRemoteGlobal: boolean,
): Promise<LiveCrawledJob[]> {
  const nowIso = new Date().toISOString();
  const jobs: LiveCrawledJob[] = [];

  if (source.atsType === 'greenhouse') {
    const data = await fetchJsonTimeout<{
      jobs?: Array<{
        id: number | string;
        title?: string;
        updated_at?: string;
        first_published?: string;
        absolute_url?: string;
        location?: { name?: string };
        content?: string;
      }>;
    }>(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(source.identifier)}/jobs?content=true`);
    for (const j of data.jobs || []) {
      const pub = j.updated_at || j.first_published || '';
      if (!pub || !isWithinFreshnessWindow(pub, freshnessHours)) continue;
      const loc = j.location?.name || '';
      const desc = stripHtmlBasic(j.content || '').slice(0, 2600);
      if (!matchesIsraelOrRemote(loc, desc, includeRemoteGlobal)) continue;
      const url = j.absolute_url || `https://boards.greenhouse.io/${source.identifier}/jobs/${j.id}`;
      const title = (j.title || '').trim();
      if (!title) continue;
      jobs.push({
        id: makeJobId('gh', String(j.id)),
        dedupKey: normalizeDedupKey(source.name, title, url),
        externalId: String(j.id),
        source: source.name,
        atsType: 'greenhouse',
        company: source.name,
        title,
        location: loc || 'Israel',
        workModel: inferWorkModel(loc, desc),
        publishedAt: new Date(pub).toISOString(),
        firstSeenAt: nowIso,
        isExactTimestamp: true,
        url,
        applyUrl: url,
        description: desc || title,
      });
    }
    return jobs;
  }

  if (source.atsType === 'lever') {
    const data = await fetchJsonTimeout<
      Array<{
        id: string;
        text?: string;
        createdAt?: number;
        hostedUrl?: string;
        applyUrl?: string;
        categories?: { location?: string };
        descriptionPlain?: string;
        description?: string;
      }>
    >(`https://api.lever.co/v0/postings/${encodeURIComponent(source.identifier)}?mode=json`);
    for (const j of Array.isArray(data) ? data : []) {
      if (!j.createdAt) continue;
      const pub = new Date(j.createdAt).toISOString();
      if (!isWithinFreshnessWindow(pub, freshnessHours)) continue;
      const loc = j.categories?.location || '';
      const desc = (j.descriptionPlain || stripHtmlBasic(j.description || '')).slice(0, 2600);
      if (!matchesIsraelOrRemote(loc, desc, includeRemoteGlobal)) continue;
      const url = j.hostedUrl || `https://jobs.lever.co/${source.identifier}/${j.id}`;
      const title = (j.text || '').trim();
      if (!title) continue;
      jobs.push({
        id: makeJobId('lv', j.id),
        dedupKey: normalizeDedupKey(source.name, title, url),
        externalId: j.id,
        source: source.name,
        atsType: 'lever',
        company: source.name,
        title,
        location: loc || 'Israel',
        workModel: inferWorkModel(loc, desc),
        publishedAt: pub,
        firstSeenAt: nowIso,
        isExactTimestamp: true,
        url,
        applyUrl: j.applyUrl || url,
        description: desc || title,
      });
    }
    return jobs;
  }

  if (source.atsType === 'ashby') {
    const data = await fetchJsonTimeout<{
      jobs?: Array<{
        id: string;
        title?: string;
        publishedAt?: string;
        jobUrl?: string;
        applyUrl?: string;
        location?: string | { name?: string };
        workplaceType?: string;
        isRemote?: boolean;
        descriptionPlain?: string;
        descriptionHtml?: string;
      }>;
    }>(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(source.identifier)}?includeCompensation=true`);
    for (const j of data.jobs || []) {
      if (!j.publishedAt || !isWithinFreshnessWindow(j.publishedAt, freshnessHours)) continue;
      const loc = typeof j.location === 'string' ? j.location : j.location?.name || '';
      const desc = (j.descriptionPlain || stripHtmlBasic(j.descriptionHtml || '')).slice(0, 2600);
      const locWithRemote = j.isRemote && !loc.toLowerCase().includes('remote') ? `${loc} Remote`.trim() : loc;
      if (!matchesIsraelOrRemote(locWithRemote, desc, includeRemoteGlobal)) continue;
      const url = j.jobUrl || `https://jobs.ashbyhq.com/${source.identifier}/${j.id}`;
      const title = (j.title || '').trim();
      if (!title) continue;
      const wp = (j.workplaceType || '').toLowerCase();
      const wm: WorkModel = wp.includes('hybrid')
        ? 'hybrid'
        : j.isRemote || wp.includes('remote')
          ? 'remote'
          : inferWorkModel(locWithRemote, desc);
      jobs.push({
        id: makeJobId('ash', j.id),
        dedupKey: normalizeDedupKey(source.name, title, url),
        externalId: j.id,
        source: source.name,
        atsType: 'ashby',
        company: source.name,
        title,
        location: loc || (j.isRemote ? 'Remote' : 'Israel'),
        workModel: wm,
        publishedAt: new Date(j.publishedAt).toISOString(),
        firstSeenAt: nowIso,
        isExactTimestamp: true,
        url,
        applyUrl: j.applyUrl || url,
        description: desc || title,
      });
    }
    return jobs;
  }

  if (source.atsType === 'smartrecruiters') {
    const data = await fetchJsonTimeout<{
      content?: Array<{
        id: string;
        name?: string;
        releasedDate?: string;
        location?: { city?: string; country?: string; remote?: boolean };
        department?: { label?: string };
      }>;
    }>(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(source.identifier)}/postings?limit=100`);
    for (const p of data.content || []) {
      if (!p.releasedDate || !isWithinFreshnessWindow(p.releasedDate, freshnessHours)) continue;
      const locParts = [p.location?.city, p.location?.country, p.location?.remote ? 'Remote' : ''].filter(Boolean);
      const loc = locParts.join(', ');
      if (!matchesIsraelOrRemote(loc, p.name || '', includeRemoteGlobal)) continue;
      const url = `https://jobs.smartrecruiters.com/${encodeURIComponent(source.identifier)}/${p.id}`;
      const title = (p.name || '').trim();
      if (!title) continue;
      const desc = [title, p.department?.label, loc].filter(Boolean).join(' • ');
      jobs.push({
        id: makeJobId('sr', p.id),
        dedupKey: normalizeDedupKey(source.name, title, url),
        externalId: p.id,
        source: source.name,
        atsType: 'smartrecruiters',
        company: source.name,
        title,
        location: loc || 'Israel',
        workModel: p.location?.remote ? 'remote' : inferWorkModel(loc, desc),
        publishedAt: new Date(p.releasedDate).toISOString(),
        firstSeenAt: nowIso,
        isExactTimestamp: true,
        url,
        applyUrl: url,
        description: desc,
      });
    }
    return jobs;
  }

  if (source.atsType === 'remotive') {
    const data = await fetchJsonTimeout<{
      jobs?: Array<{
        id: number | string;
        title?: string;
        company_name?: string;
        publication_date?: string;
        url?: string;
        candidate_required_location?: string;
        description?: string;
      }>;
    }>('https://remotive.com/api/remote-jobs?limit=100');
    for (const j of data.jobs || []) {
      if (!j.publication_date || !isWithinFreshnessWindow(j.publication_date, freshnessHours)) continue;
      const loc = j.candidate_required_location || 'Worldwide';
      const desc = stripHtmlBasic(j.description || '').slice(0, 2600);
      if (!matchesIsraelOrRemote(loc, desc, includeRemoteGlobal)) continue;
      const company = (j.company_name || source.name).trim();
      const title = (j.title || '').trim();
      const url = j.url || 'https://remotive.com/';
      if (!title) continue;
      jobs.push({
        id: makeJobId('rem', String(j.id)),
        dedupKey: normalizeDedupKey(company, title, url),
        externalId: String(j.id),
        source: 'Remotive',
        atsType: 'remotive',
        company,
        title,
        location: loc,
        workModel: 'remote',
        publishedAt: new Date(j.publication_date).toISOString(),
        firstSeenAt: nowIso,
        isExactTimestamp: true,
        url,
        applyUrl: url,
        description: desc || title,
      });
    }
    return jobs;
  }

  return [];
}

function formatWindowLabel(hours: number): string {
  if (hours <= 24) return '24 שעות';
  if (hours <= 48) return '48 שעות';
  return 'שבוע אחרון';
}

export async function runLiveBrowserCrawl(
  sources: CompanySource[],
  freshnessHours: number,
  includeRemoteGlobal: boolean,
  onProgress?: (msg: string) => void,
): Promise<{ jobs: LiveCrawledJob[]; crawledSources: number; failedSources: number }> {
  const eligible = sources.filter((s) => s.enabled && CORS_ATS_TYPES.has(s.atsType));
  if (eligible.length === 0) {
    return { jobs: [], crawledSources: 0, failedSources: 0 };
  }

  const windowLabel = formatWindowLabel(freshnessHours);
  let idx = 0;
  let done = 0;
  let crawledSources = 0;
  let failedSources = 0;
  const collected: LiveCrawledJob[] = [];

  const workers = Array.from({ length: Math.min(8, eligible.length) }, async () => {
    while (idx < eligible.length) {
      const current = eligible[idx++];
      try {
        const res = await crawlSingleBrowserSource(current, freshnessHours, includeRemoteGlobal);
        collected.push(...res);
        crawledSources++;
      } catch {
        failedSources++;
      } finally {
        done++;
        onProgress?.(
          `סורק בלייב בדפדפן (${windowLabel}): ${done}/${eligible.length} לוחות פתוחים (${current.name}) + מאגר 120 המקורות...`,
        );
      }
    }
  });

  await Promise.all(workers);
  return { jobs: collected, crawledSources, failedSources };
}
