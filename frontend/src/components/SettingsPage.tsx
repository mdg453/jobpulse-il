import { useEffect, useState } from 'react';
import { CheckCircle2, Cloud, Github, KeyRound, RefreshCw, Save } from 'lucide-react';
import {
  api,
  getAccessToken,
  getBackendBaseUrl,
  getCurrentModeSync,
  getUnreachableBackendUrl,
  setBackendConnection,
} from '../api/client';
import { getGithubIntegration, setGithubIntegration } from '../serverless/store';
import { GEMINI_MODEL_OPTIONS, type AppSettings, type GeminiModelOption } from '../../../shared/types';

interface SettingsPageProps {
  settings: AppSettings | null;
  onUpdated: (s: AppSettings) => void;
  onReconnectBackend: () => void;
}

export function SettingsPage({ settings, onUpdated, onReconnectBackend }: SettingsPageProps) {
  const mode = getCurrentModeSync();
  const unreachableUrl = getUnreachableBackendUrl();
  const [backendUrl, setBackendUrl] = useState(getBackendBaseUrl());
  const [accessToken, setAccessToken] = useState(getAccessToken());
  const [connSaved, setConnSaved] = useState(false);

  const initialGh = getGithubIntegration();
  const [ghRepo, setGhRepo] = useState(initialGh.repo);
  const [ghToken, setGhToken] = useState(initialGh.token);
  const [ghSaved, setGhSaved] = useState(false);

  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [geminiModel, setGeminiModel] = useState(settings?.geminiModel || 'gemini-4-hydrogen');
  const [availableModels, setAvailableModels] = useState<GeminiModelOption[]>(GEMINI_MODEL_OPTIONS);
  const [loadingModels, setLoadingModels] = useState(false);
  const [crawlIntervalMinutes, setCrawlIntervalMinutes] = useState(settings?.crawlIntervalMinutes || 30);
  const [crawlerEnabled, setCrawlerEnabled] = useState(settings?.crawlerEnabled ?? true);
  const [minMatchScore, setMinMatchScore] = useState(settings?.minMatchScore ?? 55);
  const [freshnessHours, setFreshnessHours] = useState(settings?.freshnessHours ?? 24);
  const [applyMode, setApplyMode] = useState<AppSettings['applyMode']>(settings?.applyMode || 'assisted');
  const [includeRemoteGlobal, setIncludeRemoteGlobal] = useState(settings?.includeRemoteGlobal ?? true);

  const [smtpHost, setSmtpHost] = useState(settings?.smtpHost || '');
  const [smtpPort, setSmtpPort] = useState(settings?.smtpPort || 587);
  const [smtpUser, setSmtpUser] = useState(settings?.smtpUser || '');
  const [smtpPass, setSmtpPass] = useState('');
  const [smtpFrom, setSmtpFrom] = useState(settings?.smtpFrom || '');

  const [saving, setSaving] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [errNotice, setErrNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!settings) return;
    setGeminiModel(settings.geminiModel);
    setCrawlIntervalMinutes(settings.crawlIntervalMinutes);
    setCrawlerEnabled(settings.crawlerEnabled);
    setMinMatchScore(settings.minMatchScore);
    setFreshnessHours(settings.freshnessHours);
    setApplyMode(settings.applyMode);
    setIncludeRemoteGlobal(settings.includeRemoteGlobal);
    setSmtpHost(settings.smtpHost);
    setSmtpPort(settings.smtpPort);
    setSmtpUser(settings.smtpUser);
    setSmtpFrom(settings.smtpFrom);
    if (settings.hasGeminiKey) {
      void handleRefreshModels();
    }
  }, [settings]);

  async function handleRefreshModels() {
    setLoadingModels(true);
    try {
      const res = await api.listModels();
      if (res.models.length > 0) {
        setAvailableModels(res.models);
      }
    } catch {
      // keep default list
    } finally {
      setLoadingModels(false);
    }
  }

  function handleSaveConnection(e: React.FormEvent) {
    e.preventDefault();
    setBackendConnection(backendUrl, accessToken);
    setConnSaved(true);
    onReconnectBackend();
    setTimeout(() => setConnSaved(false), 2500);
  }

  function handleSaveGithub(e: React.FormEvent) {
    e.preventDefault();
    setGithubIntegration(ghRepo, ghToken);
    setGhSaved(true);
    setTimeout(() => setGhSaved(false), 2500);
  }

  async function handleTestGemini() {
    setTestingKey(true);
    setTestResult(null);
    setErrNotice(null);
    const enteredKey = geminiApiKey.trim();
    try {
      const res = await api.testGemini(enteredKey || undefined, geminiModel);
      if (res.ok) {
        if (enteredKey) {
          const updated = await api.updateSettings({
            geminiApiKey: enteredKey,
            ...(res.model && res.model !== geminiModel ? { geminiModel: res.model } : {}),
          });
          setGeminiApiKey('');
          onUpdated(updated.settings);
          setTestResult({
            ok: true,
            message: `מחובר בהצלחה ל-Gemini (${res.model}${res.mode === 'vertex_express' ? ' • Vertex Express' : ''}) והמפתח נשמר אוטומטית בדפדפן!`,
          });
        } else {
          setTestResult({
            ok: true,
            message: `מחובר בהצלחה ל-Gemini (${res.model}${res.mode === 'vertex_express' ? ' • Vertex Express' : ''})!`,
          });
        }
      } else {
        setTestResult({
          ok: false,
          message: `חיבור נכשל: ${res.error || 'בדוק שהמפתח תקין ופעיל'}`,
        });
      }
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'שגיאה בבדיקת המפתח',
      });
    } finally {
      setTestingKey(false);
    }
  }

  async function handleSaveServerSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSavedNotice(null);
    setErrNotice(null);
    try {
      const updated = await api.updateSettings({
        ...(geminiApiKey.trim() ? { geminiApiKey: geminiApiKey.trim() } : {}),
        geminiModel,
        crawlIntervalMinutes,
        crawlerEnabled,
        minMatchScore,
        freshnessHours,
        applyMode,
        includeRemoteGlobal,
        ...(mode === 'backend'
          ? {
              smtpHost,
              smtpPort,
              smtpUser,
              ...(smtpPass ? { smtpPass } : {}),
              smtpFrom,
            }
          : {}),
      });
      setGeminiApiKey('');
      setSmtpPass('');
      onUpdated(updated.settings);
      onReconnectBackend();
      setSavedNotice(
        mode === 'serverless'
          ? 'מפתח ה-Gemini וההגדרות נשמרו מקומית בדפדפן שלך!'
          : 'הגדרות השרת נשמרו והמתזמן עודכן!',
      );
    } catch (err) {
      setErrNotice(err instanceof Error ? err.message : 'שגיאה בשמירת ההגדרות');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <h1 style={{ margin: 0, fontSize: '1.5rem' }}>הגדרות המערכת ומנוע ה-AI</h1>

      <div className="card" style={{ borderColor: 'var(--brand)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
          <strong>
            מצב הרצה פעיל:{' '}
            {mode === 'serverless'
              ? 'GitHub Pages + GitHub Actions (חינמי לגמרי, ללא שרת — הנתונים נשמרים בדפדפן שלך)'
              : 'שרת Backend פרטי (Self-Hosted)'}
          </strong>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            {mode === 'backend' && getBackendBaseUrl() && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setBackendConnection('', '');
                  setBackendUrl('');
                  setAccessToken('');
                  onReconnectBackend();
                }}
              >
                עבור למצב GitHub Pages (ללא שרת)
              </button>
            )}
            <span className="chip chip-good">{mode === 'serverless' ? 'Serverless' : 'Backend'}</span>
          </div>
        </div>
        {unreachableUrl && (
          <div
            role="status"
            style={{
              marginTop: '0.75rem',
              paddingTop: '0.75rem',
              borderTop: '1px solid var(--border-color)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.6rem',
            }}
          >
            <span className="hint">
              השרת הפרטי ({unreachableUrl}) לא זמין כרגע (כבוי או חסום בדפדפן) — המערכת עברה אוטומטית למצב GitHub Pages החינמי.
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setBackendConnection('', '');
                setBackendUrl('');
                setAccessToken('');
                onReconnectBackend();
              }}
            >
              נקה כתובת שרת ישנה
            </button>
          </div>
        )}
      </div>

      {/* Primary: Gemini AI & Preferences */}
      <section className="card">
        <h2 className="card-title">
          <KeyRound size={18} style={{ verticalAlign: 'text-bottom', marginInlineEnd: '0.4rem' }} />
          מפתח Google Gemini API, סינון והתאמת משרות
        </h2>
        <p className="hint">
          {mode === 'serverless'
            ? 'מפתח ה-Gemini נשמר אצלך מקומית בדפדפן (localStorage) ומשמש לניתוח קורות החיים, שאלות השלמה, תקצירים בעברית והתאמת קורות חיים.'
            : 'המפתח נשמר בשרת הפרטי שלך.'}
        </p>

        <form onSubmit={handleSaveServerSettings}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '0.9rem' }}>
            <div className="field">
              <label htmlFor="gemini-key">
                מפתח Google Gemini API {settings?.hasGeminiKey ? `(מוגדר: ${settings.geminiApiKeyMasked})` : '(טרם הוגדר)'}
              </label>
              <input
                id="gemini-key"
                type="password"
                className="input"
                value={geminiApiKey}
                onChange={(e) => setGeminiApiKey(e.target.value)}
                placeholder={settings?.hasGeminiKey ? 'הזן מפתח חדש להחלפה...' : 'AIza...'}
              />
            </div>

            <div className="field">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                <label htmlFor="gemini-model">מודל Gemini</label>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ minBlockSize: '28px', padding: '0.15rem 0.5rem', fontSize: '0.76rem' }}
                  onClick={() => void handleRefreshModels()}
                  disabled={loadingModels}
                >
                  <RefreshCw size={12} />
                  {loadingModels ? 'טוען...' : 'רענן מודלים'}
                </button>
              </div>
              <select id="gemini-model" className="select" value={geminiModel} onChange={(e) => setGeminiModel(e.target.value)}>
                {availableModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
                {!availableModels.some((m) => m.id === geminiModel) && (
                  <option value={geminiModel}>{geminiModel}</option>
                )}
              </select>
            </div>

            <div className="field">
              <label htmlFor="freshness-hours">חלון טריות משרות (שעות)</label>
              <input
                id="freshness-hours"
                type="number"
                min={1}
                max={168}
                className="input"
                value={freshnessHours}
                onChange={(e) => setFreshnessHours(Number(e.target.value))}
              />
            </div>

            <div className="field">
              <label htmlFor="min-match">סף ציון התאמה להצגה (%)</label>
              <input
                id="min-match"
                type="number"
                min={0}
                max={100}
                className="input"
                value={minMatchScore}
                onChange={(e) => setMinMatchScore(Number(e.target.value))}
              />
            </div>

            <div className="field">
              <label htmlFor="apply-mode">מצב אוטומציית הגשה</label>
              <select
                id="apply-mode"
                className="select"
                value={applyMode}
                onChange={(e) => setApplyMode(e.target.value as AppSettings['applyMode'])}
              >
                <option value="assisted">היברידי מבוקר: מילוי מקדים + הכנת חבילה לאישור סופי</option>
                <option value="auto_open_ats">אוטומציה מקסימלית: שליחה אוטומטית ב-ATS פתוח ללא CAPTCHA</option>
              </select>
            </div>

            {mode === 'backend' && (
              <div className="field">
                <label htmlFor="crawl-interval">תדירות סריקה אוטומטית (דקות)</label>
                <input
                  id="crawl-interval"
                  type="number"
                  min={5}
                  max={1440}
                  className="input"
                  value={crawlIntervalMinutes}
                  onChange={(e) => setCrawlIntervalMinutes(Number(e.target.value))}
                />
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', marginBlock: '0.6rem 1.1rem' }}>
            {mode === 'backend' && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
                <input type="checkbox" checked={crawlerEnabled} onChange={(e) => setCrawlerEnabled(e.target.checked)} />
                <span>סורק רקע רציף פעיל</span>
              </label>
            )}

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeRemoteGlobal}
                onChange={(e) => setIncludeRemoteGlobal(e.target.checked)}
              />
              <span>כלול משרות Remote בינלאומיות / EMEA</span>
            </label>
          </div>

          {mode === 'backend' && (
            <details style={{ marginBottom: '1rem' }}>
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>הגדרות SMTP לשליחת קורות חיים במייל (אופציונלי)</summary>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.8rem', marginTop: '0.8rem' }}>
                <div className="field">
                  <label htmlFor="smtp-host">שרת SMTP</label>
                  <input id="smtp-host" className="input" value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} placeholder="smtp.gmail.com" />
                </div>
                <div className="field">
                  <label htmlFor="smtp-port">Port</label>
                  <input id="smtp-port" type="number" className="input" value={smtpPort} onChange={(e) => setSmtpPort(Number(e.target.value))} />
                </div>
                <div className="field">
                  <label htmlFor="smtp-user">משתמש / מייל</label>
                  <input id="smtp-user" className="input" value={smtpUser} onChange={(e) => setSmtpUser(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="smtp-pass">סיסמה / App Password {settings?.hasSmtpPass ? '(מוגדר)' : ''}</label>
                  <input id="smtp-pass" type="password" className="input" value={smtpPass} onChange={(e) => setSmtpPass(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="smtp-from">כתובת שולח (From)</label>
                  <input id="smtp-from" className="input" value={smtpFrom} onChange={(e) => setSmtpFrom(e.target.value)} />
                </div>
              </div>
            </details>
          )}

          <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              <Save size={16} />
              {saving ? 'שומר...' : 'שמור הגדרות'}
            </button>

            <button type="button" className="btn" onClick={() => void handleTestGemini()} disabled={testingKey}>
              <KeyRound size={16} />
              {testingKey ? 'בודק חיבור...' : 'בדוק חיבור Gemini'}
            </button>

            {savedNotice && (
              <div role="status" className="chip chip-good">
                {savedNotice}
              </div>
            )}
          </div>

          {testResult && (
            <div
              role={testResult.ok ? 'status' : 'alert'}
              className={`chip ${testResult.ok ? 'chip-good' : 'chip-warn'}`}
              style={{ marginTop: '0.75rem', padding: '0.5rem 0.85rem', borderRadius: '8px' }}
            >
              {testResult.message}
            </div>
          )}
          {errNotice && (
            <div role="alert" style={{ marginTop: '0.6rem', color: 'var(--danger)' }}>
              {errNotice}
            </div>
          )}
        </form>
      </section>

      {/* GitHub Actions Optional Dispatch */}
      <section className="card">
        <h2 className="card-title">
          <Github size={18} style={{ verticalAlign: 'text-bottom', marginInlineEnd: '0.4rem' }} />
          הפעלת סריקה והגשה ב-GitHub Actions בלחיצה מהאתר (אופציונלי)
        </h2>
        <p className="hint">
          הסריקה ב-GitHub Actions רצה ממילא כל שעה אוטומטית. אם תרצה שהכפתור "סרוק עכשיו" או הגשה בענן יפעילו גם את ה-Workflow מיד, תוכל להזין כאן Personal Access Token של GitHub (נשמר רק בדפדפן).
        </p>

        <form onSubmit={handleSaveGithub} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '0.85rem', alignItems: 'end' }}>
          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="gh-repo">Repository (owner/name)</label>
            <input
              id="gh-repo"
              className="input"
              value={ghRepo}
              onChange={(e) => setGhRepo(e.target.value)}
              placeholder="mdg453/jobpulse-il"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>

          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="gh-pat">GitHub Token (אופציונלי — הרשאת workflow)</label>
            <input
              id="gh-pat"
              type="password"
              className="input"
              value={ghToken}
              onChange={(e) => setGhToken(e.target.value)}
              placeholder="github_pat_..."
            />
          </div>

          <button type="submit" className="btn">
            <Save size={16} />
            שמור חיבור GitHub
          </button>
        </form>

        {ghSaved && (
          <div role="status" className="chip chip-good" style={{ marginTop: '0.75rem' }}>
            <CheckCircle2 size={15} />
            הגדרות GitHub נשמרו!
          </div>
        )}
      </section>

      {/* Advanced: Private Backend URL */}
      <section className="card">
        <details>
          <summary style={{ cursor: 'pointer', fontWeight: 700 }}>
            <Cloud size={17} style={{ verticalAlign: 'text-bottom', marginInlineEnd: '0.4rem' }} />
            מתקדם: חיבור לשרת Backend פרטי (Docker / מקומי ב-localhost:3001)
          </summary>
          <p className="hint" style={{ marginTop: '0.6rem' }}>
            השאר ריק כדי לעבוד במצב GitHub Pages החינמי (Serverless). אם הרצת שרת Docker/מקומי עם Playwright מלא, הזן כאן את הכתובת שלו.
          </p>

          <form onSubmit={handleSaveConnection} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '0.85rem', alignItems: 'end' }}>
            <div className="field" style={{ margin: 0 }}>
              <label htmlFor="backend-url">כתובת השרת (Backend URL)</label>
              <input
                id="backend-url"
                type="url"
                className="input"
                value={backendUrl}
                onChange={(e) => setBackendUrl(e.target.value)}
                placeholder="השאר ריק למצב GitHub Pages או http://localhost:3001"
                autoCorrect="off"
                spellCheck={false}
              />
            </div>

            <div className="field" style={{ margin: 0 }}>
              <label htmlFor="access-token">מפתח גישה אישי (X-Access-Token)</label>
              <input
                id="access-token"
                type="password"
                className="input"
                value={accessToken}
                onChange={(e) => setAccessToken(e.target.value)}
                placeholder="אופציונלי"
              />
            </div>

            <button type="submit" className="btn btn-primary">
              <Save size={16} />
              שמור חיבור
            </button>
          </form>

          {connSaved && (
            <div role="status" className="chip chip-good" style={{ marginTop: '0.75rem' }}>
              <CheckCircle2 size={15} />
              חיבור השרת עודכן!
            </div>
          )}
        </details>
      </section>
    </div>
  );
}
