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
import { isWithinFreshnessWindow, matchesIsraelOrRemote, normalizeDedupKey } from '../crawlers/types.js';
import { parseWorkableJobs } from '../crawlers/workable.js';
import {
  answerClarifyingQuestion,
  getClarifyingQuestions,
  getProfile,
  getSettings,
  initDatabase,
  listJobs,
  listSources,
  replaceClarifyingQuestions,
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
