import path from 'node:path';
import { defineConfig } from './harness/pw.mjs';

const HERE = import.meta.dirname;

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
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: path.join(HERE, '.report') }],
  ],
  outputDir: path.join(HERE, 'test-results'),
  use: {
    headless: true,
    actionTimeout: 10_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      testIgnore: [/mobile/, /05-real-hermes-gateway/, /06-mobile-settings/],
      use: {
        viewport: { width: 1280, height: 800 },
      },
    },
    {
      name: 'mobile',
      testMatch: /(01-onboarding-and-ui|06-mobile-settings-and-workspace-geometry|08-telemetry-privacy)\.spec\.mjs$/,
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
      },
    },
    {
      name: 'real-gateway',
      testMatch: /05-real-hermes-gateway\.spec\.mjs$/,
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
