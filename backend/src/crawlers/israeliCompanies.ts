import type { AtsType } from '../../../shared/types.js';

export interface SeedSource {
  id: string;
  name: string;
  atsType: AtsType;
  identifier: string;
  url: string;
  enabled: boolean;
}

export const DEFAULT_ISRAELI_SOURCES: SeedSource[] = [
  // Global & Israeli job boards
  {
    id: 'board-linkedin-il',
    name: 'LinkedIn Israel (24 שעות)',
    atsType: 'linkedin',
    identifier: 'Israel',
    url: 'https://www.linkedin.com/jobs/search/?location=Israel&f_TPR=r86400',
    enabled: true,
  },
  {
    id: 'board-drushim-il',
    name: 'Drushim.co.il (דרושים IL)',
    atsType: 'drushim',
    identifier: 'drushim',
    url: 'https://www.drushim.co.il/jobs/search/',
    enabled: true,
  },
  {
    id: 'board-alljobs-il',
    name: 'AllJobs.co.il (אולג\'ובס)',
    atsType: 'alljobs',
    identifier: 'alljobs',
    url: 'https://www.alljobs.co.il/SearchResultsGuest.aspx',
    enabled: true,
  },
  {
    id: 'board-jobmaster-il',
    name: 'JobMaster.co.il (ג\'ובמאסטר)',
    atsType: 'jobmaster',
    identifier: 'jobmaster',
    url: 'https://www.jobmaster.co.il/jobs/',
    enabled: true,
  },
  {
    id: 'board-shatil-il',
    name: 'Shatil.org.il (שתיל — עמותות, פסיכולוגיה וחינוך)',
    atsType: 'shatil',
    identifier: 'shatil',
    url: 'https://www.shatil.org.il/modaot',
    enabled: true,
  },
  {
    id: 'board-jobnet-il',
    name: 'JobNet.co.il (ג\'ובנט)',
    atsType: 'jobnet',
    identifier: 'jobnet',
    url: 'https://www.jobnet.co.il/',
    enabled: true,
  },
  {
    id: 'board-gov-csc',
    name: 'נציבות שירות המדינה — מכרזי ממשלה (Gov.il)',
    atsType: 'gov_il',
    identifier: 'csc',
    url: 'https://www.gov.il/he/departments/dynamiccollectors/tenders-csc',
    enabled: true,
  },
  {
    id: 'board-gov-taasuka',
    name: 'שירות התעסוקה הישראלי (Taasuka.gov.il)',
    atsType: 'gov_il',
    identifier: 'taasuka',
    url: 'https://www.taasuka.gov.il/he/Applicants/Pages/JobSearch.aspx',
    enabled: true,
  },
  {
    id: 'board-secret-tlv',
    name: 'Secret Tel Aviv Jobs',
    atsType: 'secret_tel_aviv',
    identifier: 'secret_tel_aviv',
    url: 'https://jobs.secrettelaviv.com/',
    enabled: true,
  },
  {
    id: 'board-remotive',
    name: 'Remotive (Remote EMEA / Israel)',
    atsType: 'remotive',
    identifier: 'remotive',
    url: 'https://remotive.com/',
    enabled: true,
  },

  // Greenhouse Israeli Tech & R&D
  { id: 'gh-wix', name: 'Wix', atsType: 'greenhouse', identifier: 'wix', url: 'https://boards.greenhouse.io/wix', enabled: true },
  { id: 'gh-monday', name: 'monday.com', atsType: 'greenhouse', identifier: 'mondaydotcom', url: 'https://boards.greenhouse.io/mondaydotcom', enabled: true },
  { id: 'gh-jfrog', name: 'JFrog', atsType: 'greenhouse', identifier: 'jfrog', url: 'https://boards.greenhouse.io/jfrog', enabled: true },
  { id: 'gh-redis', name: 'Redis', atsType: 'greenhouse', identifier: 'redis', url: 'https://boards.greenhouse.io/redis', enabled: true },
  { id: 'gh-snyk', name: 'Snyk', atsType: 'greenhouse', identifier: 'snyk', url: 'https://boards.greenhouse.io/snyk', enabled: true },
  { id: 'gh-appsflyer', name: 'AppsFlyer', atsType: 'greenhouse', identifier: 'appsflyer', url: 'https://boards.greenhouse.io/appsflyer', enabled: true },
  { id: 'gh-melio', name: 'Melio', atsType: 'greenhouse', identifier: 'melio', url: 'https://boards.greenhouse.io/melio', enabled: true },
  { id: 'gh-fiverr', name: 'Fiverr', atsType: 'greenhouse', identifier: 'fiverr', url: 'https://boards.greenhouse.io/fiverr', enabled: true },
  { id: 'gh-taboola', name: 'Taboola', atsType: 'greenhouse', identifier: 'taboola', url: 'https://boards.greenhouse.io/taboola', enabled: true },
  { id: 'gh-similarweb', name: 'Similarweb', atsType: 'greenhouse', identifier: 'similarweb', url: 'https://boards.greenhouse.io/similarweb', enabled: true },
  { id: 'gh-riskified', name: 'Riskified', atsType: 'greenhouse', identifier: 'riskified', url: 'https://boards.greenhouse.io/riskified', enabled: true },
  { id: 'gh-payoneer', name: 'Payoneer', atsType: 'greenhouse', identifier: 'payoneer', url: 'https://boards.greenhouse.io/payoneer', enabled: true },
  { id: 'gh-lemonade', name: 'Lemonade', atsType: 'greenhouse', identifier: 'lemonade', url: 'https://boards.greenhouse.io/lemonade', enabled: true },
  { id: 'gh-hibob', name: 'HiBob', atsType: 'greenhouse', identifier: 'hibob', url: 'https://boards.greenhouse.io/hibob', enabled: true },
  { id: 'gh-fireblocks', name: 'Fireblocks', atsType: 'greenhouse', identifier: 'fireblocks', url: 'https://boards.greenhouse.io/fireblocks', enabled: true },
  { id: 'gh-walkme', name: 'WalkMe', atsType: 'greenhouse', identifier: 'walkme', url: 'https://boards.greenhouse.io/walkme', enabled: true },
  { id: 'gh-honeybook', name: 'HoneyBook', atsType: 'greenhouse', identifier: 'honeybook', url: 'https://boards.greenhouse.io/honeybook', enabled: true },
  { id: 'gh-island', name: 'Island', atsType: 'greenhouse', identifier: 'island', url: 'https://boards.greenhouse.io/island', enabled: true },
  { id: 'gh-torq', name: 'Torq', atsType: 'greenhouse', identifier: 'torq', url: 'https://boards.greenhouse.io/torq', enabled: true },
  { id: 'gh-cyera', name: 'Cyera', atsType: 'greenhouse', identifier: 'cyera', url: 'https://boards.greenhouse.io/cyera', enabled: true },
  { id: 'gh-rapyd', name: 'Rapyd', atsType: 'greenhouse', identifier: 'rapyd', url: 'https://boards.greenhouse.io/rapyd', enabled: true },
  { id: 'gh-gongio', name: 'Gong', atsType: 'greenhouse', identifier: 'gongio', url: 'https://boards.greenhouse.io/gongio', enabled: true },
  { id: 'gh-tipalti', name: 'Tipalti', atsType: 'greenhouse', identifier: 'tipalti', url: 'https://boards.greenhouse.io/tipalti', enabled: true },
  { id: 'gh-outbrain', name: 'Outbrain', atsType: 'greenhouse', identifier: 'outbrain', url: 'https://boards.greenhouse.io/outbrain', enabled: true },

  // Lever Israeli Tech
  { id: 'lv-deel', name: 'Deel', atsType: 'lever', identifier: 'deel', url: 'https://jobs.lever.co/deel', enabled: true },
  { id: 'lv-wiz', name: 'Wiz', atsType: 'lever', identifier: 'wiz', url: 'https://jobs.lever.co/wiz', enabled: true },
  { id: 'lv-starkware', name: 'StarkWare', atsType: 'lever', identifier: 'starkware', url: 'https://jobs.lever.co/starkware', enabled: true },
  { id: 'lv-lusha', name: 'Lusha', atsType: 'lever', identifier: 'lusha', url: 'https://jobs.lever.co/lusha', enabled: true },
  { id: 'lv-papaya', name: 'Papaya Global', atsType: 'lever', identifier: 'papayaglobal', url: 'https://jobs.lever.co/papayaglobal', enabled: true },
  { id: 'lv-verbit', name: 'Verbit', atsType: 'lever', identifier: 'verbit', url: 'https://jobs.lever.co/verbit', enabled: true },
  { id: 'lv-orca', name: 'Orca Security', atsType: 'lever', identifier: 'orca-security', url: 'https://jobs.lever.co/orca-security', enabled: true },
  { id: 'lv-bigid', name: 'BigID', atsType: 'lever', identifier: 'bigid', url: 'https://jobs.lever.co/bigid', enabled: true },
  { id: 'lv-cato', name: 'Cato Networks', atsType: 'lever', identifier: 'cato-networks', url: 'https://jobs.lever.co/cato-networks', enabled: true },
  { id: 'lv-env0', name: 'env0', atsType: 'lever', identifier: 'env0', url: 'https://jobs.lever.co/env0', enabled: true },

  // Ashby
  { id: 'ab-deel', name: 'Deel (Ashby)', atsType: 'ashby', identifier: 'deel', url: 'https://jobs.ashbyhq.com/deel', enabled: true },
  { id: 'ab-wiz', name: 'Wiz (Ashby)', atsType: 'ashby', identifier: 'wiz', url: 'https://jobs.ashbyhq.com/wiz', enabled: true },
  { id: 'ab-vercel', name: 'Vercel (Remote)', atsType: 'ashby', identifier: 'vercel', url: 'https://jobs.ashbyhq.com/vercel', enabled: true },
  { id: 'ab-linear', name: 'Linear (Remote)', atsType: 'ashby', identifier: 'linear', url: 'https://jobs.ashbyhq.com/linear', enabled: true },

  // Workable
  { id: 'wk-pagaya', name: 'Pagaya', atsType: 'workable', identifier: 'pagaya', url: 'https://apply.workable.com/pagaya/', enabled: true },
  { id: 'wk-axonius', name: 'Axonius', atsType: 'workable', identifier: 'axonius', url: 'https://apply.workable.com/axonius/', enabled: true },
  { id: 'wk-aidoc', name: 'Aidoc', atsType: 'workable', identifier: 'aidoc', url: 'https://apply.workable.com/aidoc/', enabled: true },
  { id: 'wk-cynet', name: 'Cynet', atsType: 'workable', identifier: 'cynet', url: 'https://apply.workable.com/cynet/', enabled: true },
  { id: 'wk-bluevine', name: 'Bluevine', atsType: 'workable', identifier: 'bluevine', url: 'https://apply.workable.com/bluevine/', enabled: true },

  // Big-tech R&D centers in Israel (dedicated public APIs)
  { id: 'bt-amazon', name: 'Amazon Israel', atsType: 'amazon_jobs', identifier: 'ISR', url: 'https://www.amazon.jobs/en/locations/israel', enabled: true },
  { id: 'bt-microsoft', name: 'Microsoft Israel', atsType: 'microsoft_careers', identifier: 'Israel', url: 'https://jobs.careers.microsoft.com/global/en/search?lc=Israel', enabled: true },

  // Workday (identifier: host|tenant|site)
  ...workday('nvidia', 'NVIDIA Israel', 'nvidia.wd5.myworkdayjobs.com|nvidia|NVIDIAExternalCareerSite'),
  ...workday('intel', 'Intel Israel', 'intel.wd1.myworkdayjobs.com|intel|External'),
  ...workday('amdocs', 'Amdocs', 'amdocs.wd3.myworkdayjobs.com|amdocs|Amdocs'),
  ...workday('salesforce', 'Salesforce Israel', 'salesforce.wd12.myworkdayjobs.com|salesforce|External_Career_Site'),
  ...workday('paypal', 'PayPal Israel', 'paypal.wd1.myworkdayjobs.com|paypal|jobs'),
  ...workday('dell', 'Dell Israel', 'dell.wd1.myworkdayjobs.com|dell|External'),
  ...workday('mastercard', 'Mastercard Israel', 'mastercard.wd1.myworkdayjobs.com|mastercard|CorporateCareers'),
  ...workday('amat', 'Applied Materials Israel', 'amat.wd1.myworkdayjobs.com|amat|External'),
  ...workday('qualcomm', 'Qualcomm Israel', 'qualcomm.wd5.myworkdayjobs.com|qualcomm|External'),
  ...workday('hp', 'HP Israel', 'hp.wd5.myworkdayjobs.com|hp|ExternalCareerSite'),

    { id: 'auto-pentera', name: 'Pentera', atsType: 'comeet', identifier: 'https://www.comeet.com/jobs/pentera/C5.00D', url: 'https://www.comeet.com/jobs/pentera/C5.00D', enabled: true },

  // Large Israeli employers — ATS auto-discovered on first crawl (Greenhouse/Lever/Ashby/Workable/SmartRecruiters)
  ...autoResolve([
    'Check Point', 'CyberArk', 'NICE', 'SentinelOne', 'Armis', 'Claroty', 'Varonis', 'Imperva', 'Transmit Security',
    'Mobileye', 'SolarEdge', 'Playtika', 'Moon Active', 'Lightricks', 'Via', 'Next Insurance', 'Hippo', 'Pecan',
    'Sapiens', 'Kaltura', 'Yotpo', 'Bringg', 'Cellebrite', 'Nayax', 'Tabnine', 'AI21 Labs', 'Hailo', 'Innoviz',
    'Arbe', 'Global-e', 'eToro', 'Plus500', 'Teva', 'Elbit Systems', 'Tower Semiconductor', 'Nova', 'Kornit',
    'Viz.ai', 'Navan', 'Hunters', 'Upwind', 'Aqua Security', 'Silverfort', 'Coralogix', 'Firebolt',
    'Granulate', 'Spot.io', 'Zesty', 'Unit', 'Obligo', 'Nuvei', 'Forter', 'Personetics', 'Sygnia',
  ]),
];

function workday(key: string, name: string, identifier: string): SeedSource[] {
  const host = identifier.split('|')[0];
  const site = identifier.split('|')[2];
  return [{ id: `wd-${key}`, name, atsType: 'workday', identifier, url: `https://${host}/${site}`, enabled: true }];
}

function autoResolve(names: string[]): SeedSource[] {
  return names.map((name) => {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    return {
      id: `auto-${slug}`,
      name,
      atsType: 'auto' as const,
      identifier: slug,
      url: `https://www.google.com/search?q=${encodeURIComponent(`${name} careers Israel`)}`,
      enabled: true,
    };
  });
}
