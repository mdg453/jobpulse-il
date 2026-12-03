import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import { config, paths } from '../config.js';
import type { ApplicationPack, ApplyMode, CandidateProfile, JobPosting } from '../../../shared/types.js';

export interface PlaywrightApplyResult {
  status: 'submitted' | 'ready_for_manual_submit' | 'needs_human_action' | 'failed';
  log: string;
  screenshotPath?: string;
}

const ANTI_BOT_PATTERNS = [
  'g-recaptcha',
  'recaptcha',
  'h-captcha',
  'hcaptcha',
  'cf-turnstile',
  'challenges.cloudflare.com',
  'verify you are human',
  'are you a robot',
  'security check',
  'authwall',
  '/uas/login',
  'sign in to apply',
];

export function detectAntiBotOrAuthWall(htmlAndUrl: { url: string; html: string; bodyText: string }): string | null {
  const combined = `${htmlAndUrl.url} ${htmlAndUrl.html} ${htmlAndUrl.bodyText}`.toLowerCase();
  if (combined.includes('recaptcha') || combined.includes('hcaptcha') || combined.includes('cf-turnstile') || combined.includes('verify you are human') || combined.includes('are you a robot')) {
    return 'זוהה אימות אנושי / CAPTCHA בעמוד ההגשה. המערכת עוצרת אוטומטית ומכינה חבילת הגשה להשלמה ידנית בטוחה.';
  }
  if (combined.includes('/uas/login') || combined.includes('authwall') || combined.includes('sign in to apply')) {
    return 'האתר דורש התחברות לחשבון אישי. חבילת ההגשה (קו"ח מותאמים + מכתב מקדים + תשובות) מוכנה להשלמה ידנית בלחיצה.';
  }
  return null;
}

async function fillFirstMatching(page: Page, selectors: string[], value: string): Promise<boolean> {
  if (!value) return false;
  for (const sel of selectors) {
    try {
      const locator = page.locator(sel).first();
      if ((await locator.count()) > 0 && (await locator.isVisible())) {
        await locator.fill(value);
        return true;
      }
    } catch {
      // try next selector
    }
  }
  return false;
}

export async function applyWithPlaywright(
  job: JobPosting,
  profile: CandidateProfile,
  pack: ApplicationPack,
  mode: ApplyMode,
): Promise<PlaywrightApplyResult> {
  fs.mkdirSync(paths.screenshotsDir, { recursive: true });
  const screenshotPath = path.join(paths.screenshotsDir, `apply_${job.id.slice(0, 8)}_${Date.now()}.png`);

  let browser;
  try {
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: config.playwrightHeadless });
    const context = await browser.newContext({
      locale: 'en-US',
      viewport: { width: 1280, height: 900 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);

    await page.goto(job.applyUrl || job.url, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await page.waitForTimeout(1500);

    const html = await page.content();
    const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 4000) || '');
    const blockedReason = detectAntiBotOrAuthWall({ url: page.url(), html, bodyText });

    if (blockedReason) {
      await page.screenshot({ path: screenshotPath, fullPage: false }).catch(() => undefined);
      return {
        status: 'needs_human_action',
        log: blockedReason,
        screenshotPath,
      };
    }

    const nameParts = (profile.fullName || '').trim().split(/\s+/);
    const firstName = nameParts[0] || '';
    const lastName = nameParts.slice(1).join(' ') || firstName;

    let filledFields = 0;
    if (await fillFirstMatching(page, ['input[name="first_name"]', '#first_name', 'input[autocomplete="given-name"]', 'input[name*="firstName" i]'], firstName)) filledFields++;
    if (await fillFirstMatching(page, ['input[name="last_name"]', '#last_name', 'input[autocomplete="family-name"]', 'input[name*="lastName" i]'], lastName)) filledFields++;
    if (filledFields === 0) {
      if (await fillFirstMatching(page, ['input[name="name"]', '#name', 'input[autocomplete="name"]', 'input[name*="fullName" i]'], profile.fullName)) filledFields++;
    }
    if (await fillFirstMatching(page, ['input[type="email"]', 'input[name*="email" i]', '#email'], profile.email)) filledFields++;
    if (await fillFirstMatching(page, ['input[type="tel"]', 'input[name*="phone" i]', '#phone'], profile.phone)) filledFields++;
    if (await fillFirstMatching(page, ['input[name*="linkedin" i]', 'input[placeholder*="LinkedIn" i]'], profile.linkedinUrl)) filledFields++;
    if (await fillFirstMatching(page, ['input[name*="github" i]', 'input[name*="website" i]', 'input[name*="portfolio" i]'], profile.githubUrl || profile.portfolioUrl)) filledFields++;
    if (await fillFirstMatching(page, ['input[name*="location" i]', 'input[name*="city" i]'], profile.preferences.locations?.[0] || 'Tel Aviv, Israel')) filledFields++;

    // Upload tailored CV file if file input exists and PDF was created
    if (pack.tailoredCvPdfPath && fs.existsSync(pack.tailoredCvPdfPath)) {
      const fileInput = page.locator('input[type="file"]').first();
      if ((await fileInput.count()) > 0) {
        try {
          await fileInput.setInputFiles(pack.tailoredCvPdfPath);
          filledFields++;
        } catch {
          // continue even if custom upload widget rejects direct input
        }
      }
    }

    // Fill cover letter / comments textarea if visible
    await fillFirstMatching(
      page,
      ['textarea[name*="cover" i]', 'textarea[name*="comments" i]', 'textarea[name*="letter" i]'],
      pack.coverLetter,
    );

    // Re-check for CAPTCHA triggered dynamically after filling
    const postFillHtml = await page.content();
    const postBlocked = detectAntiBotOrAuthWall({ url: page.url(), html: postFillHtml, bodyText: '' });
    if (postBlocked) {
      await page.screenshot({ path: screenshotPath, fullPage: false }).catch(() => undefined);
      return {
        status: 'needs_human_action',
        log: `מולאו ${filledFields} שדות אוטומטית, אך ${postBlocked}`,
        screenshotPath,
      };
    }

    if (mode === 'assisted') {
      await page.screenshot({ path: screenshotPath, fullPage: false }).catch(() => undefined);
      return {
        status: 'ready_for_manual_submit',
        log: `מצב מילוי מוקדם: הטופס נבדק ומולאו ${filledFields} שדות + צורפו קורות חיים מותאמים. מוכן לאישור ולשליחה סופית שלך.`,
        screenshotPath,
      };
    }

    // mode === 'auto_open_ats': try clicking submit only on open ATS forms without CAPTCHA
    const submitBtn = page
      .locator('button[type="submit"], input[type="submit"], button:has-text("Submit Application"), button:has-text("Submit"), button:has-text("Apply")')
      .first();

    if ((await submitBtn.count()) > 0 && (await submitBtn.isVisible()) && filledFields >= 2) {
      await submitBtn.click();
      await page.waitForTimeout(2500);
      await page.screenshot({ path: screenshotPath, fullPage: false }).catch(() => undefined);

      const afterText = (await page.evaluate(() => document.body?.innerText || '')).toLowerCase();
      const confirmed =
        afterText.includes('thank you') ||
        afterText.includes('application received') ||
        afterText.includes('submitted') ||
        afterText.includes('תודה') ||
        afterText.includes('התקבלה');

      if (confirmed) {
        return {
          status: 'submitted',
          log: `המועמדות הוגשה אוטומטית בהצלחה (${filledFields} שדות מולאו + קובץ קו"ח מותאם צורף).`,
          screenshotPath,
        };
      }

      return {
        status: 'needs_human_action',
        log: `הטופס מולא (${filledFields} שדות) ונלחץ כפתור שליחה, אך לא זוהה מסך אישור סופי (ייתכן שיש שאלת סינון חובה נוספת). בדוק את צילום המסך והשלם ידנית.`,
        screenshotPath,
      };
    }

    await page.screenshot({ path: screenshotPath, fullPage: false }).catch(() => undefined);
    return {
      status: 'ready_for_manual_submit',
      log: `מולאו ${filledFields} שדות בטופס. חבילת ההגשה מוכנה להשלמה ידנית מהירה בקישור ההגשה.`,
      screenshotPath,
    };
  } catch (err) {
    return {
      status: 'needs_human_action',
      log: `לא ניתן היה להשלים מילוי אוטומטי בדפדפן (${err instanceof Error ? err.message : 'unknown'}). חבילת ההגשה (קו"ח מותאמים PDF + מכתב מקדים + תשובות) מוכנה להשלמה בלחיצה.`,
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
  }
}

export function getAntiBotPatterns(): string[] {
  return [...ANTI_BOT_PATTERNS];
}
