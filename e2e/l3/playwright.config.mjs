import path from 'node:path';
import { defineConfig } from './harness/pw.mjs';

const HERE = import.meta.dirname;

const jsonReportPath = (process.env.FLUX_L3_JSON_REPORT || '').trim();
const reporters = [
  ['list'],
  ['html', { open: 'never', outputFolder: path.join(HERE, '.report') }],
];
if (jsonReportPath) {
  reporters.push(['json', { outputFile: jsonReportPath }]);
}

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  reporter: reporters,
  outputDir: path.join(HERE, 'test-results'),
  use: {
    headless: true,
    actionTimeout: 10_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...(process.env.FLUX_PW_EXECUTABLE_PATH
      ? { launchOptions: { executablePath: process.env.FLUX_PW_EXECUTABLE_PATH, args: ['--no-sandbox'] } }
      : {}),
  },
  projects: [
    {
      name: 'desktop',
      testIgnore: [/mobile/, /05[a-z]?-real-hermes-gateway/, /06-mobile-settings/, /15-mobile-crud/],
      use: {
        viewport: { width: 1280, height: 800 },
      },
    },
    {
      name: 'mobile',
      testMatch: /(01-onboarding-and-ui|06-mobile-settings-and-workspace-geometry|08-telemetry-privacy|15-mobile-crud-and-operations|16b-mobile-composer-slash-skills-mentions|17b-mobile-approval-dialog|18b-mobile-bot-and-provider-pages|18b-mobile-plugin-update|19b-mobile-inspector-reusable-ui|20b-mobile-kanban-full-lifecycle)\.spec\.mjs$/,
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
      },
    },
    {
      name: 'real-gateway',
      testMatch: /05[a-z]?-real-hermes-gateway.*\.spec\.mjs$/,
      timeout: 120_000,
      expect: {
        timeout: 30_000,
      },
      use: {
        viewport: { width: 1280, height: 800 },
      },
    },
  ],
});
