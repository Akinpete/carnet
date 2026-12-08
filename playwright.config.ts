// Browser checks: things only a real browser can see, like the journal's ruling.
// The API is faked per test (page.route), so no account or model is needed.
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  // Screenshots differ by a pixel or two across machines' font rendering; the geometry check is exact.
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01 } },
  // The usual dev port: locally an already-running `npm run dev` is reused (two local
  // Workers runtimes side by side conflict); CI starts its own.
  use: { baseURL: "http://localhost:5173" },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"], browserName: "chromium" } },
    { name: "desktop", use: { browserName: "chromium", viewport: { width: 1280, height: 900 } } },
  ],
  webServer: {
    command: "npm run dev -- --port 5173 --strictPort",
    url: "http://localhost:5173",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
