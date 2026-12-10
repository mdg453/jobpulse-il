import * as cheerio from 'cheerio';
import type { AtsType, CompanySource, WorkModel } from '../../../shared/types.js';

export interface RawJob {
  externalId: string;
  source: string;
  atsType: AtsType;
  company: string;
  title: string;
  location: string;
  workModel: WorkModel;
  publishedAt: string;
  isExactTimestamp: boolean;
  url: string;
  applyUrl: string;
  applyEmail?: string;
  description: string;
}

export const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export function stripHtml(html: string): string {
  if (!html) return '';
  const $ = cheerio.load(html);
  return $.text().replace(/\s+/g, ' ').trim();
}

export function extractEmailFromText(text: string): string | undefined {
  const m = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  return m?.[0];
}

export function inferWorkModel(location: string, description: string): WorkModel {
  const txt = `${location} ${description}`.toLowerCase();
  if (txt.includes('hybrid') || txt.includes('היבריד')) return 'hybrid';
  if (txt.includes('remote') || txt.includes('מרחוק') || txt.includes('מהבית')) return 'remote';
  if (txt.includes('on-site') || txt.includes('onsite') || txt.includes('משרד')) return 'onsite';
  return 'unknown';
}

export function isWithinFreshnessWindow(publishedAtIso: string, hours = 24, nowMs = Date.now()): boolean {
  const ts = Date.parse(publishedAtIso);
  if (Number.isNaN(ts)) return false;
  const diffMs = nowMs - ts;
  return diffMs >= -10 * 60 * 1000 && diffMs <= hours * 3600 * 1000;
}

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
  'be’er sheva',
  'yokneam',
  'kfar saba',
  'hod hasharon',
  'modiin',
  'caesarea',
  'rishon lezion',
  'holon',
  'bnei brak',
  'ישראל',
  'תל אביב',
  'תל-אביב',
  'הרצליה',
  'רעננה',
  'חיפה',
  'ירושלים',
  'פתח תקווה',
  'רמת גן',
  'נתניה',
  'רחובות',
  'באר שבע',
  'יקנעם',
  'כפר סבא',
  'הוד השרון',
  'ראשון לציון',
  'מרכז',
  'צפון',
  'דרום',
];

export function matchesIsraelOrRemote(location: string, description: string, includeRemoteGlobal = true): boolean {
  const loc = (location || '').toLowerCase();
  const combined = `${loc} ${(description || '').slice(0, 600).toLowerCase()}`;

  if (ISRAEL_KEYWORDS.some((kw) => loc.includes(kw))) return true;
  if (ISRAEL_KEYWORDS.some((kw) => combined.includes(kw))) return true;

  if (includeRemoteGlobal) {
    const isRemote = loc.includes('remote') || loc.includes('worldwide') || loc.includes('anywhere') || loc.includes('emea');
    if (isRemote && !loc.includes('us only') && !loc.includes('united states only') && !loc.includes('canada only')) {
      return true;
    }
  }
  return false;
}

const FOREIGN_LOCATIONS = [
  'india', 'hyderabad', 'bangalore', 'bengaluru', 'telangana', 'pune', 'chennai', 'noida', 'gurgaon',
  'united states', 'usa', 'california', 'seattle', 'redmond', 'new york', 'texas', 'austin', 'san francisco',
  'east coast', 'west coast', 'us remote',
  'united kingdom', 'uk remote', 'london', 'dublin', 'ireland', 'germany', 'berlin', 'munich', 'poland', 'warsaw',
  'canada', 'toronto', 'vancouver', 'singapore', 'china', 'beijing', 'shanghai', 'tokyo', 'japan', 'australia',
  'sydney', 'brazil', 'mexico', 'france', 'paris', 'spain', 'madrid', 'netherlands', 'amsterdam', 'romania', 'europe',
];

/** Returns true if text explicitly mentions a foreign country/city without mentioning Israel. */
export function isExplicitlyForeignJob(text: string): boolean {
  const lower = (text || '').toLowerCase();
  if (ISRAEL_KEYWORDS.some((kw) => lower.includes(kw))) return false;
  return FOREIGN_LOCATIONS.some((loc) => lower.includes(loc));
}

/** Returns true if a card snippet explicitly states it was posted > maxDays days ago. */
export function isExplicitlyStaleCardText(text: string, maxDays = 2): boolean {
  const lower = (text || '').toLowerCase();
  if (lower.includes('a month ago') || lower.includes('months ago') || lower.includes('weeks ago') || lower.includes('30+ days')) {
    return true;
  }
  const dayMatch = lower.match(/(\d+)\s+days?\s+ago/);
  if (dayMatch && Number(dayMatch[1]) > maxDays) return true;
  const weekMatch = lower.match(/(\d+)\s+weeks?\s+ago/);
  if (weekMatch && Number(weekMatch[1]) * 7 > maxDays) return true;
  return false;
}

export function normalizeDedupKey(company: string, title: string, url: string): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u0590-\u05FF]+/g, ' ').trim();
  const urlBase = url.split('?')[0].replace(/\/+$/, '').toLowerCase();
  return `${clean(company)}|${clean(title)}|${urlBase}`;
}

export async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 12000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json, text/html;q=0.9,*/*;q=0.8',
        ...(init.headers || {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

export interface AdapterContext {
  source: CompanySource;
  freshnessHours: number;
  includeRemoteGlobal: boolean;
  searchKeywords: string[];
}
