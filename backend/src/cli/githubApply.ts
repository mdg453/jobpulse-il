import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import type { ApplyMode, AtsType, CandidateProfile, JobPosting } from '../../../shared/types.js';
import { applyWithPlaywright } from '../appliers/playwrightApplier.js';
import { ensureDataDirs, paths } from '../config.js';
import { initDatabase } from '../db/database.js';
import { generateTailoredApplicationPack } from '../services/geminiService.js';

async function main() {
  ensureDataDirs();
  initDatabase();

  const profileJson = process.env.CANDIDATE_PROFILE_JSON || '';
  const jobUrl = process.env.JOB_URL || '';
  const company = process.env.JOB_COMPANY || 'Company';
  const title = process.env.JOB_TITLE || 'Role';
  const atsType = (process.env.JOB_ATS_TYPE || 'custom_url') as AtsType;
  const applyMode = (process.env.APPLY_MODE || 'assisted') as ApplyMode;

  const outDir = path.resolve(process.cwd(), 'apply-output');
  fs.mkdirSync(outDir, { recursive: true });

  if (!profileJson || !jobUrl) {
    const msg = 'Missing CANDIDATE_PROFILE_JSON secret or JOB_URL input.';
    console.error(`[GitHubApply] ${msg}`);
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({ status: 'failed', log: msg }, null, 2));
    return;
  }

  const profile = JSON.parse(profileJson) as CandidateProfile;
  const now = new Date().toISOString();
  const job: JobPosting = {
    id: uuidv4(),
    dedupKey: `${company}|${title}|${jobUrl}`,
    externalId: jobUrl,
    source: `GitHubAction • ${company}`,
    atsType,
    company,
    title,
    location: 'Israel',
    workModel: 'unknown',
    publishedAt: now,
    firstSeenAt: now,
    isExactTimestamp: true,
    url: jobUrl,
    applyUrl: jobUrl,
    description: `${title} at ${company}`,
    matchScore: 80,
    isRelevant: true,
    hebrewSummary: '',
    whyItFits: [],
    gapsOrWatchouts: [],
    detectedSkills: [],
    userDecision: 'approved',
    applicationStatus: 'applying',
    updatedAt: now,
  };

  const pack = await generateTailoredApplicationPack(profile, job, [], atsType);
  if (pack.tailoredCvPdfPath && fs.existsSync(pack.tailoredCvPdfPath)) {
    fs.copyFileSync(pack.tailoredCvPdfPath, path.join(outDir, path.basename(pack.tailoredCvPdfPath)));
  }
  fs.writeFileSync(path.join(outDir, 'cover-letter.txt'), pack.coverLetter, 'utf-8');
  fs.writeFileSync(path.join(outDir, 'screening-answers.json'), JSON.stringify(pack.screeningAnswers, null, 2));

  const result = await applyWithPlaywright(job, profile, pack, applyMode);
  if (result.screenshotPath && fs.existsSync(result.screenshotPath)) {
    fs.copyFileSync(result.screenshotPath, path.join(outDir, path.basename(result.screenshotPath)));
  }

  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2));
  console.log(`[GitHubApply] Status=${result.status} | ${result.log}`);
  console.log(`[GitHubApply] Artifacts saved in ${outDir} (data dir: ${paths.tailoredDir})`);
}

main().catch((err) => {
  console.error('[GitHubApply] Error:', err);
  process.exit(1);
});
