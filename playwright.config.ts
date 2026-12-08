// Browser checks: things only a real browser can see, like the journal's ruling.
// The API is faked per test (page.route), so no account or model is needed.
import { defineConfig, devices } from "@playwright/test";

/** CI serves the built app on its own port; locally the running dev server (5173) is reused. */
const port = process.env.CI ? 4173 : 5173;

export default defineConfig({
  testDir: "e2e",
  // Never let a stuck run sit for long (a CI run once hung for 10+ minutes).
  globalTimeout: 5 * 60_000,
  // Screenshots differ by a pixel or two across machines' font rendering; the geometry check is exact.
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01 } },
  use: { baseURL: `http://localhost:${port}` },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"], browserName: "chromium" } },
    { name: "desktop", use: { browserName: "chromium", viewport: { width: 1280, height: 900 } } },
  ],
  webServer: {
    // CI serves the built app statically (the API is faked); locally the running dev server is reused.
    command: process.env.CI ? `node e2e/serve.mjs .cloudflare/output/v1/workers/default/assets ${port}` : "npm run dev -- --port 5173 --strictPort",
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
