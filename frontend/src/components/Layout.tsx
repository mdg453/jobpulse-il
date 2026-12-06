import type { ReactNode } from 'react';
import { Briefcase, FileUser, Radar, Send, Settings, Sparkles } from 'lucide-react';
import { getCurrentModeSync } from '../api/client';

export type NavTab = 'jobs' | 'profile' | 'applications' | 'sources' | 'settings';

interface LayoutProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  pendingJobsCount: number;
  approvedCount: number;
  unansweredCount: number;
  crawlerRunning: boolean;
  crawlProgressText: string;
  sseConnected: boolean;
  lastCrawlAt: string | null;
  intervalMinutes: number;
  hoursFilter?: number;
  onTriggerCrawl: () => void;
  hasProfile: boolean;
  children: ReactNode;
}

export function Layout({
  activeTab,
  onSelectTab,
  pendingJobsCount,
  approvedCount,
  unansweredCount,
  crawlerRunning,
  crawlProgressText,
  sseConnected,
  lastCrawlAt,
  intervalMinutes,
  hoursFilter = 24,
  onTriggerCrawl,
  hasProfile,
  children,
}: LayoutProps) {
  const windowLabel = hoursFilter >= 168 ? 'שבוע אחרון' : `${hoursFilter} שעות`;
  const navItems: Array<{ id: NavTab; label: string; icon: ReactNode; badge?: number }> = [
    { id: 'jobs', label: 'משרות ב-24 שעות', icon: <Briefcase size={18} />, badge: pendingJobsCount },
    { id: 'profile', label: 'קו"ח ושאלון התאמה', icon: <FileUser size={18} />, badge: unansweredCount || undefined },
    { id: 'applications', label: 'מעקב הגשות', icon: <Send size={18} />, badge: approvedCount || undefined },
    { id: 'sources', label: 'מקורות וסורק חי', icon: <Radar size={18} /> },
    { id: 'settings', label: 'הגדרות וחיבור ענן', icon: <Settings size={18} /> },
  ];

  const formattedLastCrawl = lastCrawlAt
    ? new Date(lastCrawlAt).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })
    : 'טרם בוצעה סריקה';

  return (
    <div className="app-shell">
      <a href="#main-content" className="visually-hidden">
        דלג לתוכן הראשי
      </a>

      <aside className="sidebar">
        <div className="brand-box">
          <div className="brand-logo" aria-hidden="true">
            JP
          </div>
          <div>
            <p className="brand-title">ג'וב-פולס IL</p>
            <p className="brand-subtitle">סורק 24 שעות + הגשה חכמה</p>
          </div>
        </div>

        <nav aria-label="ניווט ראשי">
          <ul className="nav-list">
            {navItems.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="nav-btn"
                  aria-current={activeTab === item.id ? 'page' : undefined}
                  onClick={() => onSelectTab(item.id)}
                >
                  <span className="nav-btn-inner">
                    {item.icon}
                    <span>{item.label}</span>
                  </span>
                  {item.badge !== undefined && item.badge > 0 && <span className="badge-pill">{item.badge}</span>}
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <div style={{ marginTop: 'auto', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.35rem' }}>
            <Sparkles size={14} />
            <span>
              {getCurrentModeSync() === 'serverless'
                ? 'מצב GitHub Pages (ללא שרת)'
                : sseConnected
                  ? 'חיבור חי פעיל (SSE)'
                  : 'מתחבר לשרת...'}
            </span>
          </div>
          <div>סריקה אחרונה: {formattedLastCrawl}</div>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', flexWrap: 'wrap' }}>
            <span className="live-pulse" role="status" aria-live="polite">
              <span className="pulse-dot" aria-hidden="true" />
              {crawlerRunning
                ? crawlProgressText || 'מתבצעת סריקה כעת...'
                : getCurrentModeSync() === 'serverless'
                  ? 'GitHub Actions פעיל • סריקה כל שעה'
                  : `סורק אוטומטי פעיל • כל ${intervalMinutes} דק'`}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onTriggerCrawl}
              disabled={crawlerRunning}
            >
              <Radar size={16} />
              {crawlerRunning ? 'מתבצעת סריקה...' : hasProfile ? `סרוק עכשיו (${windowLabel})` : 'סרוק משרות לדוגמה'}
            </button>
          </div>
        </header>

        <main id="main-content" className="page-content" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}
