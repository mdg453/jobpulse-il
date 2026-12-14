import { useRef, useState } from 'react';
import { Bot, CheckCircle2, FileUp, RotateCcw, Send, Sparkles } from 'lucide-react';
import { api } from '../api/client';
import type { CandidateProfile, ChatMessage, ClarifyingQuestion } from '../../../shared/types';

interface ProfileAndInterviewProps {
  profile: CandidateProfile | null;
  questions: ClarifyingQuestion[];
  chat: ChatMessage[];
  onUpdated: (data: {
    profile?: CandidateProfile;
    questions?: ClarifyingQuestion[];
    chat?: ChatMessage[];
  }) => void;
  onCvReplaced: (data: {
    profile: CandidateProfile;
    questions: ClarifyingQuestion[];
    chat: ChatMessage[];
    crawlStarted?: boolean;
  }) => void;
  onResetHistory: () => Promise<void>;
  onStartScan: () => void;
}

export function ProfileAndInterview({
  profile,
  questions,
  chat,
  onUpdated,
  onCvReplaced,
  onResetHistory,
  onStartScan,
}: ProfileAndInterviewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [resettingHistory, setResettingHistory] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [draftAnswers, setDraftAnswers] = useState<Record<string, string>>({});
  const [savingAnswers, setSavingAnswers] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);

  async function handleFile(file: File) {
    setUploading(true);
    setUploadProgress('קורא את קובץ קורות החיים...');
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await api.uploadCv(file, (msg) => setUploadProgress(msg));
      setDraftAnswers({});
      onCvReplaced({
        profile: res.profile,
        questions: res.questions,
        chat: res.chat,
        crawlStarted: res.crawlStarted,
      });
      setStatusMsg(
        res.usedFallback
          ? 'קורות החיים החדשים נקלטו, היסטוריית המשרות הקודמת אופסה והסריקה החדשה התחילה! (להסקת שאלות חכמה במיוחד מומלץ לחבר מפתח Gemini בהגדרות).'
          : 'קורות החיים החדשים נותחו, היסטוריית המשרות וההגשות הקודמת אופסה, וסריקה חדשה בהתאמה לקו"ח החדשים התחילה!',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'שגיאה בהעלאת קורות החיים');
    } finally {
      setUploading(false);
      setUploadProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleResetClick() {
    setResettingHistory(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await onResetHistory();
      setStatusMsg('ההיסטוריה אופסה, מילות החיפוש עודכנו לקו"ח הפעילים והסריקה החדשה יצאה לדרך!');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'שגיאה באיפוס ההיסטוריה');
    } finally {
      setResettingHistory(false);
    }
  }

  function getAnswerValue(q: ClarifyingQuestion): string {
    return draftAnswers[q.id] ?? q.answer ?? '';
  }

  function toggleSuggestedOption(q: ClarifyingQuestion, opt: string) {
    const current = getAnswerValue(q);
    if (q.inputType === 'multiselect') {
      const parts = current
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const exists = parts.includes(opt);
      const next = exists ? parts.filter((p) => p !== opt) : [...parts, opt];
      setDraftAnswers((prev) => ({ ...prev, [q.id]: next.join(', ') }));
    } else {
      setDraftAnswers((prev) => ({ ...prev, [q.id]: opt }));
    }
  }

  async function handleSaveAllAnswers(e: React.FormEvent) {
    e.preventDefault();
    const payload: Record<string, string> = {};
    for (const q of questions) {
      const val = getAnswerValue(q).trim();
      if (val) payload[q.id] = val;
    }
    if (Object.keys(payload).length === 0) return;
    setSavingAnswers(true);
    setErrorMsg(null);
    try {
      const res = await api.bulkAnswerQuestions(payload);
      onUpdated({ profile: res.profile, questions: res.questions });
      setStatusMsg('התשובות נשמרו ועודכנו בפרופיל ההתאמה! אפשר להריץ סריקה עכשיו.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'שגיאה בשמירת התשובות');
    } finally {
      setSavingAnswers(false);
    }
  }

  async function handleChatSubmit(e: React.FormEvent) {
    e.preventDefault();
    const msg = chatInput.trim();
    if (!msg || sendingChat) return;
    setSendingChat(true);
    setChatInput('');
    try {
      const res = await api.sendChat(msg);
      onUpdated({ profile: res.profile, chat: res.chat });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'שגיאה בשליחת ההודעה');
    } finally {
      setSendingChat(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <h1 style={{ margin: 0, fontSize: '1.5rem' }}>פרופיל קורות חיים ושאלון התאמה חכם</h1>

      {/* Upload Section */}
      <section className="card">
        <h2 className="card-title">1. העלאת קורות חיים (PDF כולל סרוק/Canva, DOCX, TXT או תמונה)</h2>
        <div
          className={`dropzone ${dragActive ? 'active' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            if (!uploading) setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            if (uploading) return;
            const f = e.dataTransfer.files?.[0];
            if (f) void handleFile(f);
          }}
          onClick={() => {
            if (!uploading) fileInputRef.current?.click();
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (!uploading && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,.txt,.md,.png,.jpg,.jpeg,.webp"
            className="visually-hidden"
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f && !uploading) void handleFile(f);
            }}
          />
          <FileUp size={32} style={{ color: 'var(--brand)', marginBottom: '0.5rem' }} />
          <div style={{ fontWeight: 700, fontSize: '1.05rem' }}>
            {uploading
              ? uploadProgress || 'מנתח את קורות החיים ומאתר פרטים חסרים...'
              : profile
                ? `קובץ פעיל: ${profile.cvFilename} (לחץ להחלפה)`
                : 'גרור לכאן קובץ קורות חיים או לחץ לבחירה'}
          </div>
          <div className="hint">תומך בעברית ובאנגלית (כולל OCR אוטומטי ל-PDF סרוק/Canva) • המידע נשמר רק אצלך</div>
        </div>

        {statusMsg && (
          <div role="status" className="chip chip-good" style={{ marginTop: '0.85rem', padding: '0.6rem 0.9rem', borderRadius: '8px' }}>
            <CheckCircle2 size={16} />
            <span>{statusMsg}</span>
          </div>
        )}
        {errorMsg && (
          <div role="alert" style={{ marginTop: '0.85rem', color: 'var(--danger)', fontWeight: 600 }}>
            {errorMsg}
          </div>
        )}
      </section>

      {profile && (
        <>
          {/* Parsed Profile Summary */}
          <section className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.75rem' }}>
              <h2 className="card-title" style={{ marginBottom: 0 }}>
                2. מה שהמערכת קלטה מקורות החיים
              </h2>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleResetClick()}
                disabled={resettingHistory || uploading}
              >
                <RotateCcw size={15} />
                {resettingHistory ? 'מאפס וסורק...' : 'אפס היסטוריה וסרוק מחדש'}
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.8rem', marginBottom: '0.85rem' }}>
              <div>
                <div className="hint">שם מלא</div>
                <strong>{profile.fullName || 'לא זוהה'}</strong>
              </div>
              <div>
                <div className="hint">תפקיד נוכחי / מוערך</div>
                <strong>{profile.currentTitle || 'לא זוהה'}</strong>
              </div>
              <div>
                <div className="hint">אימייל וטלפון</div>
                <strong>{[profile.email, profile.phone].filter(Boolean).join(' • ') || 'חסר'}</strong>
              </div>
              <div>
                <div className="hint">שכר / מודל / אזור</div>
                <strong>
                  {[
                    profile.preferences.salaryMinNis ? `${profile.preferences.salaryMinNis.toLocaleString()}₪+` : '',
                    profile.preferences.workModels.join('/'),
                    profile.preferences.locations.join(', '),
                  ]
                    .filter(Boolean)
                    .join(' • ') || 'ממתין לשאלון'}
                </strong>
              </div>
            </div>
            {profile.skills.length > 0 && (
              <div className="chips-row" style={{ marginBottom: '0.65rem' }}>
                {profile.skills.slice(0, 22).map((s) => (
                  <span key={s} className="chip">
                    {s}
                  </span>
                ))}
              </div>
            )}
            {((profile.preferences.searchQueriesHe?.length || 0) > 0 ||
              (profile.preferences.searchQueriesEn?.length || 0) > 0 ||
              profile.preferences.targetRoles.length > 0) && (
              <div>
                <div className="hint" style={{ marginBottom: '0.35rem' }}>
                  מונחי חיפוש פעילים בסורק (עברית + אנגלית):
                </div>
                <div className="chips-row">
                  {Array.from(
                    new Set([
                      ...(profile.preferences.searchQueriesHe || []),
                      ...(profile.preferences.searchQueriesEn || []),
                      ...profile.preferences.targetRoles,
                    ]),
                  ).map((q) => (
                    <span key={q} className="chip chip-good">
                      {q}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Gap Questions */}
          <section className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.75rem' }}>
              <div>
                <h2 className="card-title" style={{ marginBottom: '0.2rem' }}>
                  3. שאלות על דברים שלא הופיעו בקורות החיים
                </h2>
                <p className="hint" style={{ margin: 0 }}>
                  התשובות יעזרו לסורק להחליט מהי משרה רלוונטית עבורך ולמלא טפסי הגשה אוטומטית.
                </p>
              </div>
              <button type="button" className="btn btn-primary" onClick={onStartScan}>
                <Sparkles size={16} />
                סרוק משרות תואמות עכשיו
              </button>
            </div>

            <form onSubmit={handleSaveAllAnswers}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
                {questions.map((q) => {
                  const val = getAnswerValue(q);
                  const selectedParts = val.split(',').map((s) => s.trim());
                  return (
                    <div
                      key={q.id}
                      style={{
                        padding: '1rem',
                        borderRadius: '10px',
                        border: '1px solid var(--border-color)',
                        background: 'var(--bg-elevated)',
                      }}
                    >
                      <label htmlFor={`q-${q.id}`} style={{ display: 'block', fontWeight: 700, marginBottom: '0.25rem' }}>
                        {q.questionHe}
                      </label>
                      {q.reasonHe && (
                        <div className="hint" style={{ marginBottom: '0.6rem' }}>
                          {q.reasonHe}
                        </div>
                      )}

                      {q.suggestedOptions.length > 0 && (
                        <div className="chips-row" style={{ marginBottom: '0.65rem' }}>
                          {q.suggestedOptions.map((opt) => {
                            const active =
                              q.inputType === 'multiselect' ? selectedParts.includes(opt) : val === opt;
                            return (
                              <button
                                key={opt}
                                type="button"
                                className="chip-btn"
                                aria-pressed={active}
                                onClick={() => toggleSuggestedOption(q, opt)}
                              >
                                {opt}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <input
                        id={`q-${q.id}`}
                        type="text"
                        className="input"
                        value={val}
                        onChange={(e) => setDraftAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                        placeholder="או הקלד תשובה חופשית..."
                      />
                    </div>
                  );
                })}
              </div>

              <div style={{ marginTop: '1rem', display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                <button type="submit" className="btn btn-primary" disabled={savingAnswers}>
                  {savingAnswers ? 'שומר...' : 'שמור תשובות ועדכן פרופיל'}
                </button>
              </div>
            </form>
          </section>

          {/* Refinement Chat */}
          <section className="card">
            <h2 className="card-title">
              <Bot size={18} style={{ verticalAlign: 'text-bottom', marginInlineEnd: '0.4rem' }} />
              4. שיחת אפיון פתוחה מול הסוכן
            </h2>
            <p className="hint">
              כתוב כאן כל העדפה אישית (למשל: "אל תציג משרות בחברות הימורים", "מעדיף סטארטאפ עד 200 עובדים", "מחפש רק משרות Full Stack עם Node ו-React").
            </p>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '0.65rem',
                maxHeight: '280px',
                overflowY: 'auto',
                padding: '0.75rem',
                background: 'var(--bg-elevated)',
                borderRadius: '10px',
                border: '1px solid var(--border-color)',
                marginBottom: '0.85rem',
              }}
            >
              {chat.map((m) => (
                <div
                  key={m.id}
                  style={{
                    alignSelf: m.role === 'user' ? 'flex-start' : 'flex-end',
                    maxWidth: '85%',
                    padding: '0.65rem 0.9rem',
                    borderRadius: '10px',
                    background:
                      m.role === 'user'
                        ? 'color-mix(in srgb, var(--brand) 16%, transparent)'
                        : 'var(--bg-surface)',
                    border: '1px solid var(--border-color)',
                  }}
                >
                  <div className="hint" style={{ fontSize: '0.74rem', marginBottom: '0.2rem' }}>
                    {m.role === 'user' ? 'אתה' : 'סוכן ההתאמה'}
                  </div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{m.content}</div>
                </div>
              ))}
            </div>

            <form onSubmit={handleChatSubmit} style={{ display: 'flex', gap: '0.6rem' }}>
              <label htmlFor="interview-chat-input" className="visually-hidden">
                הודעה לסוכן ההתאמה
              </label>
              <input
                id="interview-chat-input"
                type="text"
                className="input"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    // allow native form submit
                  }
                }}
                placeholder="הוסף הנחיה או קריטריון לסורק..."
              />
              <button type="submit" className="btn btn-primary" disabled={sendingChat || !chatInput.trim()}>
                <Send size={16} />
                שלח
              </button>
            </form>
          </section>
        </>
      )}
    </div>
  );
}
