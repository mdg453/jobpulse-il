import { useMemo, useState } from 'react';
import { Check, Clock, ExternalLink, FileText, MapPin, Rocket, Search, Sparkles, XCircle } from 'lucide-react';
import type { JobPosting, UserDecision } from '../../../shared/types';

interface JobFeedProps {
  jobs: JobPosting[];
  hasProfile: boolean;
  onGoToProfile: () => void;
  onDecision: (jobId: string, decision: UserDecision) => void;
  onApplyBatch: (jobIds: string[]) => void;
  onPreparePack: (jobId: string) => void;
  onOpenDetail: (jobId: string) => void;
  onRescoreAll: () => void;
  rescoring: boolean;
  hoursFilter: number;
  onHoursFilterChange: (hours: number) => void;
  minScore: number;
  onMinScoreChange: (score: number) => void;
}

function formatRelativeHebrew(iso: string, isExact: boolean): string {
  const diffMin = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (diffMin < 60) return `לפני ${diffMin} דק'`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return `${isExact ? 'פורסם' : 'אותרה'} לפני ${diffHours} שעות`;
  const days = Math.round(diffHours / 24);
  return `לפני ${days} ימים`;
}

function workModelLabel(wm: JobPosting['workModel']): string {
  switch (wm) {
    case 'hybrid':
      return 'היברידי';
    case 'remote':
      return 'מרחוק';
    case 'onsite':
      return 'משרד';
    default:
      return 'לא צוין';
  }
}

export function JobFeed({
  jobs,
  hasProfile,
  onGoToProfile,
  onDecision,
  onApplyBatch,
  onPreparePack,
  onOpenDetail,
  onRescoreAll,
  rescoring,
  hoursFilter,
  onHoursFilterChange,
  minScore,
  onMinScoreChange,
}: JobFeedProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [decisionTab, setDecisionTab] = useState<UserDecision | 'all'>('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [atsFilter, setAtsFilter] = useState('all');

  const matchingWithoutScore = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return jobs.filter((j) => {
      if (decisionTab !== 'all' && j.userDecision !== decisionTab) return false;
      if (atsFilter !== 'all' && j.atsType !== atsFilter) return false;
      if (q) {
        const hay = `${j.title} ${j.company} ${j.location} ${j.hebrewSummary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [jobs, decisionTab, atsFilter, searchQuery]);

  const filtered = useMemo(
    () => matchingWithoutScore.filter((j) => j.matchScore >= minScore),
    [matchingWithoutScore, minScore],
  );

  const hiddenByScoreCount = matchingWithoutScore.length - filtered.length;
  const lowScoreCount = useMemo(
    () => matchingWithoutScore.filter((j) => j.matchScore < 40).length,
    [matchingWithoutScore],
  );

  function toggleChecked(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function selectAllVisible() {
    setSelectedIds(filtered.map((j) => j.id));
  }

  function clearSelected() {
    setSelectedIds([]);
  }

  function handleApplySelected() {
    if (selectedIds.length === 0) return;
    onApplyBatch(selectedIds);
    setSelectedIds([]);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
      {!hasProfile && (
        <div
          className="card"
          style={{
            borderColor: 'var(--brand)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '1rem',
          }}
        >
          <div>
            <h1 className="card-title" style={{ margin: 0 }}>
              ברוך הבא לג'וב-פולס IL!
            </h1>
            <p style={{ margin: '0.25rem 0 0 0', color: 'var(--text-muted)' }}>
              כדי שנתחיל לסרוק בלייב משרות מה-24 שעות האחרונות ולסמן בדיוק מה מתאים לך — העלה קורות חיים וענה על השאלות החסרות.
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={onGoToProfile}>
            <Sparkles size={16} />
            העלה קורות חיים והתחל אפיון
          </button>
        </div>
      )}

      {/* Search & Filters */}
      <section className="card">
        <search>
          <form
            onSubmit={(e) => e.preventDefault()}
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.75rem', alignItems: 'end' }}
          >
            <div className="field" style={{ margin: 0 }}>
              <label htmlFor="job-search">חיפוש חופשי</label>
              <div style={{ position: 'relative' }}>
                <input
                  id="job-search"
                  type="search"
                  className="input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="תפקיד, חברה, טכנולוגיה..."
                  autoCorrect="off"
                  spellCheck={false}
                />
              </div>
            </div>

            <div className="field" style={{ margin: 0 }}>
              <label htmlFor="hours-select">חלון זמן</label>
              <select
                id="hours-select"
                className="select"
                value={hoursFilter}
                onChange={(e) => onHoursFilterChange(Number(e.target.value))}
              >
                <option value={24}>24 שעות אחרונות (לייב)</option>
                <option value={48}>48 שעות אחרונות</option>
                <option value={168}>שבוע אחרון</option>
              </select>
            </div>

            <div className="field" style={{ margin: 0 }}>
              <label htmlFor="ats-select">מקור / מערכת</label>
              <select id="ats-select" className="select" value={atsFilter} onChange={(e) => setAtsFilter(e.target.value)}>
                <option value="all">כל המקורות</option>
                <option value="greenhouse">Greenhouse</option>
                <option value="lever">Lever</option>
                <option value="ashby">Ashby</option>
                <option value="workable">Workable</option>
                <option value="comeet">Comeet</option>
                <option value="workday">Workday</option>
                <option value="smartrecruiters">SmartRecruiters</option>
                <option value="amazon_jobs">Amazon</option>
                <option value="microsoft_careers">Microsoft</option>
                <option value="linkedin">LinkedIn</option>
                <option value="drushim">Drushim</option>
                <option value="alljobs">AllJobs</option>
                <option value="jobmaster">JobMaster</option>
                <option value="shatil">שתיל (Shatil)</option>
                <option value="jobnet">JobNet</option>
                <option value="gov_il">ממשלתי / שירות המדינה</option>
                <option value="secret_tel_aviv">Secret Tel Aviv</option>
                <option value="remotive">Remotive</option>
              </select>
            </div>

            <div className="field" style={{ margin: 0 }}>
              <label htmlFor="min-score-range">התאמה מינימלית: {minScore}%</label>
              <input
                id="min-score-range"
                type="range"
                min={0}
                max={90}
                step={5}
                value={minScore}
                onChange={(e) => onMinScoreChange(Number(e.target.value))}
              />
            </div>
          </form>
        </search>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginTop: '1rem', paddingTop: '0.85rem', borderTop: '1px solid var(--border-color)' }}>
          <div className="chips-row" role="tablist" aria-label="סטטוס החלטת משרות">
            {(
              [
                ['pending', 'ממתינות לוי שלך'],
                ['approved', 'אושרו להגשה'],
                ['rejected', 'נדחו'],
                ['all', 'הכל'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={decisionTab === key}
                className="chip-btn"
                aria-pressed={decisionTab === key}
                onClick={() => setDecisionTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {filtered.length > 0 && (
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              {hasProfile && (
                <button type="button" className="btn btn-sm" onClick={onRescoreAll} disabled={rescoring}>
                  <Sparkles size={14} />
                  {rescoring ? 'מנתח מחדש עם AI...' : 'נתח מחדש עם AI'}
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={selectAllVisible}>
                סמן הכל ({filtered.length})
              </button>
              {selectedIds.length > 0 && (
                <button type="button" className="btn btn-sm" onClick={clearSelected}>
                  נקה בחירה
                </button>
              )}
            </div>
          )}
        </div>

        {(hiddenByScoreCount > 0 || (minScore === 0 && lowScoreCount > 0)) && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.6rem',
              marginTop: '0.75rem',
              paddingTop: '0.65rem',
              borderTop: '1px dashed var(--border-color)',
            }}
          >
            <span className="hint">
              {hiddenByScoreCount > 0
                ? `מוצגות ${filtered.length} משרות תואמות (${hiddenByScoreCount} משרות נוספות עם התאמה נמוכה מ-${minScore}% מוסתרות)`
                : `מוצגות כל ${filtered.length} המשרות כולל ציוני התאמה נמוכים`}
            </span>
            {hiddenByScoreCount > 0 ? (
              <button type="button" className="btn btn-sm" onClick={() => onMinScoreChange(0)}>
                הצג את כל המשרות (0%)
              </button>
            ) : (
              <button type="button" className="btn btn-sm" onClick={() => onMinScoreChange(40)}>
                סנן ל-40%+
              </button>
            )}
          </div>
        )}
      </section>

      {/* Jobs List */}
      {filtered.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: '2.5rem 1rem' }}>
          <Search size={34} style={{ color: 'var(--text-muted)', marginBottom: '0.5rem' }} />
          <h2 className="card-title">לא נמצאו משרות בסינון הנוכחי</h2>
          <p className="hint" style={{ maxWidth: '460px', marginInline: 'auto' }}>
            לחץ על "סרוק עכשיו (24 שעות)" בראש המסך כדי למשוך משרות טריות מ-40+ חברות ישראליות, לינקדאין ולוחות דרושים.
          </p>
        </div>
      ) : (
        <div className="jobs-grid">
          {filtered.map((job) => {
            const isChecked = selectedIds.includes(job.id);
            const scoreClass = job.matchScore >= 75 ? 'score-high' : job.matchScore >= 55 ? 'score-mid' : 'score-low';
            return (
              <article key={job.id} className={`job-card ${isChecked ? 'selected' : ''}`}>
                <div className="check-col">
                  <input
                    id={`chk-${job.id}`}
                    type="checkbox"
                    className="job-checkbox"
                    checked={isChecked}
                    onChange={() => toggleChecked(job.id)}
                    aria-label={`סמן את ${job.title} ב-${job.company} להגשה`}
                  />
                  <label htmlFor={`chk-${job.id}`} className="hint" style={{ fontSize: '0.75rem', cursor: 'pointer' }}>
                    {isChecked ? 'מסומן' : 'וי להגשה'}
                  </label>
                </div>

                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem', marginBottom: '0.35rem' }}>
                    <h2 style={{ margin: 0, fontSize: '1.15rem' }}>{job.title}</h2>
                    <span className="chip chip-info">{job.company}</span>
                    <span className="chip">{workModelLabel(job.workModel)}</span>
                    <span className="chip">
                      <Clock size={13} />
                      {formatRelativeHebrew(job.publishedAt, job.isExactTimestamp)}
                    </span>
                  </div>

                  <div className="hint" style={{ display: 'flex', gap: '0.85rem', flexWrap: 'wrap', marginBottom: '0.6rem' }}>
                    <span>
                      <MapPin size={13} style={{ verticalAlign: 'text-bottom' }} /> {job.location}
                    </span>
                    <span>מקור: {job.source}</span>
                  </div>

                  <p style={{ margin: '0 0 0.65rem 0', fontSize: '0.96rem' }}>{job.hebrewSummary}</p>

                  <div className="chips-row" style={{ marginBottom: '0.75rem' }}>
                    {job.whyItFits.slice(0, 2).map((w, i) => (
                      <span key={`fit-${i}`} className="chip chip-good">
                        <Check size={13} />
                        {w}
                      </span>
                    ))}
                    {job.gapsOrWatchouts.slice(0, 1).map((g, i) => (
                      <span key={`gap-${i}`} className="chip chip-warn">
                        {g}
                      </span>
                    ))}
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => onApplyBatch([job.id])}>
                      <Rocket size={14} />
                      אשר והגש עכשיו
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => onOpenDetail(job.id)}>
                      <FileText size={14} />
                      חבילת הגשה ופרטים
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onPreparePack(job.id)}
                      title="הכן קורות חיים מותאמים ומכתב מקדים"
                    >
                      התאם קו"ח
                    </button>
                    <a href={job.url} target="_blank" rel="noreferrer" className="btn btn-sm">
                      <ExternalLink size={14} />
                      מקור
                    </a>
                    {job.userDecision !== 'rejected' && (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => onDecision(job.id, 'rejected')}
                      >
                        <XCircle size={14} />
                        לא רלוונטי
                      </button>
                    )}
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.35rem' }}>
                  <div className={`score-badge ${scoreClass}`} aria-label={`ציון התאמה ${job.matchScore} אחוז`}>
                    {job.matchScore}%
                  </div>
                  <span className="hint" style={{ fontSize: '0.74rem' }}>
                    התאמה
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Sticky Selection Action Bar */}
      {selectedIds.length > 0 && (
        <div className="sticky-action-bar" role="region" aria-label="פעולות למשרות מסומנות">
          <div>
            <strong>סומנו {selectedIds.length} משרות ב-וי להגשה</strong>
            <div className="hint">המערכת תתאים קורות חיים ל-PDF, תנסח מכתב מקדים ותגיש אוטומטית היכן שאפשר.</div>
          </div>
          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
            <button type="button" className="btn" onClick={clearSelected}>
              בטל בחירה
            </button>
            <button type="button" className="btn btn-primary" onClick={handleApplySelected}>
              <Rocket size={16} />
              הגש מועמדות ל-{selectedIds.length} המשרות המסומנות
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
