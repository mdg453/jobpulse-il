import { useState } from 'react';
import { Plus, Radar, Trash2 } from 'lucide-react';
import { api } from '../api/client';
import type { AtsType, CompanySource, CrawlRun } from '../../../shared/types';

interface SourcesAndCrawlerProps {
  sources: CompanySource[];
  runs: CrawlRun[];
  onRefresh: () => void;
  onTriggerCrawl: () => void;
  crawlerRunning: boolean;
}

export function SourcesAndCrawler({
  sources,
  runs,
  onRefresh,
  onTriggerCrawl,
  crawlerRunning,
}: SourcesAndCrawlerProps) {
  const [name, setName] = useState('');
  const [atsType, setAtsType] = useState<AtsType>('greenhouse');
  const [identifier, setIdentifier] = useState('');
  const [url, setUrl] = useState('');
  const [adding, setAdding] = useState(false);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !identifier.trim()) return;
    setAdding(true);
    try {
      await api.addSource({ name, atsType, identifier, url: url || undefined });
      setName('');
      setIdentifier('');
      setUrl('');
      onRefresh();
    } finally {
      setAdding(false);
    }
  }

  async function handleToggle(s: CompanySource) {
    await api.toggleSource(s.id, !s.enabled);
    onRefresh();
  }

  async function handleDelete(id: string) {
    await api.deleteSource(id);
    onRefresh();
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
        <h1 style={{ margin: 0, fontSize: '1.5rem' }}>מקורות סריקה (חברות הייטק, ATS ולוחות)</h1>
        <button type="button" className="btn btn-primary" onClick={onTriggerCrawl} disabled={crawlerRunning}>
          <Radar size={16} />
          {crawlerRunning ? 'סורק כעת...' : 'הרץ סריקה מלאה כעת'}
        </button>
      </div>

      {/* Add Custom Source */}
      <section className="card">
        <h2 className="card-title">הוספת חברה או עמוד קריירה מותאם אישית</h2>
        <form
          onSubmit={handleAdd}
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem', alignItems: 'end' }}
        >
          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="src-name">שם החברה</label>
            <input
              id="src-name"
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="למשל: Check Point"
              required
            />
          </div>

          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="src-ats">סוג מערכת גיוס (ATS)</label>
            <select id="src-ats" className="select" value={atsType} onChange={(e) => setAtsType(e.target.value as AtsType)}>
              <option value="greenhouse">Greenhouse</option>
              <option value="lever">Lever</option>
              <option value="ashby">Ashby</option>
              <option value="workable">Workable</option>
              <option value="comeet">Comeet (uid:token או URL)</option>
              <option value="custom_url">עמוד קריירה כללי (URL)</option>
            </select>
          </div>

          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="src-id">מזהה חברה (Slug) או URL</label>
            <input
              id="src-id"
              className="input"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="למשל: wix או כתובת אתר"
              required
              autoCorrect="off"
              spellCheck={false}
            />
          </div>

          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="src-url">קישור מלא (אופציונלי)</label>
            <input
              id="src-url"
              className="input"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://..."
              autoCorrect="off"
              spellCheck={false}
            />
          </div>

          <button type="submit" className="btn btn-primary" disabled={adding}>
            <Plus size={16} />
            הוסף מקור
          </button>
        </form>
      </section>

      {/* Sources List */}
      <section className="card">
        <h2 className="card-title">מקורות פעילים ({sources.filter((s) => s.enabled).length} / {sources.length})</h2>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.92rem' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-color)', textAlign: 'start' }}>
                <th scope="col" style={{ padding: '0.6rem' }}>פעיל</th>
                <th scope="col" style={{ padding: '0.6rem' }}>חברה / לוח</th>
                <th scope="col" style={{ padding: '0.6rem' }}>מערכת</th>
                <th scope="col" style={{ padding: '0.6rem' }}>סטטוס אחרון</th>
                <th scope="col" style={{ padding: '0.6rem' }}>משרות ב-24ש'</th>
                <th scope="col" style={{ padding: '0.6rem' }}>פעולות</th>
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => (
                <tr key={s.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                  <td style={{ padding: '0.55rem' }}>
                    <input
                      type="checkbox"
                      checked={s.enabled}
                      onChange={() => void handleToggle(s)}
                      aria-label={`הפעל או השבת את ${s.name}`}
                    />
                  </td>
                  <td style={{ padding: '0.55rem', fontWeight: 600 }}>
                    <a href={s.url} target="_blank" rel="noreferrer" style={{ color: 'inherit' }}>
                      {s.name}
                    </a>
                  </td>
                  <td style={{ padding: '0.55rem' }}>
                    <span className="chip">{s.atsType}</span>
                  </td>
                  <td style={{ padding: '0.55rem' }}>
                    <span className={s.lastStatus === 'ok' ? 'chip chip-good' : s.lastStatus === 'error' ? 'chip chip-warn' : 'chip'}>
                      {s.lastStatus || 'idle'}
                    </span>
                    {s.lastError && (
                      <div className="hint" style={{ fontSize: '0.75rem' }}>
                        {s.lastError}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '0.55rem' }}>{s.lastCount}</td>
                  <td style={{ padding: '0.55rem' }}>
                    {s.id.startsWith('custom-') && (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => void handleDelete(s.id)}
                        aria-label={`מחק את ${s.name}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Crawl History */}
      <section className="card">
        <h2 className="card-title">יומן סריקות אחרונות</h2>
        {runs.length === 0 ? (
          <p className="hint">עדיין לא בוצעו סריקות.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
            {runs.map((r) => (
              <div
                key={r.id}
                style={{
                  padding: '0.75rem',
                  borderRadius: '8px',
                  background: 'var(--bg-elevated)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '0.5rem',
                }}
              >
                <div>
                  <strong>{new Date(r.startedAt).toLocaleString('he-IL')}</strong>
                  <span className="hint" style={{ marginInlineStart: '0.6rem' }}>
                    סטטוס: {r.status}
                  </span>
                </div>
                <div className="chips-row">
                  <span className="chip">נסרקו סה"כ: {r.totalFetched}</span>
                  <span className="chip chip-info">פורסמו ב-24ש': {r.within24hCount}</span>
                  <span className="chip chip-good">הותאמו לפרופיל: {r.matchedCount}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
