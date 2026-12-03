import { useEffect, useState } from 'react';
import type {
  ApplicationPack,
  AppSettings,
  CandidateProfile,
  ChatMessage,
  ClarifyingQuestion,
  CompanySource,
  CrawlRun,
  JobPosting,
  SsePayload,
  UpdateSettingsPayload,
  UserDecision,
} from '../../../shared/types';

const LS_BACKEND_URL = 'jobpulse_backend_url';
const LS_ACCESS_TOKEN = 'jobpulse_access_token';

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
}

export function getAccessToken(): string {
  return localStorage.getItem(LS_ACCESS_TOKEN) || '';
}

export function buildApiUrl(path: string): string {
  const base = getBackendBaseUrl();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalizedPath}`;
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

export const api = {
  health: () =>
    apiFetch<{
      ok: boolean;
      hasProfile: boolean;
      hasGeminiKey: boolean;
      crawlerRunning: boolean;
      lastCrawlAt: string | null;
      authRequired: boolean;
    }>('/api/health'),

  getProfileBundle: () =>
    apiFetch<{
      profile: CandidateProfile | null;
      questions: ClarifyingQuestion[];
      chat: ChatMessage[];
    }>('/api/profile'),

  uploadCv: (file: File) => {
    const fd = new FormData();
    fd.append('cv', file);
    return apiFetch<{
      profile: CandidateProfile;
      questions: ClarifyingQuestion[];
      chat: ChatMessage[];
      usedFallback: boolean;
    }>('/api/profile/upload-cv', { method: 'POST', body: fd });
  },

  updateProfile: (patch: Partial<CandidateProfile>) =>
    apiFetch<{ profile: CandidateProfile }>('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  answerQuestion: (id: string, answer: string) =>
    apiFetch<{ profile: CandidateProfile; questions: ClarifyingQuestion[] }>(
      `/api/profile/questions/${encodeURIComponent(id)}/answer`,
      { method: 'POST', body: JSON.stringify({ answer }) },
    ),

  bulkAnswerQuestions: (answers: Record<string, string>) =>
    apiFetch<{ profile: CandidateProfile; questions: ClarifyingQuestion[] }>('/api/profile/questions/bulk-answer', {
      method: 'POST',
      body: JSON.stringify({ answers }),
    }),

  sendChat: (message: string) =>
    apiFetch<{ profile: CandidateProfile; chat: ChatMessage[] }>('/api/profile/chat', {
      method: 'POST',
      body: JSON.stringify({ message }),
    }),

  listJobs: (params: {
    hours?: number;
    minScore?: number;
    decision?: UserDecision | 'all';
    atsType?: string;
    search?: string;
    onlyRelevant?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params.hours !== undefined) qs.set('hours', String(params.hours));
    if (params.minScore !== undefined) qs.set('minScore', String(params.minScore));
    if (params.decision) qs.set('decision', params.decision);
    if (params.atsType) qs.set('atsType', params.atsType);
    if (params.search) qs.set('search', params.search);
    if (params.onlyRelevant) qs.set('onlyRelevant', 'true');
    return apiFetch<{ jobs: JobPosting[] }>(`/api/jobs?${qs.toString()}`);
  },

  getJobDetail: (id: string) =>
    apiFetch<{ job: JobPosting; pack: ApplicationPack | null }>(`/api/jobs/${encodeURIComponent(id)}`),

  setJobDecision: (id: string, decision: UserDecision) =>
    apiFetch<{ job: JobPosting }>(`/api/jobs/${encodeURIComponent(id)}/decision`, {
      method: 'PATCH',
      body: JSON.stringify({ decision }),
    }),

  setJobStatus: (id: string, status: JobPosting['applicationStatus'], log?: string) =>
    apiFetch<{ job: JobPosting }>(`/api/jobs/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, log }),
    }),

  applyBatch: (jobIds: string[]) =>
    apiFetch<{ queued: number; jobIds: string[] }>('/api/jobs/apply-batch', {
      method: 'POST',
      body: JSON.stringify({ jobIds }),
    }),

  preparePack: (id: string) =>
    apiFetch<{ job: JobPosting; pack: ApplicationPack }>(`/api/jobs/${encodeURIComponent(id)}/prepare-pack`, {
      method: 'POST',
    }),

  runCrawl: () => apiFetch<{ started: boolean }>('/api/crawl/run', { method: 'POST' }),

  getCrawlRuns: () => apiFetch<{ running: boolean; runs: CrawlRun[] }>('/api/crawl/runs'),

  listSources: () => apiFetch<{ sources: CompanySource[] }>('/api/sources'),

  addSource: (payload: { name: string; atsType: CompanySource['atsType']; identifier: string; url?: string }) =>
    apiFetch<{ source: CompanySource }>('/api/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleSource: (id: string, enabled: boolean) =>
    apiFetch<{ source: CompanySource }>(`/api/sources/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),

  deleteSource: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getSettings: () => apiFetch<{ settings: AppSettings }>('/api/settings'),

  updateSettings: (payload: UpdateSettingsPayload) =>
    apiFetch<{ settings: AppSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
};

export function useEventStream(onEvent: (evt: SsePayload) => void, refreshKey = 0): boolean {
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const token = getAccessToken();
    const url = buildApiUrl(`/api/events${token ? `?token=${encodeURIComponent(token)}` : ''}`);
    const es = new EventSource(url);

    const handle = (eventName: SsePayload['type']) => (e: MessageEvent) => {
      try {
        const parsed = JSON.parse(e.data) as SsePayload;
        if (eventName === 'connected') setConnected(true);
        onEvent(parsed);
      } catch {
        // ignore malformed heartbeat
      }
    };

    const events: SsePayload['type'][] = [
      'connected',
      'crawl_started',
      'crawl_progress',
      'job_discovered',
      'crawl_finished',
      'application_update',
    ];
    events.forEach((ev) => es.addEventListener(ev, handle(ev)));

    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);

    return () => {
      es.close();
      setConnected(false);
    };
  }, [refreshKey]);

  return connected;
}
