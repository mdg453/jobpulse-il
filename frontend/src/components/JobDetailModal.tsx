import { useEffect, useRef, useState } from 'react';
import { Copy, Download, ExternalLink, Sparkles, X } from 'lucide-react';
import { api, buildApiUrl, getAccessToken } from '../api/client';
import type { ApplicationPack, JobPosting } from '../../../shared/types';

interface JobDetailModalProps {
  jobId: string | null;
  onClose: () => void;
  onApprovedAndApply: (jobId: string) => void;
}

export function JobDetailModal({ jobId, onClose, onApprovedAndApply }: JobDetailModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [job, setJob] = useState<JobPosting | null>(null);
  const [pack, setPack] = useState<ApplicationPack | null>(null);
  const [loading, setLoading] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (jobId) {
      if (!dialog.open) dialog.showModal();
      setLoading(true);
      api
        .getJobDetail(jobId)
        .then((res) => {
          setJob(res.job);
          setPack(res.pack);
        })
        .finally(() => setLoading(false));
    } else if (dialog.open) {
      dialog.close();
    }
  }, [jobId]);

  // Light-dismiss fallback for browsers without native closedby="any" (e.g., Safari)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  async function handlePreparePack() {
    if (!job) return;
    setPreparing(true);
    try {
      const res = await api.preparePack(job.id);
      setJob(res.job);
      setPack(res.pack);
    } finally {
      setPreparing(false);
    }
  }

  function copyText(key: string, text: string) {
    void navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  const token = getAccessToken();
  const pdfUrl = job
    ? buildApiUrl(`/api/jobs/${encodeURIComponent(job.id)}/tailored-cv.pdf${token ? `?token=${encodeURIComponent(token)}` : ''}`)
    : '';

  return (
    <dialog
      ref={dialogRef}
      className="job-dialog"
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="job-modal-title"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <div className="dialog-header">
        <div>
          <h1 id="job-modal-title" style={{ margin: 0, fontSize: '1.28rem' }}>
            {job ? `${job.title} — ${job.company}` : 'פרטי משרה וחבילת הגשה'}
          </h1>
          {job && (
            <div className="hint" style={{ marginTop: '0.2rem' }}>
              {job.location} • ציון התאמה {job.matchScore}% • {job.source}
            </div>
          )}
        </div>
        <button type="button" className="btn btn-sm" onClick={() => dialogRef.current?.close()} aria-label="סגור חלון">
          <X size={18} />
        </button>
      </div>

      <div className="dialog-body">
        {loading && <p>טוען פרטי משרה...</p>}
        {!loading && job && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
            <div style={{ padding: '0.9rem', borderRadius: '10px', background: 'var(--bg-elevated)', border: '1px solid var(--border-color)' }}>
              <strong>תקציר AI בעברית:</strong>
              <p style={{ margin: '0.35rem 0 0 0' }}>{job.hebrewSummary}</p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '0.85rem' }}>
              <div className="card" style={{ padding: '0.9rem' }}>
                <strong style={{ color: 'var(--success)' }}>למה זה מתאים לך</strong>
                <ul style={{ margin: '0.45rem 0 0 0', paddingInlineStart: '1.2rem' }}>
                  {job.whyItFits.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
              <div className="card" style={{ padding: '0.9rem' }}>
                <strong style={{ color: 'var(--warning)' }}>פערים או נקודות לתשומת לב</strong>
                <ul style={{ margin: '0.45rem 0 0 0', paddingInlineStart: '1.2rem' }}>
                  {job.gapsOrWatchouts.map((g, i) => (
                    <li key={i}>{g}</li>
                  ))}
                </ul>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  onApprovedAndApply(job.id);
                  dialogRef.current?.close();
                }}
              >
                <Sparkles size={16} />
                אשר והגש אוטומטית למשרה זו
              </button>

              <button type="button" className="btn" onClick={handlePreparePack} disabled={preparing}>
                <Sparkles size={16} />
                {preparing ? 'מכין חבילת הגשה מותאמת...' : pack ? 'רענן קו"ח מותאמים ומכתב מקדים' : 'הכן חבילת הגשה (CV + מכתב)'}
              </button>

              <a href={job.applyUrl || job.url} target="_blank" rel="noreferrer" className="btn">
                <ExternalLink size={16} />
                פתח עמוד משרה מקורי
              </a>
            </div>

            {pack && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem', borderTop: '1px solid var(--border-color)', paddingTop: '1rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <h2 style={{ margin: 0, fontSize: '1.1rem' }}>חבילת הגשה מותאמת למשרה</h2>
                  <a href={pdfUrl} target="_blank" rel="noreferrer" className="btn btn-primary btn-sm">
                    <Download size={15} />
                    הורד קו"ח מותאמים (PDF)
                  </a>
                </div>

                <div className="card" style={{ padding: '0.9rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
                    <strong>מכתב מקדים מותאם ({pack.coverLetterLang === 'he' ? 'עברית' : 'אנגלית'})</strong>
                    <button type="button" className="btn btn-sm" onClick={() => copyText('cover', pack.coverLetter)}>
                      <Copy size={14} />
                      {copiedKey === 'cover' ? 'הועתק!' : 'העתק'}
                    </button>
                  </div>
                  <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', margin: 0, direction: pack.coverLetterLang === 'he' ? 'rtl' : 'ltr' }}>
                    {pack.coverLetter}
                  </pre>
                </div>

                {pack.screeningAnswers.length > 0 && (
                  <div className="card" style={{ padding: '0.9rem' }}>
                    <strong>תשובות מוכנות לשאלות סינון</strong>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginTop: '0.5rem' }}>
                      {pack.screeningAnswers.map((qa, idx) => (
                        <div key={idx} style={{ padding: '0.6rem', borderRadius: '8px', background: 'var(--bg-elevated)' }}>
                          <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>{qa.question}</div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginTop: '0.25rem' }}>
                            <span>{qa.answer}</span>
                            <button type="button" className="btn btn-sm" onClick={() => copyText(`qa-${idx}`, qa.answer)}>
                              <Copy size={13} />
                              {copiedKey === `qa-${idx}` ? 'הועתק' : 'העתק'}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <details>
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>תיאור המשרה המלא (טקסט מקור)</summary>
              <div
                dir="auto"
                style={{
                  marginTop: '0.6rem',
                  whiteSpace: 'pre-wrap',
                  fontSize: '0.88rem',
                  color: 'var(--text-muted)',
                  padding: '0.75rem',
                  background: 'var(--bg-elevated)',
                  borderRadius: '8px',
                }}
              >
                {job.description}
              </div>
            </details>
          </div>
        )}
      </div>
    </dialog>
  );
}
