import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { detectAntiBotOrAuthWall } from '../appliers/playwrightApplier.js';
import { parseAshbyJobs } from '../crawlers/ashby.js';
import { parseComeetPositions } from '../crawlers/comeet.js';
import { parseGreenhouseJobs } from '../crawlers/greenhouse.js';
import { parseDrushimHtml, parseHebrewRelativeDate } from '../crawlers/israeliBoards.js';
import { parseLeverJobs } from '../crawlers/lever.js';
import { parseLinkedInPublicCards } from '../crawlers/linkedinPublic.js';
import { deriveSearchKeywords, preFilterByProfile, scoreKeywordPreFilter } from '../crawlers/orchestrator.js';
import { isWithinFreshnessWindow, matchesIsraelOrRemote, normalizeDedupKey } from '../crawlers/types.js';
import { parseWorkableJobs } from '../crawlers/workable.js';
import {
  answerClarifyingQuestion,
  createCrawlRun,
  getClarifyingQuestions,
  getExistingJobFingerprints,
  getProfile,
  getSettings,
  initDatabase,
  listCrawlRuns,
  listJobs,
  listSources,
  replaceClarifyingQuestions,
  resetJobsAndHistory,
  saveApplicationPack,
  saveProfile,
  setDbForTesting,
  updateJobDecision,
  updateSettings,
  upsertJob,
} from '../db/database.js';
import { detectLanguage, extractTextFromCv } from '../services/cvParser.js';
import {
  applyQuestionAnswerToProfile,
  heuristicScoreJob,
  parseCvAndFindGaps,
  rescoreExistingJobs,
  scoreAndSummarizeJobsBatch,
} from '../services/geminiService.js';

let tempDir = '';

before(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpulse-test-'));
  const db = initDatabase(path.join(tempDir, 'test.db'));
  setDbForTesting(db);
});

after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('SQLite Database & Repositories', () => {
  it('seeds Israeli sources and default settings', () => {
    const sources = listSources();
    assert.ok(sources.length >= 25, 'Expected seeded Israeli sources');
    const settings = getSettings();
    assert.equal(settings.freshnessHours, 24);
    assert.equal(settings.applyMode, 'assisted');
  });

  it('saves profile, answers clarifying questions, and deduplicates jobs', () => {
    const profile = saveProfile({
      rawCvText: 'Dana Levi\nFull Stack Developer\ndana@example.com\n054-1234567\nReact, TypeScript, Node.js',
      cvFilename: 'dana.txt',
      cvLanguage: 'en',
      fullName: 'Dana Levi',
      email: 'dana@example.com',
      phone: '054-1234567',
      linkedinUrl: '',
      githubUrl: '',
      portfolioUrl: '',
      currentTitle: 'Full Stack Developer',
      skills: ['React', 'TypeScript', 'Node.js'],
      experience: [],
      education: [],
      preferences: {
        targetRoles: ['Full Stack'],
        seniority: 'Senior',
        workModels: ['hybrid'],
        locations: ['Tel Aviv'],
        languages: ['Hebrew', 'English'],
        blockedCompanies: [],
        preferredIndustries: [],
        dealBreakers: [],
      },
      updatedAt: new Date().toISOString(),
    });
    assert.equal(getProfile()?.fullName, 'Dana Levi');

    replaceClarifyingQuestions([
      {
        id: 'q-1',
        fieldKey: 'salaryMinNis',
        questionHe: 'מהן ציפיות השכר שלך?',
        reasonHe: 'חסר בקו"ח',
        inputType: 'select',
        suggestedOptions: ['30,000-40,000'],
        createdAt: new Date().toISOString(),
      },
    ]);
    const answered = answerClarifyingQuestion('q-1', '32,000');
    assert.equal(answered?.answer, '32,000');
    assert.equal(getClarifyingQuestions()[0]?.answer, '32,000');

    const updated = applyQuestionAnswerToProfile(profile, 'salaryMinNis', '32,000');
    assert.equal(updated.preferences.salaryMinNis, 32000);

    const nowIso = new Date().toISOString();
    const dedupKey = normalizeDedupKey('Wix', 'Senior Frontend', 'https://boards.greenhouse.io/wix/jobs/123');
    const job1 = upsertJob({
      id: 'job-1',
      dedupKey,
      externalId: '123',
      source: 'Greenhouse • Wix',
      atsType: 'greenhouse',
      company: 'Wix',
      title: 'Senior Frontend',
      location: 'Tel Aviv, Israel',
      workModel: 'hybrid',
      publishedAt: nowIso,
      firstSeenAt: nowIso,
      isExactTimestamp: true,
      url: 'https://boards.greenhouse.io/wix/jobs/123',
      applyUrl: 'https://boards.greenhouse.io/wix/jobs/123#app',
      description: 'React and TypeScript role in Tel Aviv',
      matchScore: 88,
      isRelevant: true,
      hebrewSummary: 'משרת פרונטאנד ב-Wix תל אביב',
      whyItFits: ['React + TypeScript'],
      gapsOrWatchouts: [],
      detectedSkills: ['React', 'TypeScript'],
      userDecision: 'pending',
      applicationStatus: 'none',
      updatedAt: nowIso,
    });
    assert.equal(job1.matchScore, 88);

    // Upsert same dedupKey updates rather than duplicates
    upsertJob({ ...job1, id: 'job-1-dup', matchScore: 91 });
    const allJobs = listJobs({ hours: 24 });
    assert.equal(allJobs.length, 1);
    assert.equal(allJobs[0].matchScore, 91);

    const approved = updateJobDecision(allJobs[0].id, 'approved');
    assert.equal(approved?.userDecision, 'approved');

    const newSettings = updateSettings({ crawlIntervalMinutes: 15 });
    assert.equal(newSettings.crawlIntervalMinutes, 15);
  });
});

describe('CV Parser & Gemini Fallbacks', () => {
  it('extracts UTF-8 Hebrew & English CVs and detects language', async () => {
    const heBuf = Buffer.from('דנה לוי\nמפתחת תוכנה בכירה\nניסיון ב-Python, React, Docker', 'utf-8');
    const resHe = await extractTextFromCv(heBuf, 'cv.txt');
    assert.equal(resHe.language, 'he');
    assert.ok(resHe.text.includes('דנה לוי'));

    assert.equal(detectLanguage('Senior Backend Engineer with Go and Kubernetes in Tel Aviv'), 'en');
  });

  it('uses Gemini OCR fallback for image/flattened Canva PDFs and image CVs', async () => {
    const fakeImagePdf = Buffer.from('%PDF-1.4\n%%EOF', 'utf-8');
    let calledMime = '';
    const ocrRes = await extractTextFromCv(fakeImagePdf, 'canva_cv.pdf', 'application/pdf', async (_buf, mime) => {
      calledMime = mime;
      return 'מושקי כהן פז\nבוגרת תואר שני בפסיכולוגיה מחקרית\nWestern Blot, Real-Time PCR, R';
    });
    assert.equal(calledMime, 'application/pdf');
    assert.equal(ocrRes.language, 'he');
    assert.ok(ocrRes.text.includes('פסיכולוגיה'));

    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const imgRes = await extractTextFromCv(fakePng, 'resume.png', 'image/png', async (_buf, mime) => {
      assert.equal(mime, 'image/png');
      return 'Maya Levi\nProduct Manager\nB2B SaaS, SQL';
    });
    assert.equal(imgRes.language, 'en');
    assert.ok(imgRes.text.includes('Product Manager'));

    await assert.rejects(
      () => extractTextFromCv(fakeImagePdf, 'canva_cv.pdf', 'application/pdf'),
      /Canva|OCR|Gemini/,
    );
  });

  it('produces valid clarifying questions and heuristic scores without Gemini key', async () => {
    updateSettings({ geminiApiKey: '' });
    const parsed = await parseCvAndFindGaps(
      'Eli Cohen\neli@example.com\nSenior Backend Engineer\nNode.js, TypeScript, AWS, PostgreSQL',
      'eli.txt',
      'en',
    );
    assert.equal(parsed.usedFallback, true);
    assert.ok(parsed.questions.length >= 4);
    assert.ok(parsed.profile.skills.includes('Node.js'));

    const scored = await scoreAndSummarizeJobsBatch(parsed.profile, [
      {
        tempId: '0',
        company: 'AppsFlyer',
        title: 'Senior Backend Engineer (Node.js)',
        location: 'Herzliya, Israel',
        description: 'Build distributed services with TypeScript, Node.js, AWS and PostgreSQL. Hybrid.',
      },
    ]);
    assert.equal(scored.length, 1);
    assert.ok(scored[0].matchScore >= 60);
    assert.equal(scored[0].workModel, 'hybrid');

    const errFallback = heuristicScoreJob(
      parsed.profile,
      {
        tempId: '1',
        company: 'Wix',
        title: 'Backend Engineer',
        location: 'Tel Aviv',
        description: 'Node.js',
      },
      'HTTP 403 Forbidden',
    );
    assert.ok(errFallback.hebrewSummary.includes('HTTP 403 Forbidden'));
    assert.ok(!errFallback.hebrewSummary.includes('חבר מפתח Gemini API'));
  });
});

describe('24-Hour Freshness, Location & ATS Adapters', () => {
  const now = Date.now();
  const recentIso = new Date(now - 2 * 3600 * 1000).toISOString();
  const staleIso = new Date(now - 36 * 3600 * 1000).toISOString();

  it('enforces 24h freshness and Israel/Remote matching', () => {
    assert.equal(isWithinFreshnessWindow(recentIso, 24, now), true);
    assert.equal(isWithinFreshnessWindow(staleIso, 24, now), false);
    assert.equal(matchesIsraelOrRemote('Tel Aviv, Israel', '', false), true);
    assert.equal(matchesIsraelOrRemote('New York, US Only', '', true), false);
    assert.equal(matchesIsraelOrRemote('Remote - EMEA', '', true), true);
  });

  it('parses Greenhouse, Lever, Ashby, Workable, and Comeet fixtures', () => {
    const gh = parseGreenhouseJobs(
      {
        jobs: [
          {
            id: 101,
            title: 'Full Stack Engineer',
            absolute_url: 'https://boards.greenhouse.io/wix/jobs/101',
            location: { name: 'Tel Aviv, Israel' },
            first_published: recentIso,
            content: '<p>Hybrid role working with React and Node.js</p>',
          },
          {
            id: 102,
            title: 'Old Role',
            absolute_url: 'https://boards.greenhouse.io/wix/jobs/102',
            location: { name: 'Tel Aviv, Israel' },
            first_published: staleIso,
            content: '<p>Old</p>',
          },
        ],
      },
      'Wix',
      24,
      true,
    );
    assert.equal(gh.jobs.length, 1);
    assert.equal(gh.jobs[0].workModel, 'hybrid');

    const lv = parseLeverJobs(
      [
        {
          id: 'lv1',
          text: 'Security Researcher',
          hostedUrl: 'https://jobs.lever.co/wiz/lv1',
          applyUrl: 'https://jobs.lever.co/wiz/lv1/apply',
          createdAt: now - 3 * 3600 * 1000,
          categories: { location: 'Tel Aviv' },
          descriptionPlain: 'Cloud security research',
        },
      ],
      'Wiz',
      24,
      true,
    );
    assert.equal(lv.jobs.length, 1);

    const ab = parseAshbyJobs(
      {
        jobs: [
          {
            id: 'ab1',
            title: 'Platform Engineer',
            location: 'Remote',
            isRemote: true,
            publishedAt: recentIso,
            jobUrl: 'https://jobs.ashbyhq.com/deel/ab1',
            applyUrl: 'https://jobs.ashbyhq.com/deel/ab1/application',
            descriptionPlain: 'Kubernetes and Go',
          },
        ],
      },
      'Deel',
      24,
      true,
    );
    assert.equal(ab.jobs.length, 1);
    assert.equal(ab.jobs[0].workModel, 'remote');

    const wk = parseWorkableJobs(
      {
        jobs: [
          {
            title: 'Data Engineer',
            shortcode: 'WK1',
            url: 'https://apply.workable.com/axonius/j/WK1/',
            published_on: recentIso,
            city: 'Tel Aviv',
            country: 'Israel',
          },
        ],
      },
      'Axonius',
      24,
      true,
    );
    assert.equal(wk.jobs.length, 1);

    const cm = parseComeetPositions(
      [
        {
          uid: 'cm1',
          name: 'DevOps Engineer',
          location: { name: 'Herzliya', country: 'Israel' },
          time_updated: recentIso,
          url_comeet_hosted_page: 'https://www.comeet.com/jobs/demo/cm1',
        },
      ],
      'DemoCo',
      24,
      true,
    );
    assert.equal(cm.jobs.length, 1);
  });

  it('parses LinkedIn public cards & Drushim Hebrew relative timestamps', () => {
    const liHtml = `
      <ul>
        <li>
          <div class="base-card">
            <a class="base-card__full-link" href="https://il.linkedin.com/jobs/view/backend-dev-at-acme-99887766?trk=x"></a>
            <h3 class="base-search-card__title">Backend Developer</h3>
            <h4 class="base-search-card__subtitle">Acme IL</h4>
            <span class="job-search-card__location">Tel Aviv, Israel</span>
            <time datetime="${recentIso}">2 hours ago</time>
          </div>
        </li>
      </ul>`;
    const li = parseLinkedInPublicCards(liHtml, 24);
    assert.equal(li.jobs.length, 1);
    assert.equal(li.jobs[0].externalId, '99887766');

    const hToday = parseHebrewRelativeDate('פורסם היום', now)!;
    assert.equal(isWithinFreshnessWindow(hToday.iso, 24, now), true);

    const h4Hours = parseHebrewRelativeDate('לפני 4 שעות', now)!;
    assert.equal(isWithinFreshnessWindow(h4Hours.iso, 24, now), true);

    const h3Days = parseHebrewRelativeDate('לפני 3 ימים', now)!;
    assert.equal(isWithinFreshnessWindow(h3Days.iso, 24, now), false);
    assert.equal(isWithinFreshnessWindow(h3Days.iso, 168, now), true);

    const h2Days = parseHebrewRelativeDate('לפני יומיים', now)!;
    assert.equal(isWithinFreshnessWindow(h2Days.iso, 168, now), true);

    const h5Days = parseHebrewRelativeDate('לפני 5 ימים', now)!;
    assert.equal(isWithinFreshnessWindow(h5Days.iso, 168, now), true);

    const drHtml = `
      <div class="job-item">
        <h2><a href="/job/554433/">מפתח Full Stack</a></h2>
        <span class="company-name">חברת בדיקה בע"מ</span>
        <span class="job-location">תל אביב</span>
        <span class="job-date">לפני 3 שעות</span>
      </div>`;
    const dr = parseDrushimHtml(drHtml, 24);
    assert.equal(dr.jobs.length, 1);
    assert.equal(dr.jobs[0].company, 'חברת בדיקה בע"מ');
  });
});

describe('Anti-Bot & Auth Wall Safety Guard', () => {
  it('flags CAPTCHA and login walls as needs_human_action and never bypasses', () => {
    const recaptcha = detectAntiBotOrAuthWall({
      url: 'https://example.com/apply',
      html: '<div class="g-recaptcha" data-sitekey="abc"></div>',
      bodyText: '',
    });
    assert.ok(recaptcha && recaptcha.includes('CAPTCHA'));

    const turnstile = detectAntiBotOrAuthWall({
      url: 'https://example.com/apply',
      html: '<div class="cf-turnstile"></div>',
      bodyText: 'Verify you are human',
    });
    assert.ok(turnstile);

    const authWall = detectAntiBotOrAuthWall({
      url: 'https://www.linkedin.com/uas/login',
      html: '',
      bodyText: 'Sign in to apply',
    });
    assert.ok(authWall);

    const cleanOpenForm = detectAntiBotOrAuthWall({
      url: 'https://boards.greenhouse.io/wix/jobs/123',
      html: '<form><input name="first_name" /><input type="file" /></form>',
      bodyText: 'Apply for this job',
    });
    assert.equal(cleanOpenForm, null);
  });
});

describe('CV Replacement Reset & Bilingual Non-Tech Search', () => {
  it('resets jobs, application packs, and crawl runs while preserving sources and settings', () => {
    const sourcesBefore = listSources().length;
    const nowIso = new Date().toISOString();
    const job = upsertJob({
      id: 'job-reset-test',
      dedupKey: normalizeDedupKey('TestCo', 'Engineer', 'https://example.com/job/reset-test'),
      externalId: 'reset-test',
      source: 'Greenhouse • TestCo',
      atsType: 'greenhouse',
      company: 'TestCo',
      title: 'Engineer',
      location: 'Tel Aviv, Israel',
      workModel: 'hybrid',
      publishedAt: nowIso,
      firstSeenAt: nowIso,
      isExactTimestamp: true,
      url: 'https://example.com/job/reset-test',
      applyUrl: 'https://example.com/job/reset-test',
      description: 'Test role',
      matchScore: 80,
      isRelevant: true,
      hebrewSummary: 'סיכום',
      whyItFits: [],
      gapsOrWatchouts: [],
      detectedSkills: [],
      userDecision: 'approved',
      applicationStatus: 'ready_for_manual_submit',
      updatedAt: nowIso,
    });
    saveApplicationPack({
      id: 'pack-reset-test',
      jobId: job.id,
      tailoredCvHtml: '<html></html>',
      coverLetter: 'hello',
      coverLetterLang: 'en',
      screeningAnswers: [],
      methodUsed: 'manual',
      createdAt: nowIso,
    });
    createCrawlRun({
      id: 'run-reset-test',
      startedAt: nowIso,
      finishedAt: nowIso,
      status: 'completed',
      totalFetched: 10,
      within24hCount: 5,
      matchedCount: 1,
      sourceStats: [],
    });

    assert.ok(listJobs({ hours: 0 }).length >= 1);
    assert.ok(listCrawlRuns().length >= 1);

    const resetResult = resetJobsAndHistory();
    assert.ok(resetResult.deletedJobs >= 1);
    assert.ok(resetResult.deletedPacks >= 1);
    assert.ok(resetResult.deletedRuns >= 1);
    assert.equal(listJobs({ hours: 0 }).length, 0);
    assert.equal(listCrawlRuns().length, 0);
    assert.equal(listSources().length, sourcesBefore);
    assert.equal(getSettings().freshnessHours, 24);
  });

  it('derives bilingual non-tech search queries without falling back to Software Engineer and matches English HR/Psychology ATS jobs', () => {
    const roniProfile = {
      rawCvText: 'רוני לוי\nפסיכולוגיה תעסוקתית\nמיון והערכה',
      cvFilename: 'roni.pdf',
      cvLanguage: 'he' as const,
      fullName: 'רוני לוי',
      email: 'roni@example.com',
      phone: '050-0000000',
      linkedinUrl: '',
      githubUrl: '',
      portfolioUrl: '',
      currentTitle: 'מתמחה בפסיכולוגיה תעסוקתית / מיון והערכה',
      skills: ['מיון והערכה', 'ראיונות אישיותיים', 'ניתוח נתונים'],
      experience: [],
      education: [],
      preferences: {
        targetRoles: ['התמחות בפסיכולוגיה תעסוקתית בענף 2 - טיפול'],
        searchQueriesHe: ['פסיכולוגיה תעסוקתית', 'מיון והערכה'],
        searchQueriesEn: ['Talent Assessment', 'Organizational Psychology'],
        matchKeywords: ['Talent Assessment', 'Organizational Psychology', 'People Operations', 'HR', 'Recruiter'],
        seniority: 'Junior / Entry Level',
        workModels: ['hybrid' as const],
        locations: ['תל אביב והמרכז'],
        languages: ['עברית', 'אנגלית'],
        blockedCompanies: [],
        preferredIndustries: [],
        dealBreakers: [],
      },
      updatedAt: new Date().toISOString(),
    };

    const keywords = deriveSearchKeywords(roniProfile);
    assert.ok(!keywords.includes('Software Engineer'), 'Should not default to Software Engineer for non-tech CV');
    assert.ok(keywords.includes('Talent Assessment'));
    assert.ok(keywords.includes('פסיכולוגיה תעסוקתית'));

    const englishHrJob = {
      externalId: 'hr-1',
      source: 'Greenhouse • Wix',
      atsType: 'greenhouse' as const,
      company: 'Wix',
      title: 'Talent Assessment & People Operations Specialist',
      location: 'Tel Aviv, Israel',
      workModel: 'hybrid' as const,
      publishedAt: new Date().toISOString(),
      isExactTimestamp: true,
      url: 'https://boards.greenhouse.io/wix/jobs/999',
      applyUrl: 'https://boards.greenhouse.io/wix/jobs/999',
      description: 'Looking for an Organizational Psychology / HR specialist to run interviews and assessment.',
    };
    assert.equal(preFilterByProfile(englishHrJob, roniProfile), true);

    const linkedInHebrewJob = {
      ...englishHrJob,
      externalId: 'li-1',
      source: 'LinkedIn Israel (24h)',
      atsType: 'linkedin' as const,
      title: 'רכז/ת גיוס והערכה',
      description: 'משרה בפסיכולוגיה ואבחון ארגוני',
    };
    assert.equal(preFilterByProfile(linkedInHebrewJob, roniProfile), true);

    const ctaNoiseJob = {
      ...englishHrJob,
      externalId: 'noise-1',
      atsType: 'custom_url' as const,
      title: 'Apply now',
    };
    assert.equal(preFilterByProfile(ctaNoiseJob, roniProfile), false);

    const shortCtaNoise = {
      ...englishHrJob,
      externalId: 'noise-2',
      atsType: 'custom_url' as const,
      title: 'Apply',
    };
    assert.equal(preFilterByProfile(shortCtaNoise, roniProfile), false);

    const languageTagNoise = {
      ...englishHrJob,
      externalId: 'noise-3',
      atsType: 'custom_url' as const,
      title: 'Croatian',
    };
    assert.equal(preFilterByProfile(languageTagNoise, roniProfile), false);

    const foreignTitleWithIsraelLocation = {
      ...englishHrJob,
      externalId: 'foreign-1',
      atsType: 'custom_url' as const,
      title: 'Talent Acquisition Partner - UK remote London (Remote)',
      location: 'Israel',
    };
    assert.equal(preFilterByProfile(foreignTitleWithIsraelLocation, roniProfile), false);
  });

  it('enforces Stage 1 keyword pre-filtering across Israeli boards, Hebrew prefixes, and skips AI re-scoring on already-scored DB jobs', async () => {
    const roniProfile = saveProfile({
      rawCvText: 'רוני לוי\nפסיכולוגיה תעסוקתית\nמיון והערכה\nראיונות עבודה',
      cvFilename: 'roni.pdf',
      cvLanguage: 'he',
      fullName: 'רוני לוי',
      email: 'roni@example.com',
      phone: '050-0000000',
      linkedinUrl: '',
      githubUrl: '',
      portfolioUrl: '',
      currentTitle: 'מתמחה בפסיכולוגיה תעסוקתית',
      skills: ['מיון והערכה', 'ראיונות אישיותיים'],
      experience: [],
      education: [],
      preferences: {
        targetRoles: ['פסיכולוגיה תעסוקתית'],
        searchQueriesHe: ['פסיכולוגיה תעסוקתית', 'מיון והערכה'],
        searchQueriesEn: ['Talent Assessment', 'HR'],
        matchKeywords: ['פסיכולוג', 'אבחון', 'גיוס', 'הערכה', 'Talent Assessment'],
        seniority: 'Junior',
        workModels: ['hybrid'],
        locations: ['תל אביב'],
        languages: ['עברית', 'אנגלית'],
        blockedCompanies: [],
        preferredIndustries: [],
        dealBreakers: [],
      },
      updatedAt: new Date().toISOString(),
    });

    // Unrelated dental assistant job on Drushim must fail Stage 1 (0 AI tokens)
    const dentalDrushim = scoreKeywordPreFilter(
      {
        externalId: 'dental-1',
        source: 'Drushim.co.il',
        atsType: 'drushim',
        company: 'מכבידנט',
        title: 'מנהל/ת צוות סייעות מרפאת שיניים',
        location: 'תל אביב',
        workModel: 'onsite',
        publishedAt: new Date().toISOString(),
        isExactTimestamp: true,
        url: 'https://www.drushim.co.il/job/999001/',
        applyUrl: 'https://www.drushim.co.il/job/999001/',
        description: 'ניהול צוות סייעות במרפאת שיניים, אחריות על יומן רופאים.',
      },
      roniProfile,
    );
    assert.equal(dentalDrushim.passed, false);

    // Hebrew prefix inflection "לפסיכולוגים" matches "פסיכולוג" in Stage 1
    const psychDrushim = scoreKeywordPreFilter(
      {
        externalId: 'psych-1',
        source: 'Drushim.co.il',
        atsType: 'drushim',
        company: 'שב"ס',
        title: 'לפסיכולוגים בתחום האבחון',
        location: 'רמלה',
        workModel: 'onsite',
        publishedAt: new Date().toISOString(),
        isExactTimestamp: true,
        url: 'https://www.drushim.co.il/job/999002/',
        applyUrl: 'https://www.drushim.co.il/job/999002/',
        description: 'ראיונות עומק ומרכזי הערכה.',
      },
      roniProfile,
    );
    assert.equal(psychDrushim.passed, true);
    assert.ok(psychDrushim.keywordScore > 0);

    // Multi-key fingerprints & anonymous company non-collision
    resetJobsAndHistory();
    const nowIso = new Date().toISOString();
    upsertJob({
      id: 'fp-1',
      dedupKey: normalizeDedupKey('Playtika', 'HR Specialist', 'https://example.com/jobs/123?utm=1'),
      externalId: 'ext-123',
      source: 'Comeet',
      atsType: 'comeet',
      company: 'Playtika',
      title: 'HR Specialist',
      location: 'Herzliya',
      workModel: 'hybrid',
      publishedAt: nowIso,
      firstSeenAt: nowIso,
      isExactTimestamp: true,
      url: 'https://example.com/jobs/123?utm=1',
      applyUrl: 'https://example.com/jobs/123',
      description: 'HR',
      matchScore: 78,
      isRelevant: true,
      aiScored: true,
      hebrewSummary: 'משרת משאבי אנוש מלאה שנותחה כבר ע"י AI.',
      whyItFits: [],
      gapsOrWatchouts: [],
      detectedSkills: [],
      userDecision: 'pending',
      applicationStatus: 'none',
      updatedAt: nowIso,
    });
    upsertJob({
      id: 'fp-anon',
      dedupKey: normalizeDedupKey('חסוי', 'רכז/ת גיוס', 'https://www.drushim.co.il/job/8881/'),
      externalId: '8881',
      source: 'Drushim',
      atsType: 'drushim',
      company: 'חסוי',
      title: 'רכז/ת גיוס',
      location: 'ישראל',
      workModel: 'onsite',
      publishedAt: nowIso,
      firstSeenAt: nowIso,
      isExactTimestamp: true,
      url: 'https://www.drushim.co.il/job/8881/',
      applyUrl: 'https://www.drushim.co.il/job/8881/',
      description: 'גיוס',
      matchScore: 45,
      isRelevant: false,
      aiScored: false,
      hebrewSummary: 'ניתוח בסיסי — טרם הוזן מפתח',
      whyItFits: [],
      gapsOrWatchouts: [],
      detectedSkills: [],
      userDecision: 'pending',
      applicationStatus: 'none',
      updatedAt: nowIso,
    });

    const fp = getExistingJobFingerprints();
    assert.ok(fp.normalizedUrls.has('https://example.com/jobs/123'));
    assert.ok(fp.atsExternalIds.has('comeet|ext-123'));
    assert.ok(fp.companyTitleKeys.has('playtika|hr specialist'));
    assert.equal(fp.companyTitleKeys.has('חסוי|רכז ת גיוס'), false);

    // rescoreExistingJobs skips aiScored=true job and only processes unscored jobs
    const rescoreRes = await rescoreExistingJobs(48, false);
    assert.equal(rescoreRes.skippedAlreadyScored, 1);
    assert.equal(rescoreRes.rescored, 1);
  });
});
