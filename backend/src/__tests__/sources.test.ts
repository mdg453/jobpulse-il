import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractAtsFromHtml, generateSlugVariants, getKnownCareerPageUrl } from '../crawlers/atsResolver.js';
import { DEFAULT_ISRAELI_SOURCES } from '../crawlers/israeliCompanies.js';
import {
  parseAllJobsHtml,
  parseGovCscItems,
  parseJobMasterHtml,
  parseJobNetHtml,
  parseShatilHtml,
} from '../crawlers/israeliPublicBoards.js';
import { extractLinkedInExternalApplyUrl } from '../crawlers/linkedinPublic.js';
import { parseSmartRecruitersPostings } from '../crawlers/smartrecruiters.js';
import { isExplicitlyForeignJob, isExplicitlyStaleCardText, isWithinFreshnessWindow } from '../crawlers/types.js';
import { parseEightfoldPositions, parseWorkdayIdentifier, parseWorkdayPostedOn, parseWorkdayPostings } from '../crawlers/workday.js';

describe('ATS auto-discovery & new adapters', () => {
  it('generates sensible slug variants for company names', () => {
    const v = generateSlugVariants('monday.com', 'mondaydotcom');
    assert.ok(v.includes('mondaydotcom'));
    assert.ok(v.includes('monday'));
    assert.ok(v.includes('mondayhq'));
    const cp = generateSlugVariants('Check Point');
    assert.ok(cp.includes('checkpoint'));
    assert.ok(cp.includes('check-point'));
    assert.ok(v.length <= 12);
  });

  it('parses Workday postedOn strings', () => {
    const now = Date.now();
    assert.equal(isWithinFreshnessWindow(parseWorkdayPostedOn('Posted Today', now)!, 24, now), true);
    assert.equal(isWithinFreshnessWindow(parseWorkdayPostedOn('Posted Yesterday', now)!, 25, now), true);
    assert.equal(isWithinFreshnessWindow(parseWorkdayPostedOn('Posted 3 Days Ago', now)!, 48, now), false);
    assert.equal(isWithinFreshnessWindow(parseWorkdayPostedOn('Posted 30+ Days Ago', now)!, 48, now), false);
    assert.equal(parseWorkdayPostedOn(''), null);
  });

  it('parses Workday identifier and postings', () => {
    assert.deepEqual(parseWorkdayIdentifier('nvidia.wd5.myworkdayjobs.com|nvidia|NVIDIAExternalCareerSite'), {
      host: 'nvidia.wd5.myworkdayjobs.com',
      tenant: 'nvidia',
      site: 'NVIDIAExternalCareerSite',
    });
    assert.equal(parseWorkdayIdentifier('bad'), null);
    const jobs = parseWorkdayPostings(
      [
        { title: 'GPU Architect', externalPath: '/job/Yokneam/GPU-Architect_JR1', locationsText: 'Israel, Yokneam', postedOn: 'Posted Today' },
        { title: 'Old', externalPath: '/job/x', locationsText: 'Israel, Tel Aviv', postedOn: 'Posted 30+ Days Ago' },
        { title: 'US Only', externalPath: '/job/y', locationsText: 'US, CA, Santa Clara', postedOn: 'Posted Today' },
      ],
      'NVIDIA',
      'nvidia.wd5.myworkdayjobs.com',
      'NVIDIAExternalCareerSite',
      24,
      false,
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].url, 'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/Yokneam/GPU-Architect_JR1');
  });

  it('parses SmartRecruiters postings filtered to Israel + freshness', () => {
    const recent = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
    const jobs = parseSmartRecruitersPostings(
      [
        { id: '1', name: 'Backend Engineer', releasedDate: recent, location: { city: 'Tel Aviv', country: 'il' } },
        { id: '2', name: 'Old', releasedDate: '2020-01-01T00:00:00Z', location: { city: 'Tel Aviv', country: 'il' } },
      ],
      'acme',
      'Acme',
      24,
      false,
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].url, 'https://jobs.smartrecruiters.com/acme/1');
  });

  it('detects Comeet, Workday and embedded boards from careers page HTML', () => {
    const html = `
      <a href="https://www.comeet.com/jobs/claroty/A1.B2C">Open positions</a>
      <iframe src="https://boards.greenhouse.io/embed/job_board?for=acmeil"></iframe>
      <a href="https://cyberark.wd1.myworkdayjobs.com/en-US/CyberArkCareers">Jobs</a>
      <script>COMEET.init({"token":"0123456789ABCDEF0123","company-uid":"C3.D4E"})</script>`;
    const hints = extractAtsFromHtml(html);
    assert.ok(hints.some((h) => h.atsType === 'comeet' && h.identifier === 'https://www.comeet.com/jobs/claroty/A1.B2C'));
    assert.ok(hints.some((h) => h.atsType === 'comeet' && h.identifier === 'C3.D4E:0123456789ABCDEF0123'));
    assert.ok(hints.some((h) => h.atsType === 'greenhouse' && h.identifier === 'acmeil'));
    assert.ok(
      hints.some(
        (h) => h.atsType === 'workday' && h.identifier === 'cyberark.wd1.myworkdayjobs.com|cyberark|CyberArkCareers',
      ),
    );
  });

  it('resolves known career site URLs for major Israeli employers', () => {
    assert.equal(getKnownCareerPageUrl('Mobileye'), 'https://careers.mobileye.com/jobs');
    assert.ok(getKnownCareerPageUrl('Check Point')?.includes('checkpoint.com'));
    assert.equal(getKnownCareerPageUrl('Wix', 'wix'), 'https://careers.wix.com/positions');
    assert.equal(getKnownCareerPageUrl('monday.com', 'mondaydotcom'), 'https://monday.com/careers');
  });

  it('rejects foreign locations and stale card timestamps', () => {
    assert.equal(isExplicitlyForeignJob('Applied AI Engineer IIIndia, Telangana, HyderabadPosted a month ago'), true);
    assert.equal(isExplicitlyForeignJob('Software Engineer - Tel Aviv, Israel'), false);
    assert.equal(isExplicitlyStaleCardText('Software Engineer Posted a month ago', 2), true);
    assert.equal(isExplicitlyStaleCardText('Software Engineer Posted 19 days ago', 2), true);
    assert.equal(isExplicitlyStaleCardText('Software Engineer Posted 1 day ago', 2), false);
    assert.equal(isExplicitlyStaleCardText('Posted 5 days ago', 2), true);
    assert.equal(isExplicitlyStaleCardText('Posted 5 days ago', 7), false);
    assert.equal(isExplicitlyStaleCardText('Posted 1 week ago', 7), false);
  });

  it('extracts external ATS apply URLs from LinkedIn jobPosting HTML', () => {
    const htmlWithComment = `<code id="applyUrl" style="display:none"><!--"https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fboards.greenhouse.io%2Fzedge%2Fjobs%2F12345"--></code>`;
    assert.equal(extractLinkedInExternalApplyUrl(htmlWithComment), 'https://boards.greenhouse.io/zedge/jobs/12345');

    const easyApplyOnly = `<div class="jobs-apply-button--top-card">Easy Apply</div>`;
    assert.equal(extractLinkedInExternalApplyUrl(easyApplyOnly), null);
  });

  it('has unique source ids and covers major Israeli employers, national boards, and government portals', () => {
    const ids = DEFAULT_ISRAELI_SOURCES.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(DEFAULT_ISRAELI_SOURCES.length >= 100);
    assert.ok(DEFAULT_ISRAELI_SOURCES.some((s) => s.atsType === 'workday'));
    assert.ok(DEFAULT_ISRAELI_SOURCES.some((s) => s.atsType === 'alljobs'));
    assert.ok(DEFAULT_ISRAELI_SOURCES.some((s) => s.atsType === 'jobmaster'));
    assert.ok(DEFAULT_ISRAELI_SOURCES.some((s) => s.atsType === 'shatil'));
    assert.ok(DEFAULT_ISRAELI_SOURCES.some((s) => s.atsType === 'jobnet'));
    assert.ok(DEFAULT_ISRAELI_SOURCES.some((s) => s.atsType === 'gov_il' && s.identifier === 'csc'));
    assert.ok(DEFAULT_ISRAELI_SOURCES.some((s) => s.atsType === 'gov_il' && s.identifier === 'taasuka'));
  });

  it('parses AllJobs, JobMaster, Shatil, JobNet, and Gov.il CSC fixtures with Hebrew dates', () => {
    const allJobsHtml = `
      <div class="open-board">
        <h2><a href="/Search/UploadSingle.aspx?JobID=123456">רכז/ת גיוס והערכה</a></h2>
        <span class="company-name-link">מכון אדם מילוא</span>
        <span class="job-content-top-location">תל אביב</span>
        <span class="job-content-top-date">לפני 3 ימים</span>
      </div>`;
    assert.equal(parseAllJobsHtml(allJobsHtml, 24).jobs.length, 0);
    const aj7d = parseAllJobsHtml(allJobsHtml, 168);
    assert.equal(aj7d.jobs.length, 1);
    assert.equal(aj7d.jobs[0].company, 'מכון אדם מילוא');
    assert.equal(aj7d.jobs[0].location, 'תל אביב');

    const jmHtml = `
      <article class="JobItem">
        <a class="CardHeader" href="/jobs/checknum.asp?key=98765">פסיכולוג/ית תעסוקתי/ת</a>
        <span class="CompanyNameLink">קינן שפי</span>
        <span class="jobLocation">רמת גן</span>
        <span class="jobDate">לפני 4 שעות</span>
      </article>`;
    const jm = parseJobMasterHtml(jmHtml, 24);
    assert.equal(jm.jobs.length, 1);
    assert.equal(jm.jobs[0].company, 'קינן שפי');

    const shatilHtml = `
      <div class="views-row">
        <h3><a href="/modaot/99911">רכז/ת משאבי אנוש וגיוס</a></h3>
        <div class="views-field-field-organization">עמותת עלם</div>
        <div class="views-field-field-area">מרכז</div>
        <div class="views-field-created">לפני יומיים</div>
      </div>`;
    const sh = parseShatilHtml(shatilHtml, 168);
    assert.equal(sh.jobs.length, 1);
    assert.equal(sh.jobs[0].company, 'עמותת עלם');

    const jnHtml = `
      <div class="job-item">
        <h2><a href="/jobs?jobid=5566">מתמחה בפסיכולוגיה</a></h2>
        <span class="companyName">חברה ציבורית</span>
        <span class="location">ירושלים</span>
        <span class="jobDate">היום</span>
      </div>`;
    const jn = parseJobNetHtml(jnHtml, 24);
    assert.equal(jn.jobs.length, 1);
    assert.equal(jn.jobs[0].location, 'ירושלים');

    const csc = parseGovCscItems(
      [
        {
          Title: 'פסיכולוג/ית מחוזי/ת',
          UrlName: 'tender-2026-1',
          PublishDate: new Date(Date.now() - 12 * 3600 * 1000).toISOString(),
          Data: { OfficeName: 'משרד הבריאות', City: 'ירושלים', TenderNumber: '112233' },
        },
        {
          Title: 'מכרז ישן',
          UrlName: 'tender-old',
          PublishDate: '2020-01-01T00:00:00Z',
          Data: { OfficeName: 'משרד המשפטים', City: 'תל אביב' },
        },
      ],
      168,
    );
    assert.equal(csc.jobs.length, 1);
    assert.equal(csc.jobs[0].company, 'משרד הבריאות');
    assert.equal(csc.jobs[0].externalId, '112233');
  });

  it('parses Eightfold API positions filtered to Israel and freshness window', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const jobs = parseEightfoldPositions(
      [
        {
          id: 987654,
          name: 'Senior AI Software Engineer',
          location: 'Yokneam, Israel',
          t_create: nowSec - 3600,
          canonicalPositionUrl: '/careers/job/987654',
          department: 'Engineering',
          work_location_option: 'hybrid',
        },
        {
          id: 111111,
          name: 'Stale US Role',
          location: 'Austin, TX, United States',
          t_create: nowSec - 20 * 86400,
        },
      ],
      'NVIDIA Israel',
      'https://jobs.nvidia.com',
      24,
      true,
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Senior AI Software Engineer');
    assert.equal(jobs[0].url, 'https://jobs.nvidia.com/careers/job/987654');
    assert.equal(jobs[0].workModel, 'hybrid');
  });
});
