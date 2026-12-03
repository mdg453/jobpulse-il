import { useEffect, useState } from 'react';
import { CheckCircle2, Cloud, KeyRound, Save } from 'lucide-react';
import { api, getAccessToken, getBackendBaseUrl, setBackendConnection } from '../api/client';
import type { AppSettings } from '../../../shared/types';

interface SettingsPageProps {
  settings: AppSettings | null;
  onUpdated: (s: AppSettings) => void;
  onReconnectBackend: () => void;
}

export function SettingsPage({ settings, onUpdated, onReconnectBackend }: SettingsPageProps) {
  const [backendUrl, setBackendUrl] = useState(getBackendBaseUrl());
  const [accessToken, setAccessToken] = useState(getAccessToken());
  const [connSaved, setConnSaved] = useState(false);

  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [geminiModel, setGeminiModel] = useState(settings?.geminiModel || 'gemini-2.5-flash');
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
  }, [settings]);

  function handleSaveConnection(e: React.FormEvent) {
    e.preventDefault();
    setBackendConnection(backendUrl, accessToken);
    setConnSaved(true);
    onReconnectBackend();
    setTimeout(() => setConnSaved(false), 2500);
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
        smtpHost,
        smtpPort,
        smtpUser,
        ...(smtpPass ? { smtpPass } : {}),
        smtpFrom,
      });
      setGeminiApiKey('');
      setSmtpPass('');
      onUpdated(updated.settings);
      setSavedNotice('הגדרות השרת נשמרו והמתזמן עודכן!');
    } catch (err) {
      setErrNotice(err instanceof Error ? err.message : 'שגיאה בשמירת ההגדרות');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <h1 style={{ margin: 0, fontSize: '1.5rem' }}>הגדרות וחיבור לענן הפרטי (Self-Hosted)</h1>

      {/* GitHub Pages -> Private Backend Connection */}
      <section className="card">
        <h2 className="card-title">
          <Cloud size={18} style={{ verticalAlign: 'text-bottom', marginInlineEnd: '0.4rem' }} />
          חיבור לשרת הפרטי שלך (מיועד ל-GitHub Pages)
        </h2>
        <p className="hint">
          כאשר הממשק מתארח ב-GitHub Pages, הזן כאן את כתובת השרת הפרטי שלך (למשל כתובת Render / Fly.io או <code>http://localhost:3001</code>). הפרטים נשמרים בדפדפן שלך בלבד.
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
              placeholder="השאר ריק בפיתוח מקומי או הזן https://my-jobpulse.onrender.com"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>

          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="access-token">מפתח גישה אישי (אופציונלי — X-Access-Token)</label>
            <input
              id="access-token"
              type="password"
              className="input"
              value={accessToken}
              onChange={(e) => setAccessToken(e.target.value)}
              placeholder="אם הגדרת BACKEND_ACCESS_TOKEN בשרת"
            />
          </div>

          <button type="submit" className="btn btn-primary">
            <Save size={16} />
            שמור חיבור והתחבר
          </button>
        </form>

        {connSaved && (
          <div role="status" className="chip chip-good" style={{ marginTop: '0.75rem' }}>
            <CheckCircle2 size={15} />
            חיבור השרת עודכן!
          </div>
        )}
      </section>

      {/* AI, Crawler & Apply Mode Settings */}
      <section className="card">
        <h2 className="card-title">
          <KeyRound size={18} style={{ verticalAlign: 'text-bottom', marginInlineEnd: '0.4rem' }} />
          מנוע Gemini AI, תדירות סריקה ואוטומציית הגשה
        </h2>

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
              <label htmlFor="gemini-model">מודל Gemini</label>
              <select id="gemini-model" className="select" value={geminiModel} onChange={(e) => setGeminiModel(e.target.value)}>
                <option value="gemini-2.5-flash">gemini-2.5-flash (מומלץ ומהיר)</option>
                <option value="gemini-2.5-pro">gemini-2.5-pro (עמוק)</option>
                <option value="gemini-2.0-flash">gemini-2.0-flash</option>
              </select>
            </div>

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
          </div>

          <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', marginBlock: '0.6rem 1.1rem' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={crawlerEnabled}
                onChange={(e) => setCrawlerEnabled(e.target.checked)}
              />
              <span>סורק רקע רציף פעיל</span>
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeRemoteGlobal}
                onChange={(e) => setIncludeRemoteGlobal(e.target.checked)}
              />
              <span>כלול משרות Remote בינלאומיות / EMEA</span>
            </label>
          </div>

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

          <button type="submit" className="btn btn-primary" disabled={saving}>
            <Save size={16} />
            {saving ? 'שומר...' : 'שמור הגדרות שרת'}
          </button>

          {savedNotice && (
            <div role="status" className="chip chip-good" style={{ marginInlineStart: '0.75rem' }}>
              {savedNotice}
            </div>
          )}
          {errNotice && (
            <div role="alert" style={{ marginTop: '0.6rem', color: 'var(--danger)' }}>
              {errNotice}
            </div>
          )}
        </form>
      </section>
    </div>
  );
}
