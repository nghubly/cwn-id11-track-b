import { defineConfig, devices } from '@playwright/test';

// ShopSnap E2E · รันจาก app/:  npx playwright test -c e2e/playwright.config.ts
// ต้องเปิดระบบก่อน (cd app · cp .env.example .env · docker compose up -d --build)
// ไฟล์ทดสอบสร้างอัตโนมัติด้วย e2e/fixtures/make_fixtures.py ถ้ายังไม่มี
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts$/,
  // ทุก describe ใช้ฐานข้อมูลเดียวกันและเรียก /api/test/reset จึงต้องรันทีละไฟล์ทีละข้อ
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 240_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  use: {
    baseURL: process.env.BASE_URL ?? 'http://127.0.0.1:3430',
    testIdAttribute: 'data-testid',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
    timezoneId: 'Asia/Bangkok',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
