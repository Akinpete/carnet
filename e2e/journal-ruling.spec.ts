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

test("the line being typed stays in view when the keyboard takes the bottom of the screen", async ({ page, isMobile }) => {
  test.skip(!isMobile, "the keyboard is a phone matter");
  await fakeApi(page);
  // A long page, so the next line starts below the fold.
  const many = Array.from({ length: 12 }, (_, i) =>
    line({ position: i, english: `Line ${i + 1} of a long day.`, french: `Ligne ${i + 1}.`, attempt: `Ligne ${i + 1}.` }),
  );
  await page.route(`**/api/journal/${DATE}`, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ date: DATE, lines: many }) }));
  await page.goto(`/journal/${DATE}`);
  const field = page.getByLabel("Your next line, in English");
  await field.focus();
  // What the keyboard does to the visible area: about 300px gone from the bottom.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: size.height - 300 });
  await expect
    .poll(async () => {
      const box = await field.boundingBox();
      const dock = await page.locator('[class*="dock"]').first().boundingBox();
      return box && dock ? box.y + box.height <= dock.y : false;
    })
    .toBe(true);
});

test("a screen whose code is gone after a deploy reloads once, then says so plainly", async ({ page }) => {
  await fakeApi(page);
  // The tab's build asks for a journal chunk the new deploy removed.
  await page.route(/\/assets\/Journal-[\w-]+\.js$/, (r) => r.fulfill({ status: 404, contentType: "application/json", body: "{}" }));
  let loads = 0;
  page.on("load", () => loads++);
  await page.goto("/");
  await page.evaluate(() => window.history.pushState({}, "", `/journal/2026-12-08`));
  await page.goto(`/journal/2026-12-08`);
  await expect(page.getByRole("heading", { name: "Carnet has been updated." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  await expect(page.getByText(/MIME|dynamically imported|stack/i)).toHaveCount(0);
  expect(loads).toBeLessThanOrEqual(3); // the visit, the journal, one reload: never a loop
});

test("a long line wraps onto the rules as it's typed, and the English stays in sight for the French", async ({ page }) => {
  await fakeApi(page);
  await page.goto(`/journal/${DATE}`);
  const english = page.getByLabel("Your next line, in English");
  const long =
    "I slept late today. I remember still being awake by 2am. Me and my flatmates were all gisting. We are three in the house.";
  await english.fill(long);
  const rule = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('[class*="page"]')!).getPropertyValue("--rule")));
  const fits = (el: HTMLTextAreaElement) => ({ height: el.getBoundingClientRect().height, sideways: el.scrollWidth > el.clientWidth + 1, hidden: el.scrollHeight > el.clientHeight + 1 });
  const en = await english.evaluate(fits);
  expect(en.sideways).toBe(false);
  expect(en.hidden).toBe(false);
  expect(en.height).toBeGreaterThanOrEqual(rule * 2);
  expect(en.height % rule).toBeCloseTo(0, 5);

  await english.press("Enter");
  const french = page.locator("#fr-next");
  await expect(french).toBeFocused();
  await french.fill("J'ai dormi tard aujourd'hui. Je me souviens d'être encore réveillé à deux heures du matin.");
  const fr = await french.evaluate(fits);
  expect(fr.sideways).toBe(false);
  expect(fr.hidden).toBe(false);
  expect(fr.height % rule).toBeCloseTo(0, 5);
  // The English, all of it, is still on screen above the French.
  await expect(english).toBeInViewport({ ratio: 1 });
  await expect(english).toHaveValue(long);
});

test("what wasn't translated ends the line, marked, and its sheet says what was left out", async ({ page }) => {
  await fakeApi(page);
  const left = line({
    position: 0,
    english: "I slept late. I remember still being awake at 2am.",
    attempt: "Je me suis couché tard.",
    french: "Je me suis couché tard. Je me souviens d'être encore réveillé à deux heures.",
    correction: { fixes: [], explanation: null, added: [], left: { english: "I remember still being awake at 2am.", french: "Je me souviens d'être encore réveillé à deux heures." } },
  });
  await page.route(`**/api/journal/${DATE}`, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ date: DATE, lines: [left] }) }));
  await page.goto(`/journal/${DATE}`);
  await page.getByRole("button", { name: /Fix 1 of 1, left out, not opened yet$/ }).click();
  const sheet = page.getByRole("dialog", { name: "Fix 1 of 1" });
  await expect(sheet.getByText("Left out", { exact: true })).toBeVisible();
  await expect(sheet.getByText("I remember still being awake at 2am.")).toBeVisible();
  await expect(sheet.getByText("You didn't write")).toBeVisible();
});

test("the page runs on below the last line, so the line being written can be pushed up the screen", async ({ page }) => {
  await fakeApi(page);
  await page.goto(`/journal/${DATE}`);
  const field = page.getByLabel("Your next line, in English");
  await field.focus();
  // Scroll as far down as the page goes: the writing line climbs into the top half of the box.
  const { fieldTop, boxTop, boxHeight } = await field.evaluate((el) => {
    const box = el.closest('[class*="scroll"]') as HTMLElement;
    box.scrollTop = box.scrollHeight;
    const b = box.getBoundingClientRect();
    return { fieldTop: el.getBoundingClientRect().top, boxTop: b.top, boxHeight: b.height };
  });
  expect(fieldTop - boxTop).toBeLessThan(boxHeight / 2);
});
