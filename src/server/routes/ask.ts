// Ask (M6; canvas Ask, AskDays, AskDesktop): chats about a card, a journal
// page, or anything in French. Replies stream as newline-delimited JSON events. A
// reply never touches a word's schedule; words join the pool only when the
// learner taps "+ Pool".
import { and, asc, desc, eq, gt } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { askChats, askMessages, journalEntries, users, userWords, words } from "../../db/schema.sqlite.ts";
import { ASK_DAILY, type AskChat, type AskChatSummary, type AskEvent, type AskIndex, type AskMessage } from "../../shared/ask.ts";
import { AiError } from "../ai.ts";
import type { AppEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { newId } from "../ids.ts";
import { todayIn } from "../lib/dates.ts";
import { requireAuth } from "../middleware/auth.ts";
import { idempotency } from "../middleware/idempotency.ts";
import { rateLimitByUser } from "../middleware/rateLimit.ts";
import {
  ASK_SYSTEM,
  askAi,
  blockLemmas,
  checkQuizAnswer,
  contextForCard,
  history,
  inPool,
  journalPage,
  learnerSection,
  poolSent,
  messageOf,
  parseReply,
  startersFor,
  visibleSoFar,
} from "../services/ask.ts";
import { lookUpOne } from "../services/enrich.ts";
import { NEW_WORD } from "../services/scheduler.ts";
import { validate } from "../validate.ts";

const DAY = 24 * 60 * 60;

const newChat = z.union([
  z.object({ sessionId: z.string().min(1).max(80), wordId: z.string().min(1).max(80) }),
  z.object({ journalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
  z.object({}).strict(),
]);
const messageBody = z.object({
  id: z.string().uuid(),
  text: z.string().trim().min(1, { error: "Write a question." }).max(1000),
});
const poolBody = z.object({ fr: z.string().trim().min(1).max(60) });
const quizBody = z.object({
  english: z.string().trim().min(1).max(200),
  model: z.string().trim().min(1).max(200),
  answer: z.string().trim().min(1, { error: "Say or type your French." }).max(300),
});

type ChatRow = typeof askChats.$inferSelect;

const summaryOfPage = (lines: { fixes: unknown[]; leftOut: unknown }[]) => ({
  lines: lines.length,
  fixes: lines.reduce((n, l) => n + l.fixes.length + (l.leftOut ? 1 : 0), 0),
});

const summaryOf = (row: ChatRow): AskChatSummary => ({
  id: row.id,
  title: row.title ?? (row.context ? row.context.lemma : row.journalDate ? "Your journal page" : "A question"),
  origin: row.origin,
  lemma: row.context?.lemma ?? null,
  journalDate: row.journalDate,
  preview: row.preview,
  count: row.messageCount,
  day: row.day,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

async function today(db: AppEnv["Variables"]["ctx"]["db"], userId: string) {
  const user = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).get();
  return todayIn(user?.timezone ?? "UTC");
}

async function chatOf(c: { var: AppEnv["Variables"] }, id: string): Promise<ChatRow> {
  const { ctx, user } = c.var;
  const row = await ctx.db.select().from(askChats).where(and(eq(askChats.id, id), eq(askChats.userId, user.id))).get();
  if (!row) throw new AppError(404, "chat_not_found", "There's no such chat.");
  return row;
}

/** Words and tables already in the pool show "In your pool" instead of "+ Pool". */
async function annotate(db: AppEnv["Variables"]["ctx"]["db"], userId: string, messages: AskMessage[]) {
  const have = await inPool(db, userId, messages.flatMap((m) => blockLemmas(m.blocks)));
  return { messages, inPool: [...have] };
}

export const askRoutes = new Hono<AppEnv>()
  .use(requireAuth)
  .get("/chats", async (c) => {
    const { ctx, user } = c.var;
    const rows = await ctx.db
      .select()
      .from(askChats)
      .where(and(eq(askChats.userId, user.id), gt(askChats.messageCount, 0)))
      .orderBy(desc(askChats.updatedAt))
      .limit(200)
      .all();
    const body: AskIndex = { today: await today(ctx.db, user.id), chats: rows.map(summaryOf) };
    return c.json(body, 200);
  })
  .get("/chats/:id", async (c) => {
    const { ctx, user } = c.var;
    const row = await chatOf(c, c.req.param("id"));
    const rows = await ctx.db.select().from(askMessages).where(eq(askMessages.chatId, row.id)).orderBy(asc(askMessages.createdAt)).all();
    const { messages, inPool: have } = await annotate(ctx.db, user.id, rows.map(messageOf));
    const added = await ctx.db
      .select({ wordId: userWords.wordId, lemma: words.lemma })
      .from(userWords)
      .innerJoin(words, eq(words.id, userWords.wordId))
      .where(and(eq(userWords.userId, user.id), eq(userWords.sourceChatId, row.id)))
      .all();
    const last = [...messages].reverse().find((m) => m.role === "carnet");
    const { count: _, ...summary } = summaryOf(row);
    const body: AskChat = {
      ...summary,
      context: row.context,
      messages,
      starters: last ? last.chips : startersFor(row.context, !!row.journalDate),
      added,
      inPool: have,
      poolSent: await poolSent(ctx.db, user.id, row.context),
      journal: row.journalDate ? summaryOfPage(await journalPage(ctx.db, user.id, row.journalDate)) : null,
    };
    return c.json(body, 200);
  })
  .use(idempotency)
  // A chat from a card (one per answered card: a second tap reopens it), from a
  // journal page (one per day, likewise), or a free one.
  .post("/chats", validate("json", newChat), async (c) => {
    const { ctx, user } = c.var;
    const body = c.req.valid("json");
    const now = Date.now();
    if ("sessionId" in body) {
      const existing = await ctx.db
        .select({ id: askChats.id })
        .from(askChats)
        .where(and(eq(askChats.userId, user.id), eq(askChats.sessionId, body.sessionId), eq(askChats.wordId, body.wordId)))
        .get();
      if (existing) return c.json({ id: existing.id }, 200);
      const context = await contextForCard(ctx, user.id, body.sessionId, body.wordId);
      if (!context) throw new AppError(409, "not_answered", "Answer the card first, then ask about it.");
      const id = newId("ask");
      await ctx.db.insert(askChats).values({
        id,
        userId: user.id,
        title: null,
        origin: context.correct ? "passed" : "missed",
        sessionId: body.sessionId,
        wordId: body.wordId,
        context,
        day: await today(ctx.db, user.id),
        preview: null,
        messageCount: 0,
        createdAt: now,
        updatedAt: now,
      });
      return c.json({ id }, 201);
    }
    if ("journalDate" in body) {
      const existing = await ctx.db
        .select({ id: askChats.id })
        .from(askChats)
        .where(and(eq(askChats.userId, user.id), eq(askChats.journalDate, body.journalDate)))
        .get();
      if (existing) return c.json({ id: existing.id }, 200);
      const line = await ctx.db
        .select({ id: journalEntries.id })
        .from(journalEntries)
        .where(and(eq(journalEntries.userId, user.id), eq(journalEntries.entryDate, body.journalDate)))
        .get();
      if (!line) throw new AppError(409, "nothing_written", "Write a line first, then ask about the page.");
      const id = newId("ask");
      await ctx.db.insert(askChats).values({
        id,
        userId: user.id,
        title: null,
        origin: "journal",
        sessionId: null,
        wordId: null,
        context: null,
        journalDate: body.journalDate,
        day: await today(ctx.db, user.id),
        preview: null,
        messageCount: 0,
        createdAt: now,
        updatedAt: now,
      });
      return c.json({ id }, 201);
    }
    const id = newId("ask");
    await ctx.db.insert(askChats).values({
      id,
      userId: user.id,
      title: null,
      origin: "free",
      sessionId: null,
      wordId: null,
      context: null,
      day: await today(ctx.db, user.id),
      preview: null,
      messageCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    return c.json({ id }, 201);
  })
  .delete("/chats/:id", async (c) => {
    const { ctx } = c.var;
    const row = await chatOf(c, c.req.param("id"));
    // Words the chat added stay in the pool.
    await ctx.tx([ctx.db.delete(askMessages).where(eq(askMessages.chatId, row.id)), ctx.db.delete(askChats).where(eq(askChats.id, row.id))]);
    return c.json({ deleted: true }, 200);
  })
  // "+ Pool": the word goes through the normal lookup and into the pool, marked as from this chat.
  .post("/chats/:id/pool", rateLimitByUser("askpool", 200, DAY), validate("json", poolBody), async (c) => {
    const { ctx, user } = c.var;
    const row = await chatOf(c, c.req.param("id"));
    let found;
    try {
      found = await lookUpOne(ctx, c.req.valid("json").fr);
    } catch (err) {
      if (err instanceof AiError) throw new AppError(503, "lookup_failed", "Couldn't look that word up just now. Try again.");
      throw err;
    }
    if (!found.ok) {
      throw new AppError(400, "not_a_word", found.reason === "no_ai" ? "Looking words up isn't set up on this server." : "That doesn't look like one French word or phrase.");
    }
    const word = await ctx.db.select({ lemma: words.lemma }).from(words).where(eq(words.id, found.wordId)).get();
    const have = await ctx.db
      .select({ wordId: userWords.wordId })
      .from(userWords)
      .where(and(eq(userWords.userId, user.id), eq(userWords.wordId, found.wordId)))
      .get();
    if (!have) {
      await ctx.db
        .insert(userWords)
        .values({ ...NEW_WORD, userId: user.id, wordId: found.wordId, dueOn: await today(ctx.db, user.id), origin: "ask", sourceDumpId: null, sourceChatId: row.id, createdAt: Date.now() })
        .onConflictDoNothing({ target: [userWords.userId, userWords.wordId] });
    }
    return c.json({ wordId: found.wordId, lemma: word?.lemma ?? "", added: !have }, have ? 200 : 201);
  })
  // One quiz answer, checked like a card. Feedback only: nothing is recorded.
  .post("/quiz", rateLimitByUser("askquiz", 300, DAY), validate("json", quizBody), async (c) => {
    const ai = askAi(c.var.ctx);
    if (!ai) throw new AppError(503, "ask_unavailable", "Ask isn't set up on this server yet.");
    const { english, model, answer } = c.req.valid("json");
    try {
      return c.json(await checkQuizAnswer(ai, english, model, answer), 200);
    } catch (err) {
      if (err instanceof AiError) throw new AppError(503, "quiz_failed", "Couldn't check that just now. Try again.");
      throw err;
    }
  });

/**
 * Sending a message streams the reply, so it sits outside the idempotency
 * middleware (which buffers whole responses). The client's message id does
 * the same job: a resent message replays the stored reply.
 */
export const askStream = new Hono<AppEnv>()
  .use(requireAuth)
  .post("/chats/:id/messages", validate("json", messageBody), async (c) => {
    const { ctx, user } = c.var;
    const row = await chatOf(c, c.req.param("id"));
    const body = c.req.valid("json");
    const ndjson = (events: AskEvent[]) =>
      new Response(events.map((e) => JSON.stringify(e)).join("\n") + "\n", { headers: { "content-type": "application/x-ndjson" } });

    const resent = await ctx.db.select().from(askMessages).where(and(eq(askMessages.id, body.id), eq(askMessages.userId, user.id))).get();
    if (resent) {
      const reply = await ctx.db.select().from(askMessages).where(eq(askMessages.replyTo, body.id)).get();
      if (!reply) throw new AppError(409, "still_answering", "Still answering that one.");
      return ndjson([{ t: "done", message: messageOf(reply), title: row.title ?? "" }]);
    }

    const ai = askAi(ctx);
    if (!ai) throw new AppError(503, "ask_unavailable", "Ask isn't set up on this server yet.");

    // The daily cap counts only new messages, so a replay never uses it up.
    const window = Math.floor(Date.now() / (DAY * 1000));
    const capKey = `ratelimit:ask:${user.id}:${window}`;
    const sent = Number((await ctx.kv.get(capKey)) ?? "0");
    if (sent >= ASK_DAILY) throw new AppError(429, "rate_limited", `That's ${ASK_DAILY} questions today. Ask more tomorrow.`);
    await ctx.kv.put(capKey, String(sent + 1), { ttlSeconds: DAY });

    const prior = await ctx.db.select().from(askMessages).where(eq(askMessages.chatId, row.id)).orderBy(asc(askMessages.createdAt)).all();
    const learnerAt = Date.now();
    await ctx.db.insert(askMessages).values({
      id: body.id,
      chatId: row.id,
      userId: user.id,
      role: "learner",
      text: body.text,
      blocks: null,
      chips: null,
      replyTo: null,
      createdAt: learnerAt,
    });
    const system = `${ASK_SYSTEM}\n\n${await learnerSection(ctx, user.id, row.context, row.journalDate)}`;
    const messages = [...history(prior.map(messageOf)), { role: "user" as const, content: body.text }];

    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    // Not awaited: writes queue until read, so a learner who left never stalls the reply being stored.
    const emit = (e: AskEvent) => void writer.write(encoder.encode(`${JSON.stringify(e)}\n`)).catch(() => {});

    // Runs to the end even if the learner leaves: the reply is stored and shows when they come back.
    ctx.defer(async () => {
      let raw = "";
      let shown = 0;
      try {
        for await (const piece of ai.stream({ route: "ask", system, messages, maxTokens: 1200, timeoutMs: 60_000 })) {
          raw += piece;
          const visible = visibleSoFar(raw);
          if (visible.length > shown) {
            emit({ t: "text", d: visible.slice(shown) });
            shown = visible.length;
          }
        }
        const reply = parseReply(raw);
        if (!reply.text && reply.blocks.length === 0) throw new AiError("The model returned an empty reply.", true);
        const message: AskMessage = {
          id: newId("msg"),
          role: "carnet",
          text: reply.text,
          blocks: reply.blocks,
          chips: reply.chips,
          createdAt: Math.max(Date.now(), learnerAt + 1),
        };
        const title = row.title ?? reply.title ?? body.text.slice(0, 60);
        await ctx.tx([
          ctx.db.insert(askMessages).values({ ...message, chatId: row.id, userId: user.id, replyTo: body.id }),
          ctx.db
            .update(askChats)
            .set({ title, preview: reply.text.slice(0, 160) || null, messageCount: row.messageCount + 2, updatedAt: message.createdAt })
            .where(eq(askChats.id, row.id)),
        ]);
        emit({ t: "done", message, title });
      } catch (err) {
        console.error("ask reply failed", err);
        // The question stays; a retry sends it as a new message. Without a reply it isn't counted in the chat.
        await ctx.db.delete(askMessages).where(eq(askMessages.id, body.id));
        emit({ t: "error", code: "ask_failed", message: "Couldn't answer just now. Try again." });
      } finally {
        void writer.close().catch(() => {});
      }
    });

    return new Response(readable, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
  });
