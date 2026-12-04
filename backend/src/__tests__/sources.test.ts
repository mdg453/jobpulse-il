import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractAtsFromHtml, generateSlugVariants, getKnownCareerPageUrl } from '../crawlers/atsResolver.js';
import { DEFAULT_ISRAELI_SOURCES } from '../crawlers/israeliCompanies.js';
import { extractLinkedInExternalApplyUrl } from '../crawlers/linkedinPublic.js';
import { parseSmartRecruitersPostings } from '../crawlers/smartrecruiters.js';
import { isExplicitlyForeignJob, isExplicitlyStaleCardText, isWithinFreshnessWindow } from '../crawlers/types.js';
import { parseWorkdayIdentifier, parseWorkdayPostedOn, parseWorkdayPostings } from '../crawlers/workday.js';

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
  });

  it('extracts external ATS apply URLs from LinkedIn jobPosting HTML', () => {
    const htmlWithComment = `<code id="applyUrl" style="display:none"><!--"https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fboards.greenhouse.io%2Fzedge%2Fjobs%2F12345"--></code>`;
    assert.equal(extractLinkedInExternalApplyUrl(htmlWithComment), 'https://boards.greenhouse.io/zedge/jobs/12345');

    const easyApplyOnly = `<div class="jobs-apply-button--top-card">Easy Apply</div>`;
    assert.equal(extractLinkedInExternalApplyUrl(easyApplyOnly), null);
  });

  it('has unique source ids and covers major Israeli employers', () => {
    const ids = DEFAULT_ISRAELI_SOURCES.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(DEFAULT_ISRAELI_SOURCES.length >= 100);
    assert.ok(DEFAULT_ISRAELI_SOURCES.some((s) => s.atsType === 'workday'));
  });
});
