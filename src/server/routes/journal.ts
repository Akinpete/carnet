// The journal (M4; BACKEND.md, API surface). A day is a list of line pairs.
// Attempt: the learner writes the French and it's corrected. Hint: a nudge
// first, then the attempt. Reveal: Carnet translates. Model calls happen in
// the request (awaiting a fetch is fine), so the line comes back corrected.
import { and, asc, desc, eq, max } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { Hono } from "hono";
import { z } from "zod";
import { journalEntries, reviews, userWords } from "../../db/schema.sqlite.ts";
import type { JournalCorrection, JournalDay, JournalIndex, JournalLine } from "../../shared/types.ts";
import { AiError } from "../ai.ts";
import type { Ctx } from "../ctx.ts";
import type { AppEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { newId } from "../ids.ts";
import { requireAuth } from "../middleware/auth.ts";
import { idempotency } from "../middleware/idempotency.ts";
import { rateLimitByUser } from "../middleware/rateLimit.ts";
import { correctLine, hintFor, JournalUnavailable, journalWords, revealLine } from "../services/journal.ts";
import { validate } from "../validate.ts";
import { curriculumOf } from "../services/curriculum.ts";
import { stageById } from "../../shared/curriculum.ts";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 24 * 60 * 60;
type Row = typeof journalEntries.$inferSelect;
type Write = BatchItem<"sqlite">;

const toLine = (r: Row): JournalLine => ({
  id: r.id,
  position: r.position,
  english: r.english,
  french: r.french,
  mode: r.mode,
  attempt: r.attempt,
  hint: r.hint,
  correction: r.correction,
});

const lineBody = z.object({
  english: z.string().trim().min(1, { error: "Write the line in English first." }).max(400),
  mode: z.enum(["attempt", "hint", "reveal"]),
  attempt: z.string().trim().max(600).optional(),
});

const editBody = z.object({
  english: z.string().trim().min(1).max(400).optional(),
  mode: z.enum(["attempt", "hint", "reveal"]).optional(),
  attempt: z.string().trim().max(600).optional(),
});

function dateParam(raw: string): string {
  if (!DATE.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`))) {
    throw new AppError(400, "invalid_date", "That isn't a date (YYYY-MM-DD).");
  }
  return raw;
}

/** Runs the model for a line and turns failures into the error envelope. */
async function model<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof JournalUnavailable) throw new AppError(503, "journal_unavailable", "Correction isn't set up on this server yet.");
    if (err instanceof AiError) {
      console.error("journal model failed", err.message);
      throw new AppError(503, "journal_failed", "Couldn't check that line just now. Try again.");
    }
    throw err;
  }
}

/** What a line needs from the model, given its mode and what the learner wrote. */
async function produce(ctx: Ctx, userId: string, english: string, mode: JournalLine["mode"], attempt: string | undefined) {
  if (mode === "reveal") {
    const { french, learn } = await model(() => revealLine(ctx, english));
    const { writes, added } = await journalWords(ctx, userId, learn);
    return { french, attempt: null, hint: null, correction: { fixes: [], explanation: null, added } satisfies JournalCorrection, writes };
  }
  if (mode === "hint" && !attempt) {
    // Step one of a hint: the nudge. The attempt comes back as an edit.
    const hint = await model(() => hintFor(ctx, english));
    return { french: null, attempt: null, hint, correction: null, writes: [] as Write[] };
  }
  if (!attempt) throw new AppError(400, "invalid_input", "Write your French for this line.", "attempt");
  // The grammar stage sets the correction's focus (PRD: the curriculum sets the focus, the journal applies it).
  const focus = stageById((await curriculumOf(ctx.db, userId)).stage).title;
  const result = await model(() => correctLine(ctx, english, attempt, focus));
  const { writes, added } = await journalWords(ctx, userId, result.learn);
  return {
    french: result.french,
    attempt,
    hint: undefined,
    correction: { fixes: result.fixes, explanation: result.explanation, added, left: result.left } satisfies JournalCorrection,
    writes,
  };
}

async function ownLine(ctx: Ctx, userId: string, id: string): Promise<Row> {
  const row = await ctx.db
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.id, id), eq(journalEntries.userId, userId)))
    .get();
  if (!row) throw new AppError(404, "line_not_found", "There's no such line.");
  return row;
}

export const journalRoutes = new Hono<AppEnv>()
  .use(requireAuth)
  .use(idempotency)
  .get("/", async (c) => {
    const { ctx, user } = c.var;
    const rows = await ctx.db
      .select({ date: journalEntries.entryDate, correction: journalEntries.correction })
      .from(journalEntries)
      .where(eq(journalEntries.userId, user.id))
      .orderBy(desc(journalEntries.entryDate))
      .all();
    const days = new Map<string, { date: string; lines: number; fixes: number }>();
    for (const r of rows) {
      const d = days.get(r.date) ?? { date: r.date, lines: 0, fixes: 0 };
      d.lines += 1;
      d.fixes += (r.correction?.fixes.length ?? 0) + (r.correction?.left ? 1 : 0);
      days.set(r.date, d);
    }
    return c.json({ days: [...days.values()] } satisfies JournalIndex, 200);
  })
  .get("/:date", async (c) => {
    const { ctx, user } = c.var;
    const date = dateParam(c.req.param("date"));
    const rows = await ctx.db
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.userId, user.id), eq(journalEntries.entryDate, date)))
      .orderBy(asc(journalEntries.position))
      .all();
    return c.json({ date, lines: rows.map(toLine) } satisfies JournalDay, 200);
  })
  .post("/:date/lines", rateLimitByUser("journal", 300, DAY), validate("json", lineBody), async (c) => {
    const { ctx, user } = c.var;
    const date = dateParam(c.req.param("date"));
    const { english, mode, attempt } = c.req.valid("json");
    const out = await produce(ctx, user.id, english, mode, attempt);
    const last = await ctx.db
      .select({ position: max(journalEntries.position) })
      .from(journalEntries)
      .where(and(eq(journalEntries.userId, user.id), eq(journalEntries.entryDate, date)))
      .get();
    const id = newId("jrn");
    const insert = ctx.db.insert(journalEntries).values({
      id,
      userId: user.id,
      entryDate: date,
      position: (last?.position ?? -1) + 1,
      english,
      french: out.french,
      mode,
      attempt: out.attempt,
      hint: out.hint ?? null,
      correction: out.correction,
      createdAt: Date.now(),
    });
    await ctx.tx([insert, ...out.writes] as [Write, ...Write[]]);
    return c.json({ line: toLine(await ownLine(ctx, user.id, id)) }, 201);
  })
  // Edit a line: the attempt after a hint, a changed mode, or new English. It's checked again.
  .patch("/lines/:id", rateLimitByUser("journal", 300, DAY), validate("json", editBody), async (c) => {
    const { ctx, user } = c.var;
    const row = await ownLine(ctx, user.id, c.req.param("id"));
    const body = c.req.valid("json");
    const english = body.english ?? row.english;
    const mode = body.mode ?? row.mode;
    const attempt = body.attempt ?? row.attempt ?? undefined;
    const out = await produce(ctx, user.id, english, mode, attempt);
    // Words added earlier stay added (they're in the pool); the newest ones are listed.
    const update = ctx.db
      .update(journalEntries)
      .set({ english, mode, french: out.french, attempt: out.attempt, hint: out.hint === undefined ? row.hint : out.hint, correction: out.correction })
      .where(eq(journalEntries.id, row.id));
    await ctx.tx([update, ...out.writes] as [Write, ...Write[]]);
    return c.json({ line: toLine(await ownLine(ctx, user.id, row.id)) }, 200);
  })
  // Undo a word the journal added: only a new one nobody has reviewed yet.
  .delete("/lines/:id/words/:wordId", async (c) => {
    const { ctx, user } = c.var;
    const row = await ownLine(ctx, user.id, c.req.param("id"));
    const wordId = c.req.param("wordId");
    const entry = row.correction?.added.find((a) => a.wordId === wordId);
    if (!entry?.isNew) throw new AppError(404, "word_not_added", "That word wasn't added by this line.");
    const seen = await ctx.db
      .select({ id: reviews.id })
      .from(reviews)
      .where(and(eq(reviews.userId, user.id), eq(reviews.wordId, wordId)))
      .get();
    if (seen) throw new AppError(409, "word_reviewed", "You've already reviewed that word, so it stays in your pool.");
    const correction: JournalCorrection = { ...row.correction!, added: row.correction!.added.filter((a) => a.wordId !== wordId) };
    await ctx.tx([
      ctx.db
        .delete(userWords)
        .where(and(eq(userWords.userId, user.id), eq(userWords.wordId, wordId), eq(userWords.origin, "journal"))),
      ctx.db.update(journalEntries).set({ correction }).where(eq(journalEntries.id, row.id)),
    ]);
    return c.json({ line: toLine({ ...row, correction }) }, 200);
  });
