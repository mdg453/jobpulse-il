import { CheckCircle2, Download, ExternalLink, FileText, RefreshCw, Trash2 } from 'lucide-react';
import { buildApiUrl, getAccessToken, getCurrentModeSync, openTailoredCvPreview } from '../api/client';
import type { JobPosting } from '../../../shared/types';

interface ApplicationsTrackerProps {
  jobs: JobPosting[];
  onOpenDetail: (jobId: string) => void;
  onMarkSubmitted: (jobId: string) => void;
  onRetryApply: (jobId: string) => void;
  onRemoveFromTracker: (jobId: string) => void;
  onClearTracker: (jobIds: string[]) => void;
}

const STATUS_LABELS: Record<JobPosting['applicationStatus'], { text: string; cls: string }> = {
  none: { text: 'טרם הוגש', cls: 'chip' },
  queued: { text: 'בתור להגשה', cls: 'chip chip-info' },
  tailoring: { text: 'מתאים קו"ח ויוצר PDF...', cls: 'chip chip-info' },
  applying: { text: 'ממלא טופס הגשה...', cls: 'chip chip-info' },
  submitted: { text: 'הוגש בהצלחה', cls: 'chip chip-good' },
  ready_for_manual_submit: { text: 'מוכן לשליחה ידנית בלחיצה', cls: 'chip chip-warn' },
  needs_human_action: { text: 'נדרשת השלמה ידנית (CAPTCHA / כניסה)', cls: 'chip chip-warn' },
  failed: { text: 'שגיאה — זמין לניסיון חוזר', cls: 'chip chip-warn' },
};

export function ApplicationsTracker({
  jobs,
  onOpenDetail,
  onMarkSubmitted,
  onRetryApply,
  onRemoveFromTracker,
  onClearTracker,
}: ApplicationsTrackerProps) {
  const approvedJobs = jobs.filter((j) => j.userDecision === 'approved' || j.applicationStatus !== 'none');
  const token = getAccessToken();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
        <h1 style={{ margin: 0, fontSize: '1.5rem' }}>מעקב הגשות וחבילות מותאמות</h1>
        {approvedJobs.length > 0 && (
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={() => onClearTracker(approvedJobs.map((j) => j.id))}
          >
            <Trash2 size={14} />
            הסר הכל מהמעקב ({approvedJobs.length})
          </button>
        )}
      </div>

      {approvedJobs.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: '2.2rem 1rem' }}>
          <h2 className="card-title">עדיין לא אושרו משרות להגשה</h2>
          <p className="hint">סמן וי ליד משרות שמעניינות אותך בלשונית המשרות ולחץ על "הגש מועמדות".</p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          {approvedJobs.map((job) => {
            const st = STATUS_LABELS[job.applicationStatus];
            const isBackend = getCurrentModeSync() === 'backend';
            const screenshotUrl = buildApiUrl(
              `/api/jobs/${encodeURIComponent(job.id)}/screenshot${token ? `?token=${encodeURIComponent(token)}` : ''}`,
            );

            return (
              <article key={job.id} className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', flexWrap: 'wrap', gap: '0.75rem' }}>
                  <div>
                    <h2 style={{ margin: 0, fontSize: '1.12rem' }}>
                      {job.title} — {job.company}
                    </h2>
                    <div className="hint">
                      {job.location} • {job.source} • ציון התאמה {job.matchScore}%
                    </div>
                  </div>
                  <span className={st.cls}>{st.text}</span>
                </div>

                {job.applicationLog && (
                  <p style={{ margin: '0.7rem 0', padding: '0.65rem 0.85rem', borderRadius: '8px', background: 'var(--bg-elevated)', fontSize: '0.92rem' }}>
                    {job.applicationLog}
                  </p>
                )}

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.6rem' }}>
                  <button type="button" className="btn btn-sm" onClick={() => onOpenDetail(job.id)}>
                    <FileText size={14} />
                    צפה בחבילת הגשה (מכתב + תשובות)
                  </button>

                  {job.hasPack && (
                    <button type="button" className="btn btn-sm" onClick={() => openTailoredCvPreview(job.id)}>
                      <Download size={14} />
                      הורד / הדפס קו"ח מותאמים
                    </button>
                  )}

                  <a href={job.applyUrl || job.url} target="_blank" rel="noreferrer" className="btn btn-primary btn-sm">
                    <ExternalLink size={14} />
                    פתח טופס הגשה
                  </a>

                  {job.applicationStatus !== 'submitted' && (
                    <button type="button" className="btn btn-sm" onClick={() => onMarkSubmitted(job.id)}>
                      <CheckCircle2 size={14} />
                      סמן כהוגש ידנית
                    </button>
                  )}

                  <button type="button" className="btn btn-sm" onClick={() => onRetryApply(job.id)}>
                    <RefreshCw size={14} />
                    נסה הגשה שוב
                  </button>

                  {isBackend && job.applicationStatus !== 'none' && job.hasPack && (
                    <a href={screenshotUrl} target="_blank" rel="noreferrer" className="btn btn-sm">
                      צילום מצב
                    </a>
                  )}

                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => onRemoveFromTracker(job.id)}
                  >
                    <Trash2 size={14} />
                    הסר ממעקב
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
