// The M3 gate, measured: the run of sessions answered aloud, and the
// diagnoses a learner was shown, kept for the spot-check.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Card } from "../src/shared/cards.ts";
import type { AnswerResult, JournalStats, SessionView, SpeakingStats } from "../src/shared/types.ts";
import { fakeAi, newLearner, RETROUVER } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;

const speaking = (wordId: string) => ({ wordId, rung: 4, type: "production", prompt: "x", lemma: "x", translation: "x", pos: "verb", gender: null });
const reading = (wordId: string) => ({ wordId, rung: 1, type: "recognition", prompt: "x", choices: ["a", "b"], answerIndex: 0, pos: "verb", gender: null });

async function seedSession(userId: string, id: string, forDate: string, slot: string, cards: unknown[], modes: (string | null)[]) {
  await env.DB.prepare("INSERT INTO sessions_generated (id, user_id, slot, for_date, cards, started_at, completed_at) VALUES (?, ?, ?, ?, ?, 1, 2)")
    .bind(id, userId, slot, forDate, JSON.stringify(cards))
    .run();
  for (const [i, mode] of modes.entries()) {
    if (mode === null) continue;
    // 09:00 UTC on that day: a morning answer.
    await env.DB.prepare("INSERT INTO reviews (id, user_id, word_id, session_id, rung, grade, answer_mode, created_at) VALUES (?, ?, ?, ?, 4, 3, ?, ?)")
      .bind(`${id}_r${i}`, userId, (cards[i] as { wordId: string }).wordId, id, mode, Date.parse(`${forDate}T09:00:00Z`))
      .run();
  }
}

describe("GET /stats/speaking", () => {
  it("counts the run of sessions answered aloud, newest first, skipping sessions with no speaking cards", async () => {
    const me = await newLearner(null);
    const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
    await seedSession(user.id, "s_old", "2026-12-01", "morning", [speaking("w1")], ["typed"]); // ends the run
    await seedSession(user.id, "s_mid", "2026-12-02", "morning", [speaking("w1"), speaking("w2")], ["spoken", "spoken"]);
    await seedSession(user.id, "s_read", "2026-12-03", "morning", [reading("w1")], [null]); // no speaking cards
    await seedSession(user.id, "s_new", "2026-12-03", "midday", [speaking("w2")], ["spoken"]);

    const stats = await json<SpeakingStats>(await me.call("/stats/speaking"));
    expect(stats.gate).toEqual({ streak: 2, needed: 20 });
    expect(stats.total).toEqual({ spoken: 3, typed: 1, skipped: 0 });
    expect(stats.byPart.morning).toEqual({ spoken: 3, typed: 1, skipped: 0 });
    expect(stats.byPart.evening).toEqual({ spoken: 0, typed: 0, skipped: 0 });
  });

  it("keeps what the learner was told with each graded answer, and lists it for the spot-check", async () => {
    const grade = () => ({
      usesWord: true, subject: null, tense: null, meaningInSentence: "to meet", sense: "similar_french_word",
      mixedUpWith: "rencontrer", mistake: null, explanation: "That's rencontrer.", corrected: "j'ai rencontré une amie", example: null,
    });
    const me = await newLearner(fakeAi({ retrouver: RETROUVER }, {}, {}, { generate: () => { throw new Error("none"); }, grade }));
    await me.call("/dumps", { body: { text: "retrouver" } });
    const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
    await env.DB.prepare("UPDATE user_words SET rung = 4, reps = 3, interval_days = 15 WHERE user_id = ?").bind(user.id).run();
    const { session } = await json<{ session: SessionView }>(await me.call("/sessions/morning/start", { body: {} }));
    const card = session.cards[0] as Card;
    await json<AnswerResult>(await me.call(`/sessions/${session.id}/answer`, { body: { wordId: card.wordId, text: "j'ai retrouvé une amie", mode: "spoken" } }));

    const stats = await json<SpeakingStats>(await me.call("/stats/speaking"));
    expect(stats.diagnoses).toHaveLength(1);
    expect(stats.diagnoses[0]).toMatchObject({
      lemma: "retrouver",
      rung: 4,
      answer: "j'ai retrouvé une amie",
      errorKind: "confused_pair",
      diagnosis: { explanation: "That's rencontrer.", corrected: "j'ai rencontré une amie", mixedUpWith: "rencontrer" },
    });
  });
});

describe("GET /stats/journal", () => {
  const SOUVENIR = { kind: "word", lemma: "se souvenir", pos: "verb", gender: null, translation: "to remember", gloss: null, usageNote: null, distractors: ["to arrive", "to suffer", "to leave"] };
  const ai = () =>
    fakeAi({ "se souvenir": SOUVENIR }, {}, {}, {
      grade: (user) => {
        const { attempt } = JSON.parse(user) as { attempt: string };
        return attempt.includes("rappelé")
          ? { french: "Le patron s'est souvenu de mon nom.", fixes: [{ wrong: "a rappelé", right: "s'est souvenu de" }], explanation: "x", learn: [{ lemma: "se souvenir", pos: "verb" }] }
          : { french: attempt, fixes: [], explanation: null, learn: [] };
      },
      generate: () => ({ french: "Bonjour.", learn: [] }),
    });

  it("counts days written yourself, not shown ones, and journal words once seen in a real session", async () => {
    const me = await newLearner(ai());
    await me.call("/journal/2026-12-07/lines", { body: { english: "Hello.", mode: "reveal" } }); // shown: doesn't count
    await me.call("/journal/2026-12-08/lines", { body: { english: "The owner remembered my name.", mode: "attempt", attempt: "Le patron a rappelé mon nom." } });
    await me.call("/journal/2026-12-08/lines", { body: { english: "Good.", mode: "attempt", attempt: "Bien." } });

    let stats = await json<JournalStats>(await me.call("/stats/journal"));
    expect(stats.entries).toEqual({ count: 1, needed: 10, days: [{ date: "2026-12-08", lines: 2 }] });
    expect(stats.words).toEqual({ seen: 0, needed: 5, list: [{ lemma: "se souvenir", seen: false }] });

    // Practice doesn't count; a daily session does.
    await me.call("/sessions/practice/start", { body: {} });
    const { session } = await json<{ session: SessionView }>(await me.call("/sessions/morning/start", { body: {} }));
    const card = session.cards[0] as Card;
    await me.call(`/sessions/${session.id}/answer`, { body: { wordId: card.wordId, dontKnow: true } });
    stats = await json<JournalStats>(await me.call("/stats/journal"));
    expect(stats.words).toMatchObject({ seen: 1, list: [{ lemma: "se souvenir", seen: true }] });
  });
});
