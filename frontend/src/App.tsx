import { useCallback, useEffect, useState } from 'react';
import { api, getBackendBaseUrl, getCurrentModeSync, setBackendConnection, useEventStream } from './api/client';
import { ApplicationsTracker } from './components/ApplicationsTracker';
import { JobDetailModal } from './components/JobDetailModal';
import { JobFeed } from './components/JobFeed';
import { Layout, type NavTab } from './components/Layout';
import { ProfileAndInterview } from './components/ProfileAndInterview';
import { SettingsPage } from './components/SettingsPage';
import { SourcesAndCrawler } from './components/SourcesAndCrawler';
import type {
  AppSettings,
  CandidateProfile,
  ChatMessage,
  ClarifyingQuestion,
  CompanySource,
  CrawlRun,
  JobPosting,
  SsePayload,
  UserDecision,
} from '../../shared/types';

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('jobs');
  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [questions, setQuestions] = useState<ClarifyingQuestion[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [jobs, setJobs] = useState<JobPosting[]>([]);
  const [sources, setSources] = useState<CompanySource[]>([]);
  const [runs, setRuns] = useState<CrawlRun[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [hoursFilter, setHoursFilter] = useState(24);
  const [minScore, setMinScore] = useState(40);
  const [crawlerRunning, setCrawlerRunning] = useState(false);
  const [crawlProgressText, setCrawlProgressText] = useState('');
  const [lastCrawlAt, setLastCrawlAt] = useState<string | null>(null);
  const [modalJobId, setModalJobId] = useState<string | null>(null);
  const [rescoring, setRescoring] = useState(false);
  const [rescoreNotice, setRescoreNotice] = useState<string | null>(null);
  const [sseRefreshKey, setSseRefreshKey] = useState(0);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  const loadAll = useCallback(async (hours = hoursFilter) => {
    try {
      setConnectionError(null);
      const [healthRes, profRes, jobsRes, srcRes, runsRes, setRes] = await Promise.all([
        api.health(),
        api.getProfileBundle(),
        api.listJobs({ hours, decision: 'all' }),
        api.listSources(),
        api.getCrawlRuns(),
        api.getSettings(),
      ]);
      setProfile(profRes.profile);
      setQuestions(profRes.questions);
      setChat(profRes.chat);
      setJobs(jobsRes.jobs);
      setSources(srcRes.sources);
      setRuns(runsRes.runs);
      setSettings(setRes.settings);
      setCrawlerRunning(healthRes.crawlerRunning);
      setLastCrawlAt(healthRes.lastCrawlAt);

      if (!profRes.profile && jobsRes.jobs.length === 0) {
        setActiveTab('profile');
      }
    } catch (err) {
      setConnectionError(
        err instanceof Error
          ? err.message
          : 'לא ניתן להתחבר לשרת הסריקה. בדוק שהשרת רץ או הגדר כתובת שרת בהגדרות.',
      );
    }
  }, [hoursFilter]);

  useEffect(() => {
    void loadAll(hoursFilter);
  }, [hoursFilter, loadAll]);

  useEffect(() => {
    let cancelled = false;
    void api
      .syncServerlessSnapshotIfUpdated(hoursFilter)
      .then(async (snap) => {
        if (cancelled || !snap) return;
        const [jobsRes, srcRes, runsRes] = await Promise.all([
          api.listJobs({ hours: hoursFilter, decision: 'all' }),
          api.listSources(),
          api.getCrawlRuns(),
        ]);
        if (cancelled) return;
        setJobs(jobsRes.jobs);
        setSources(srcRes.sources);
        setRuns(runsRes.runs);
        if (snap.generatedAt) setLastCrawlAt(snap.generatedAt);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [hoursFilter]);

  const handleSseEvent = useCallback((evt: SsePayload) => {
    if (evt.type === 'history_reset') {
      setJobs([]);
      setRuns([]);
      setModalJobId(null);
      setRescoreNotice('היסטוריית המשרות הקודמת אופסה — הסורק מחפש כעת משרות חדשות לפי קורות החיים הפעילים.');
    } else if (evt.type === 'crawl_started') {
      setCrawlerRunning(true);
      setCrawlProgressText('מתחיל סריקה חיה...');
    } else if (evt.type === 'crawl_progress') {
      const completed = Number(evt.data.completed || 0);
      const total = Number(evt.data.total || 0);
      const sourceName = String(evt.data.sourceName || '');
      setCrawlProgressText(`סורק מקור ${completed}/${total}: ${sourceName}`);
    } else if (evt.type === 'job_discovered') {
      const newJob = evt.data.job as JobPosting | undefined;
      if (newJob) {
        setJobs((prev) => {
          const exists = prev.some((j) => j.id === newJob.id);
          return exists ? prev.map((j) => (j.id === newJob.id ? newJob : j)) : [newJob, ...prev];
        });
      }
    } else if (evt.type === 'crawl_finished') {
      setCrawlerRunning(false);
      setCrawlProgressText('');
      setLastCrawlAt(new Date().toISOString());
      void loadAll();
    } else if (evt.type === 'application_update') {
      const updated = evt.data.job as JobPosting | undefined;
      if (updated) {
        setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
      }
    }
  }, [loadAll]);

  const sseConnected = useEventStream(handleSseEvent, sseRefreshKey);

  useEffect(() => {
    if (!crawlerRunning || getCurrentModeSync() !== 'backend') return;
    const timer = window.setInterval(async () => {
      try {
        const h = await api.health();
        if (!h.crawlerRunning) {
          setCrawlerRunning(false);
          setCrawlProgressText('');
          void loadAll();
        }
      } catch {
        // ignore transient polling error
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [crawlerRunning, loadAll]);

  async function handleTriggerCrawl(overrideHours?: number) {
    const targetHours = overrideHours ?? hoursFilter;
    const windowLabel = targetHours <= 24 ? '24 שעות' : targetHours <= 48 ? '48 שעות' : 'שבוע אחרון';
    setConnectionError(null);
    setRescoreNotice(null);
    setCrawlerRunning(true);
    setCrawlProgressText(`מתבצעת סריקה (${windowLabel}) כעת...`);
    const isServerless = getCurrentModeSync() === 'serverless';
    try {
      const res = await api.runCrawl(targetHours, (msg) => setCrawlProgressText(msg));
      if (isServerless) {
        await loadAll(targetHours);
        if (res.liveCrawledSources !== undefined) {
          setRescoreNotice(
            `הסריקה (${windowLabel}) הסתיימה: נסרקו ${res.liveCrawledSources} לוחות בלייב בדפדפן + שולבו ${res.totalSources || 120} מקורות מהמאגר, נמצאו ${res.newJobsAdded ?? 0} משרות חדשות.${res.dispatched ? ' במקביל הוזנקה סריקה מלאה של כל 120 המקורות ב-GitHub Actions (תסתיים תוך כ-4–5 דקות).' : ''}`,
          );
        }
        if (res.dispatchError) {
          setConnectionError(res.dispatchError);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'שגיאה בהפעלת הסורק';
      if (msg.includes('כבר פעילה') || msg.includes('כבר רצה')) {
        setCrawlerRunning(true);
        setCrawlProgressText('מתבצעת סריקה כעת ברקע...');
        return;
      }
      setConnectionError(msg);
      setCrawlerRunning(false);
      setCrawlProgressText('');
    } finally {
      if (isServerless) {
        setCrawlerRunning(false);
        setCrawlProgressText('');
      }
    }
  }

  async function handleDecision(jobId: string, decision: UserDecision) {
    const res = await api.setJobDecision(jobId, decision);
    setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
  }

  async function handleApplyBatch(jobIds: string[]) {
    await api.applyBatch(jobIds);
    await loadAll();
    setActiveTab('applications');
  }

  async function handlePreparePack(jobId: string) {
    await api.preparePack(jobId);
    await loadAll();
    setModalJobId(jobId);
  }

  async function handleRescoreAll() {
    setRescoring(true);
    setConnectionError(null);
    setRescoreNotice(null);
    try {
      const res = await api.rescoreJobs(hoursFilter);
      if (res.error) {
        setConnectionError(`שגיאת Gemini בעת ניתוח המשרות: ${res.error}`);
      } else if (res.usedGemini) {
        setRescoreNotice(`נותחו מחדש ${res.rescored} משרות באמצעות Gemini AI!`);
      } else {
        setRescoreNotice(`עודכנו ${res.rescored} משרות (במצב בסיסי — בדוק מפתח Gemini בהגדרות).`);
      }
      await loadAll();
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : 'שגיאה בניתוח המשרות מחדש');
    } finally {
      setRescoring(false);
    }
  }

  async function handleMarkSubmitted(jobId: string) {
    const res = await api.setJobStatus(jobId, 'submitted', 'סומן ידנית כהוגש בהצלחה.');
    setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
  }

  async function handleRemoveFromTracker(jobId: string) {
    const res = await api.removeFromTracker(jobId);
    setJobs((prev) => prev.map((j) => (j.id === jobId ? res.job : j)));
  }

  async function handleClearTracker(jobIds: string[]) {
    for (const id of jobIds) {
      const res = await api.removeFromTracker(id);
      setJobs((prev) => prev.map((j) => (j.id === id ? res.job : j)));
    }
  }

  const pendingJobsCount = jobs.filter((j) => j.userDecision === 'pending' && j.matchScore >= minScore).length;
  const approvedCount = jobs.filter((j) => j.userDecision === 'approved').length;
  const unansweredCount = questions.filter((q) => !q.answer).length;

  return (
    <Layout
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      pendingJobsCount={pendingJobsCount}
      approvedCount={approvedCount}
      unansweredCount={unansweredCount}
      crawlerRunning={crawlerRunning}
      crawlProgressText={crawlProgressText}
      sseConnected={sseConnected}
      lastCrawlAt={lastCrawlAt}
      intervalMinutes={settings?.crawlIntervalMinutes || 30}
      hoursFilter={hoursFilter}
      onTriggerCrawl={() => void handleTriggerCrawl()}
      hasProfile={Boolean(profile)}
    >
      {crawlerRunning && (
        <div
          role="status"
          aria-live="polite"
          className="card"
          style={{
            marginBottom: '1rem',
            borderColor: 'var(--brand)',
            display: 'flex',
            alignItems: 'center',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}
        >
          <span className="pulse-dot" aria-hidden="true" />
          <strong>מתבצעת סריקה כעת...</strong>
          {crawlProgressText && crawlProgressText !== 'מתבצעת סריקה כעת...' && (
            <span className="hint">{crawlProgressText}</span>
          )}
        </div>
      )}

      {rescoreNotice && (
        <div
          role="status"
          className="card"
          style={{
            marginBottom: '1rem',
            borderColor: 'var(--success)',
            color: 'var(--success)',
            fontWeight: 600,
          }}
        >
          {rescoreNotice}
        </div>
      )}

      {connectionError && (
        <div
          role="alert"
          className="card"
          style={{
            marginBottom: '1rem',
            borderColor: 'var(--danger)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.75rem',
          }}
        >
          <span>{connectionError}</span>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            {getBackendBaseUrl() && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  setBackendConnection('', '');
                  setConnectionError(null);
                  setSseRefreshKey((k) => k + 1);
                  void loadAll();
                }}
              >
                עבור למצב GitHub Pages (ללא שרת)
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => setActiveTab('settings')}>
              הגדר חיבור שרת
            </button>
          </div>
        </div>
      )}

      {activeTab === 'jobs' && (
        <JobFeed
          jobs={jobs}
          hasProfile={Boolean(profile)}
          onGoToProfile={() => setActiveTab('profile')}
          onDecision={(id, d) => void handleDecision(id, d)}
          onApplyBatch={(ids) => void handleApplyBatch(ids)}
          onPreparePack={(id) => void handlePreparePack(id)}
          onOpenDetail={(id) => setModalJobId(id)}
          onRescoreAll={() => void handleRescoreAll()}
          rescoring={rescoring}
          hoursFilter={hoursFilter}
          onHoursFilterChange={(h) => {
            setHoursFilter(h);
            void api.updateSettings({ freshnessHours: h }).catch(() => undefined);
          }}
          minScore={minScore}
          onMinScoreChange={setMinScore}
        />
      )}

      {activeTab === 'profile' && (
        <ProfileAndInterview
          profile={profile}
          questions={questions}
          chat={chat}
          onUpdated={(data) => {
            if (data.profile) setProfile(data.profile);
            if (data.questions) setQuestions(data.questions);
            if (data.chat) setChat(data.chat);
            void loadAll();
          }}
          onCvReplaced={(data) => {
            setJobs([]);
            setRuns([]);
            setModalJobId(null);
            setProfile(data.profile);
            setQuestions(data.questions);
            setChat(data.chat);
            if (getCurrentModeSync() === 'serverless') {
              setCrawlerRunning(true);
              setCrawlProgressText('מאתר ומדרג משרות חדשות לפי קורות החיים החדשים...');
              setRescoreNotice('קורות החיים החדשים נקלטו ונשמרו! הסורק מדרג כעת משרות תואמות ברקע.');
              void api
                .syncServerlessAfterCvUpload(hoursFilter, (msg) => setCrawlProgressText(msg))
                .then(async (snap) => {
                  await loadAll(hoursFilter);
                  setRescoreNotice(
                    `קורות החיים החדשים נקלטו ונסרקו בהצלחה! נמצאו ${snap.jobs.length} משרות תואמות.`,
                  );
                })
                .catch((err) => {
                  setConnectionError(
                    err instanceof Error
                      ? `קורות החיים נשמרו, אך דירוג המשרות ברקע נתקל בשגיאה: ${err.message}`
                      : 'קורות החיים נשמרו, אך דירוג המשרות ברקע נכשל.',
                  );
                })
                .finally(() => {
                  setCrawlerRunning(false);
                  setCrawlProgressText('');
                });
              return;
            }
            if (data.crawlStarted) {
              setCrawlerRunning(true);
              setCrawlProgressText('מאתר משרות חדשות לפי קורות החיים החדשים...');
            }
            setRescoreNotice('קורות החיים הוחלפו! ההיסטוריה הקודמת אופסה והסורק החל לחפש משרות תואמות.');
            void loadAll();
          }}
          onResetHistory={async () => {
            const res = await api.resetHistoryAndRescan();
            setJobs([]);
            setRuns([]);
            setModalJobId(null);
            if (res.profile) setProfile(res.profile);
            if (res.crawlStarted) {
              setCrawlerRunning(true);
              setCrawlProgressText('סורק משרות חדשות לפי קורות החיים הפעילים...');
            }
            setRescoreNotice('היסטוריית המשרות אופסה והסריקה החדשה יצאה לדרך!');
            await loadAll();
          }}
          onStartScan={() => {
            setActiveTab('jobs');
            void handleTriggerCrawl();
          }}
        />
      )}

      {activeTab === 'applications' && (
        <ApplicationsTracker
          jobs={jobs}
          onOpenDetail={(id) => setModalJobId(id)}
          onMarkSubmitted={(id) => void handleMarkSubmitted(id)}
          onRetryApply={(id) => void handleApplyBatch([id])}
          onRemoveFromTracker={(id) => void handleRemoveFromTracker(id)}
          onClearTracker={(ids) => void handleClearTracker(ids)}
        />
      )}

      {activeTab === 'sources' && (
        <SourcesAndCrawler
          sources={sources}
          runs={runs}
          onRefresh={() => void loadAll()}
          onTriggerCrawl={() => void handleTriggerCrawl()}
          crawlerRunning={crawlerRunning}
        />
      )}

      {activeTab === 'settings' && (
        <SettingsPage
          settings={settings}
          onUpdated={setSettings}
          onReconnectBackend={() => {
            setSseRefreshKey((k) => k + 1);
            void loadAll();
          }}
        />
      )}

      <JobDetailModal
        jobId={modalJobId}
        onClose={() => setModalJobId(null)}
        onApprovedAndApply={(id) => void handleApplyBatch([id])}
      />
    </Layout>
  );
}
