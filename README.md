# ג'וב-פולס IL (JobPulse IL)

סורק משרות חי (24 שעות אחרונות) + ראיון התאמה חכם מבוסס Google Gemini + התאמת קורות חיים אוטומטית + הגשה היברידית, בעברית מלאה (RTL).

## חינם לגמרי על GitHub Pages + GitHub Actions (ללא שרת נפרד!)

כל אחד יכול להריץ עותק פרטי משלו בחינם ב-2 צעדים:
1. עושים Fork ל-Repo ומפעילים **Settings → Pages → Source: GitHub Actions**.
2. ה-Workflow ב-[.github/workflows/deploy-pages.yml](.github/workflows/deploy-pages.yml) סורק אוטומטית **כל שעה** עשרות חברות הייטק בישראל (`Greenhouse`, `Lever`, `Ashby`, `Workable`, `Comeet`) ולוחות דרושים (`LinkedIn Israel 24h`, `Drushim.co.il`, `Secret Tel Aviv`, `Remotive`), ומעדכן את האתר שלך ב-GitHub Pages.
3. פותחים את האתר, מזינים מפתח חינמי של **Google Gemini API** (נשמר רק אצלכם בדפדפן, לא ב-Repo!), מעלים קורות חיים, עונים על שאלות ההשלמה ומאשרים משרות עם סימון וי.

---

## הרצה מקומית עם Playwright מלא (אופציונלי)

```bash
cd jobpulse-il
npm run install:all
cp .env.example .env
npm run dev
```

* ממשק Web: `http://localhost:5173`
* שרת API + Playwright + SQLite: `http://localhost:3001`
