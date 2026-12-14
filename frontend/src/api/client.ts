import { useEffect, useState } from 'react';
import type {
  ApplicationPack,
  AppSettings,
  CandidateProfile,
  ChatMessage,
  ClarifyingQuestion,
  CompanySource,
  CrawlRun,
  GeminiModelOption,
  JobPosting,
  SsePayload,
  UpdateSettingsPayload,
  UserDecision,
} from '../../../shared/types';
import {
  applyBatchServerless,
  bulkAnswerServerless,
  getLastSnapshotGeneratedAt,
  getPackServerless,
  getServerlessGeminiKey,
  getServerlessProfileBundle,
  getServerlessSettings,
  getStoredServerlessRuns,
  getStoredServerlessSources,
  listJobsServerless,
  loadSnapshotAndScore,
  preparePackServerless,
  resetServerlessHistory,
  runServerlessLiveScan,
  sendChatServerless,
  setJobDecisionServerless,
  setJobStatusServerless,
  updateServerlessSettings,
  uploadCvServerless,
} from '../serverless/store';
import { listAvailableGeminiModelsBrowser, testGeminiConnectionBrowser } from '../serverless/geminiBrowser';

const LS_BACKEND_URL = 'jobpulse_backend_url';
const LS_ACCESS_TOKEN = 'jobpulse_access_token';

export type AppMode = 'backend' | 'serverless';

let resolvedMode: AppMode | null = null;
let unreachableBackendUrl: string | null = null;
let lastSyncedServerlessHours = 0;

export function getUnreachableBackendUrl(): string | null {
  return unreachableBackendUrl;
}

export function getBackendBaseUrl(): string {
  const saved = localStorage.getItem(LS_BACKEND_URL);
  if (saved !== null && saved.trim()) {
    return saved.trim().replace(/\/+$/, '');
  }
  const envUrl = import.meta.env.VITE_API_URL as string | undefined;
  return envUrl ? envUrl.trim().replace(/\/+$/, '') : '';
}

export function setBackendConnection(url: string, accessToken: string): void {
  const cleanUrl = url.trim().replace(/\/+$/, '');
  if (cleanUrl) localStorage.setItem(LS_BACKEND_URL, cleanUrl);
  else localStorage.removeItem(LS_BACKEND_URL);

  if (accessToken.trim()) localStorage.setItem(LS_ACCESS_TOKEN, accessToken.trim());
  else localStorage.removeItem(LS_ACCESS_TOKEN);

  resolvedMode = null;
  unreachableBackendUrl = null;
}

export function getAccessToken(): string {
  return localStorage.getItem(LS_ACCESS_TOKEN) || '';
}

export function buildApiUrl(path: string): string {
  const base = getBackendBaseUrl();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalizedPath}`;
}

export async function detectAppMode(): Promise<AppMode> {
  if (resolvedMode) return resolvedMode;

  const explicitUrl = getBackendBaseUrl();
  if (explicitUrl) {
    // Probe the configured private backend; if offline or blocked (e.g. mixed content on HTTPS GitHub Pages), fall back cleanly to serverless mode
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const token = getAccessToken();
      const headers = token ? { 'X-Access-Token': token } : undefined;
      const res = await fetch(`${explicitUrl}/api/health`, { signal: controller.signal, headers });
      clearTimeout(timer);
      if (res.ok) {
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          const data = (await res.json()) as { ok?: boolean };
          if (data.ok) {
            unreachableBackendUrl = null;
            resolvedMode = 'backend';
            return 'backend';
          }
        }
      }
    } catch {
      // unreachable or blocked -> fallback to serverless
    }
    unreachableBackendUrl = explicitUrl;
    resolvedMode = 'serverless';
    return 'serverless';
  }

  // On *.github.io there is never a same-origin /api/health server; switch to serverless instantaneously (0ms)
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io')) {
    unreachableBackendUrl = null;
    resolvedMode = 'serverless';
    return 'serverless';
  }

  // Probe local Vite proxy /api/health when running locally; on static hosting this returns 404 -> seamlessly switch to serverless mode
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    const res = await fetch('/api/health', { signal: controller.signal });
    clearTimeout(timer);
    if (res.ok) {
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const data = (await res.json()) as { ok?: boolean };
        if (data.ok) {
          unreachableBackendUrl = null;
          resolvedMode = 'backend';
          return 'backend';
        }
      }
    }
  } catch {
    // ignore and use serverless
  }

  unreachableBackendUrl = null;
  resolvedMode = 'serverless';
  return 'serverless';
}

export function getCurrentModeSync(): AppMode {
  return resolvedMode || 'serverless';
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getAccessToken();
  const headers = new Headers(init.headers);
  if (token) headers.set('X-Access-Token', token);
  if (!(init.body instanceof FormData) && !headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(buildApiUrl(path), { ...init, headers });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    throw new Error(errBody.error || `Request failed (${res.status})`);
  }
  return (await res.json()) as T;
}

export function openTailoredCvPreview(jobId: string): void {
  if (getCurrentModeSync() === 'backend') {
    const token = getAccessToken();
    const url = buildApiUrl(
      `/api/jobs/${encodeURIComponent(jobId)}/tailored-cv.pdf${token ? `?token=${encodeURIComponent(token)}` : ''}`,
    );
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }

  const pack = getPackServerless(jobId);
  if (!pack?.tailoredCvHtml) return;
  const blob = new Blob([pack.tailoredCvHtml], { type: 'text/html;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);
  window.open(blobUrl, '_blank', 'noopener,noreferrer');
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
}

export const api = {
  health: async () => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{
        ok: boolean;
        hasProfile: boolean;
        hasGeminiKey: boolean;
        crawlerRunning: boolean;
        lastCrawlAt: string | null;
        authRequired: boolean;
      }>('/api/health');
    }

    const { profile } = getServerlessProfileBundle();
    const settings = getServerlessSettings();
    return {
      ok: true,
      hasProfile: Boolean(profile),
      hasGeminiKey: settings.hasGeminiKey,
      crawlerRunning: false,
      lastCrawlAt: getLastSnapshotGeneratedAt(),
      authRequired: false,
    };
  },

  getProfileBundle: async () => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{
        profile: CandidateProfile | null;
        questions: ClarifyingQuestion[];
        chat: ChatMessage[];
      }>('/api/profile');
    }
    return getServerlessProfileBundle();
  },

  uploadCv: async (file: File, onProgress?: (msg: string) => void) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      const fd = new FormData();
      fd.append('cv', file);
      return apiFetch<{
        profile: CandidateProfile;
        questions: ClarifyingQuestion[];
        chat: ChatMessage[];
        usedFallback: boolean;
        historyReset?: boolean;
        deletedJobs?: number;
        crawlStarted?: boolean;
      }>('/api/profile/upload-cv', { method: 'POST', body: fd });
    }
    const res = await uploadCvServerless(file, onProgress);
    lastSyncedServerlessHours = 0;
    return res;
  },

  syncServerlessAfterCvUpload: async (hours = 24, onProgress?: (msg: string) => void) => {
    const snap = await loadSnapshotAndScore(true, { hoursFilter: hours, onProgress });
    lastSyncedServerlessHours = Math.max(lastSyncedServerlessHours, hours || 24);
    return snap;
  },

  syncServerlessSnapshotIfUpdated: async (hours = 24, onProgress?: (msg: string) => void) => {
    const mode = await detectAppMode();
    if (mode !== 'serverless') return null;
    const targetHours = hours || 24;
    const skipIfSame = targetHours <= lastSyncedServerlessHours && listJobsServerless(0).length > 0;
    const snap = await loadSnapshotAndScore(false, {
      hoursFilter: targetHours,
      skipScoringIfSameSnapshot: skipIfSame,
      onProgress,
    });
    lastSyncedServerlessHours = Math.max(lastSyncedServerlessHours, hours === 0 ? 168 : targetHours);
    return snap;
  },

  resetHistoryAndRescan: async () => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{
        ok: boolean;
        deletedJobs: number;
        deletedPacks: number;
        deletedRuns: number;
        crawlStarted: boolean;
        profile: CandidateProfile | null;
      }>('/api/profile/reset-history', { method: 'POST' });
    }
    resetServerlessHistory();
    lastSyncedServerlessHours = 0;
    const scanRes = await runServerlessLiveScan(getServerlessSettings().freshnessHours || 24);
    lastSyncedServerlessHours = getServerlessSettings().freshnessHours || 24;
    return {
      ok: true,
      deletedJobs: 0,
      deletedPacks: 0,
      deletedRuns: 0,
      crawlStarted: true,
      profile: getServerlessProfileBundle().profile,
      snapCount: scanRes.totalMatching,
    };
  },

  bulkAnswerQuestions: async (answers: Record<string, string>) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ profile: CandidateProfile; questions: ClarifyingQuestion[] }>(
        '/api/profile/questions/bulk-answer',
        { method: 'POST', body: JSON.stringify({ answers }) },
      );
    }
    const res = bulkAnswerServerless(answers);
    void loadSnapshotAndScore(true).catch(() => undefined);
    return res;
  },

  sendChat: async (message: string) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ profile: CandidateProfile; chat: ChatMessage[] }>('/api/profile/chat', {
        method: 'POST',
        body: JSON.stringify({ message }),
      });
    }
    const res = await sendChatServerless(message);
    void loadSnapshotAndScore(true).catch(() => undefined);
    return res;
  },

  listJobs: async (params: {
    hours?: number;
    minScore?: number;
    decision?: UserDecision | 'all';
    atsType?: string;
    search?: string;
    onlyRelevant?: boolean;
  }) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      const qs = new URLSearchParams();
      if (params.hours !== undefined) qs.set('hours', String(params.hours));
      if (params.minScore !== undefined) qs.set('minScore', String(params.minScore));
      if (params.decision) qs.set('decision', params.decision);
      if (params.atsType) qs.set('atsType', params.atsType);
      if (params.search) qs.set('search', params.search);
      if (params.onlyRelevant) qs.set('onlyRelevant', 'true');
      return apiFetch<{ jobs: JobPosting[] }>(`/api/jobs?${qs.toString()}`);
    }
    const targetHours = params.hours ?? 24;
    return { jobs: listJobsServerless(targetHours) };
  },

  getJobDetail: async (id: string) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ job: JobPosting; pack: ApplicationPack | null }>(`/api/jobs/${encodeURIComponent(id)}`);
    }
    const job = listJobsServerless(0).find((j) => j.id === id);
    if (!job) throw new Error('המשרה לא נמצאה');
    return { job, pack: getPackServerless(id) };
  },

  setJobDecision: async (id: string, decision: UserDecision) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ job: JobPosting }>(`/api/jobs/${encodeURIComponent(id)}/decision`, {
        method: 'PATCH',
        body: JSON.stringify({ decision }),
      });
    }
    return { job: setJobDecisionServerless(id, decision) };
  },

  setJobStatus: async (id: string, status: JobPosting['applicationStatus'], log?: string) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ job: JobPosting }>(`/api/jobs/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status, log }),
      });
    }
    return { job: setJobStatusServerless(id, status, log) };
  },

  removeFromTracker: async (id: string) => {
    await api.setJobDecision(id, 'rejected');
    return api.setJobStatus(id, 'none', '');
  },

  applyBatch: async (jobIds: string[]) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ queued: number; jobIds: string[] }>('/api/jobs/apply-batch', {
        method: 'POST',
        body: JSON.stringify({ jobIds }),
      });
    }
    await applyBatchServerless(jobIds);
    return { queued: jobIds.length, jobIds };
  },

  preparePack: async (id: string) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ job: JobPosting; pack: ApplicationPack }>(`/api/jobs/${encodeURIComponent(id)}/prepare-pack`, {
        method: 'POST',
      });
    }
    return preparePackServerless(id);
  },

  runCrawl: async (freshnessHours?: number, onProgress?: (msg: string) => void) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{
        started: boolean;
        dispatched?: boolean;
        dispatchError?: string;
        liveCrawledSources?: number;
        newJobsAdded?: number;
        totalSources?: number;
      }>('/api/crawl/run', {
        method: 'POST',
        body: freshnessHours !== undefined ? JSON.stringify({ freshnessHours }) : undefined,
      });
    }
    const targetHours = freshnessHours ?? getServerlessSettings().freshnessHours ?? 24;
    const scanRes = await runServerlessLiveScan(targetHours, onProgress);
    lastSyncedServerlessHours = Math.max(lastSyncedServerlessHours, targetHours);
    return {
      started: true,
      dispatched: scanRes.dispatched,
      dispatchError: scanRes.dispatchError,
      liveCrawledSources: scanRes.liveCrawledSources,
      newJobsAdded: scanRes.newJobsAdded,
      totalSources: scanRes.totalSources,
    };
  },

  getCrawlRuns: async () => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ running: boolean; runs: CrawlRun[] }>('/api/crawl/runs');
    }
    return { running: false, runs: getStoredServerlessRuns() };
  },

  listSources: async () => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ sources: CompanySource[] }>('/api/sources');
    }
    return { sources: getStoredServerlessSources() };
  },

  addSource: async (payload: { name: string; atsType: CompanySource['atsType']; identifier: string; url?: string }) => {
    if ((await detectAppMode()) === 'serverless') {
      throw new Error('הוספת מקור מותאם אישית נתמכת במצב שרת Backend פרטי (Docker/Local).');
    }
    return apiFetch<{ source: CompanySource }>('/api/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  toggleSource: async (id: string, enabled: boolean) => {
    if ((await detectAppMode()) === 'serverless') {
      throw new Error('שינוי מקורות קבוע נעשה דרך GitHub Actions או שרת מקומי.');
    }
    return apiFetch<{ source: CompanySource }>(`/api/sources/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    });
  },

  deleteSource: async (id: string) => {
    if ((await detectAppMode()) === 'serverless') return { ok: true };
    return apiFetch<{ ok: boolean }>(`/api/sources/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  resolveBrokenSources: async () => {
    if ((await detectAppMode()) === 'serverless') {
      throw new Error('במצב GitHub Pages התיקון האוטומטי רץ בכל סריקה שעתית של GitHub Actions.');
    }
    return apiFetch<{
      repaired: number;
      notFound: number;
      results: Array<{ id: string; name: string; status: 'repaired' | 'not_found'; detail: string }>;
    }>('/api/sources/resolve-all', { method: 'POST' });
  },

  getSettings: async () => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ settings: AppSettings }>('/api/settings');
    }
    return { settings: getServerlessSettings() };
  },

  updateSettings: async (payload: UpdateSettingsPayload) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ settings: AppSettings }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    }
    const settings = updateServerlessSettings(payload);
    if (payload.geminiApiKey && getServerlessProfileBundle().profile) {
      void loadSnapshotAndScore(true).catch(() => undefined);
    }
    return { settings };
  },

  testGemini: async (geminiApiKey?: string, geminiModel?: string) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ ok: boolean; mode?: string; model: string; error?: string }>('/api/settings/test-gemini', {
        method: 'POST',
        body: JSON.stringify({ geminiApiKey, geminiModel }),
      });
    }
    const keyToTest = geminiApiKey?.trim() || getServerlessGeminiKey();
    const modelToTest = geminiModel || getServerlessSettings().geminiModel;
    return testGeminiConnectionBrowser(keyToTest, modelToTest);
  },

  listModels: async (): Promise<{ models: GeminiModelOption[] }> => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ models: GeminiModelOption[] }>('/api/settings/models');
    }
    return { models: await listAvailableGeminiModelsBrowser(getServerlessGeminiKey()) };
  },

  rescoreJobs: async (hours = 48) => {
    const mode = await detectAppMode();
    if (mode === 'backend') {
      return apiFetch<{ rescored: number; usedGemini: boolean; error?: string }>('/api/jobs/rescore', {
        method: 'POST',
        body: JSON.stringify({ hours }),
      });
    }
    const snap = await loadSnapshotAndScore(true, { hoursFilter: hours });
    return {
      rescored: snap.jobs.length,
      usedGemini: Boolean(getServerlessGeminiKey()),
    };
  },
};

export function useEventStream(onEvent: (evt: SsePayload) => void, refreshKey = 0): boolean {
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let es: EventSource | null = null;
    let cancelled = false;

    detectAppMode().then((mode) => {
      if (cancelled) return;
      if (mode === 'serverless') {
        setConnected(true);
        return;
      }

      const token = getAccessToken();
      const url = buildApiUrl(`/api/events${token ? `?token=${encodeURIComponent(token)}` : ''}`);
      es = new EventSource(url);

      const handle = (eventName: SsePayload['type']) => (e: MessageEvent) => {
        try {
          const parsed = JSON.parse(e.data) as SsePayload;
          if (eventName === 'connected') setConnected(true);
          onEvent(parsed);
        } catch {
          // ignore
        }
      };

      const events: SsePayload['type'][] = [
        'connected',
        'history_reset',
        'crawl_started',
        'crawl_progress',
        'job_discovered',
        'crawl_finished',
        'application_update',
      ];
      events.forEach((ev) => es!.addEventListener(ev, handle(ev)));

      es.onopen = () => setConnected(true);
      es.onerror = () => setConnected(false);
    });

    return () => {
      cancelled = true;
      es?.close();
      setConnected(false);
    };
  }, [onEvent, refreshKey]);

  return connected;
}
