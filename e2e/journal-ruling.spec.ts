// The journal's ruling is the whole feel, and it's fragile (MILESTONES.md, M4):
// one row with the wrong height and everything below drifts off the lines.
// This checks, in a real browser, that every row sits exactly on the rule.
import { expect, test, type Page } from "@playwright/test";

const DATE = "2026-12-08";
const line = (over: Record<string, unknown>) => ({
  id: `jrn_${Math.random().toString(36).slice(2)}`,
  position: 0,
  english: "",
  french: null,
  mode: "attempt",
  attempt: null,
  hint: null,
  correction: { fixes: [], explanation: null, added: [] },
  ...over,
});

const LINES = [
  line({ position: 0, english: "I finally found that café again.", french: "J'ai enfin retrouvé ce café.", attempt: "J'ai enfin retrouvé ce café." }),
  line({
    position: 1,
    english: "I tried to order in French, and the waiter answered in English, which was a little disappointing but kind.",
    french: "J'ai essayé de commander en français.",
    attempt: "J'ai essayer de commander en français.",
    correction: {
      fixes: [
        { wrong: "essayer", right: "essayé", kind: "form", why: "After ai, the next verb is a participle." },
        { wrong: "en francais", right: "", kind: "spelling", why: "Français takes a cedilla." },
      ],
      explanation: "The helper ai already carries the tense, so the next verb becomes a participle.",
      added: [{ wordId: "wrd_1", lemma: "essayer", isNew: false }],
    },
  }),
  line({ position: 2, english: "The owner remembered my name.", french: "Le patron s'est souvenu de mon nom.", mode: "reveal", correction: { fixes: [], explanation: null, added: [{ wordId: "wrd_2", lemma: "se souvenir", isNew: true }] } }),
  line({ position: 3, english: "I want to go back on Thursday.", mode: "hint", hint: "retourner (go back) · présent" }),
];

async function fakeApi(page: Page) {
  const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/me", (r) => r.fulfill(json({ user: { id: "usr_1", email: "a@b.c", timezone: "UTC", createdAt: 0 } })));
  await page.route(`**/api/journal/${DATE}`, (r) => r.fulfill(json({ date: DATE, lines: LINES })));
  await page.route("**/api/journal", (r) => r.fulfill(json({ days: [{ date: DATE, lines: 4, fixes: 1 }] })));
  await page.route("**/api/dumps", (r) => r.fulfill(json({ dumps: [] })));
  await page.route("**/api/curriculum", (r) =>
    r.fulfill(
      json({
        stage: 4, total: 7,
        current: { id: 4, title: "Passé composé with avoir", short: "Passé composé", explanation: "", gateLabel: "", done: 3, needed: 15, finished: false },
        stages: [], examples: [], shortage: null, nextShortage: null, drillable: true, journalPrompt: "What did you do today?",
      }),
    ),
  );
  await page.route("**/api/sessions/today", (r) =>
    r.fulfill(json({ forDate: DATE, slot: "morning", total: 0, answered: 0, state: "nothing_due", done: 0, reviewedToday: 0, practice: 0 })),
  );
}

test("every row of the journal sits on the ruling", async ({ page }) => {
  await fakeApi(page);
  await page.goto(`/journal/${DATE}`);
  await expect(page.getByText("J'ai enfin retrouvé ce café.")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  const report = await page.evaluate(() => {
    const pageEl = document.querySelector('[class*="page"]') as HTMLElement;
    const rule = parseFloat(getComputedStyle(pageEl).getPropertyValue("--rule"));
    const top = pageEl.getBoundingClientRect().top;
    const off: string[] = [];
    // Every row: the paragraphs and inputs directly in the page or a line pair.
    // Every row: each pair and the blank rule after it, and each row inside a pair.
    const rows = pageEl.querySelectorAll(":scope > div, :scope > div > div");
    for (const el of rows) {
      const r = el.getBoundingClientRect();
      const start = (r.top - top) / rule;
      const height = r.height / rule;
      if (Math.abs(start - Math.round(start)) > 0.02 || Math.abs(height - Math.round(height)) > 0.02 || Math.round(height) < 1) {
        off.push(`${el.tagName}.${el.className}: starts at ${start.toFixed(2)} rules, ${height.toFixed(2)} rules tall — "${(el.textContent ?? "").slice(0, 30)}"`);
      }
    }
    return { rule, rows: rows.length, off };
  });

  expect(report.rows).toBeGreaterThan(10);
  expect(report.off).toEqual([]);
  // The picture, too, where the baseline was made: font rendering differs a little between machines,
  // so CI relies on the exact geometry above.
  if (!process.env.CI) await expect(page.locator('[class*="page"]').first()).toHaveScreenshot("journal-page.png");
});

test("a fix mark opens its sheet, steps through the line's fixes, and quiets once opened", async ({ page }) => {
  await fakeApi(page);
  await page.goto(`/journal/${DATE}`);
  const mark = page.getByRole("button", { name: /^essayé: Fix 1 of 2, form, not opened yet$/ });
  await expect(mark).toBeVisible();
  await mark.click();
  const sheet = page.getByRole("dialog", { name: "Fix 1 of 2" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("After ai, the next verb is a participle.")).toBeVisible();
  await expect(sheet.getByText("essayer", { exact: true }).first()).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog", { name: "Fix 2 of 2" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Opened: the mark no longer says so, and focus came back to the page.
  await expect(page.getByRole("button", { name: /^essayé: Fix 1 of 2, form$/ })).toBeFocused();
});
