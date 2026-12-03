import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultDataDir = path.resolve(__dirname, '../../data');

export const config = {
  port: Number(process.env.PORT || 3001),
  dataDir: path.resolve(process.env.DATA_DIR || defaultDataDir),
  geminiApiKeyEnv: process.env.GEMINI_API_KEY || '',
  backendAccessToken: process.env.BACKEND_ACCESS_TOKEN || '',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  defaultCrawlIntervalMinutes: Number(process.env.CRAWL_INTERVAL_MINUTES || 30),
  playwrightHeadless: process.env.PLAYWRIGHT_HEADLESS !== 'false',
};

export const paths = {
  dbPath: path.join(config.dataDir, 'jobpulse.db'),
  uploadsDir: path.join(config.dataDir, 'uploads'),
  tailoredDir: path.join(config.dataDir, 'tailored'),
  screenshotsDir: path.join(config.dataDir, 'screenshots'),
};

export function ensureDataDirs(): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(paths.uploadsDir, { recursive: true });
  fs.mkdirSync(paths.tailoredDir, { recursive: true });
  fs.mkdirSync(paths.screenshotsDir, { recursive: true });
}
