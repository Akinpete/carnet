// M3: rung 5 asks for a sentence in a given tense and person, rotating
// through the combinations a word has practised least.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { AiError } from "../src/server/ai.ts";
import { PERSONS, TENSES, type Card } from "../src/shared/cards.ts";
import type { AnswerResult, SessionView } from "../src/shared/types.ts";
import { fakeAi, newLearner, RETROUVER } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;
type Inflection = Extract<Card, { type: "inflection" }>;

/** The model reports what it saw; tests choose what that is per answer. */
function describer(byAnswer: Record<string, { tense: string; subject: string }>) {
  return (user: string) => {
    const { answer } = JSON.parse(user) as { answer: string };
    const seen = byAnswer[answer];
    if (!seen) throw new AiError("stalled", true);
    return {
      usesWord: true,
      ...seen,
      meaningInSentence: "to find again",
      sense: "correct",
      mixedUpWith: null,
      mistake: null,
      explanation: null,
      corrected: null,
      example: { fr: "Nous avons retrouvé nos clés.", en: "We found our keys." },
    };
  };
}

async function atRungFive(byAnswer: Record<string, { tense: string; subject: string }> = {}) {
  const me = await newLearner(fakeAi({ retrouver: RETROUVER }, {}, {}, { grade: describer(byAnswer) }));
  await me.call("/dumps", { body: { text: "retrouver" } });
  const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
  await env.DB.prepare("UPDATE user_words SET rung = 5, reps = 4, interval_days = 30 WHERE user_id = ?").bind(user.id).run();
  // At grammar stage 4, so présent, futur proche and passé composé are unlocked for rung 5.
  await env.DB.prepare("INSERT INTO curriculum_state (user_id, stage, credits, stage_started_at, updated_at) VALUES (?, 4, '{}', 0, 0)").bind(user.id).run();
  return { me, userId: user.id };
}

const start = async (me: Awaited<ReturnType<typeof newLearner>>) =>
  (await json<{ session: SessionView }>(await me.call("/sessions/morning/start", { body: {} }))).session;

describe("rung 5: inflection", () => {
  it("asks for the word in a tense and a person from the beginner set", async () => {
    const { me } = await atRungFive();
    const card = (await start(me)).cards[0] as Inflection;
    expect(card).toMatchObject({ rung: 5, type: "inflection", lemma: "retrouver" });
    expect(["present", "futur_proche", "passe_compose"]).toContain(card.tense); // only what stage 4 has unlocked
    expect(PERSONS).toContain(card.person);
  });

  it("records nothing when the model stalls, so the card can be tried again", async () => {
    const { me } = await atRungFive({});
    const session = await start(me);
    const card = session.cards[0] as Inflection;
    const res = await me.call(`/sessions/${session.id}/answer`, { body: { wordId: card.wordId, text: "une phrase", mode: "spoken" } });
    expect(res.status).toBe(503);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM reviews WHERE session_id = ?").bind(session.id).first()).toEqual({ n: 0 });
  });

  it("holds the rung when the tense is off, and says what was asked", async () => {
    const { me, userId } = await atRungFive({ "nous retrouvons nos clés": { tense: "présent", subject: "nous" } });
    // Make the next card ask for passé composé with nous: every other combination has been practised once.
    for (const t of TENSES) {
      for (const p of PERSONS) {
        if (t === "passe_compose" && p === "nous") continue;
        await env.DB.prepare(
          "INSERT INTO reviews (id, user_id, word_id, rung, grade, asked_for, created_at) SELECT ?, ?, word_id, 5, 3, ?, 0 FROM user_words WHERE user_id = ?",
        )
          .bind(`rev_seed_${t}_${p.replace("/", "_")}`, userId, `${t}|${p}`, userId)
          .run();
      }
    }
    const session = await start(me);
    const card = session.cards[0] as Inflection;
    expect(card).toMatchObject({ tense: "passe_compose", person: "nous" }); // the one never asked

    const result = await json<AnswerResult>(
      await me.call(`/sessions/${session.id}/answer`, { body: { wordId: card.wordId, text: "nous retrouvons nos clés", mode: "spoken" } }),
    );
    // A grammar mistake doesn't touch the word's schedule (M5): it counts against the grammar gate instead.
    expect(result).toMatchObject({ correct: false, judged: { errorKind: "wrong_tense" }, next: { rung: 5, intervalDays: 30 } });
    expect(result.judged?.explanation).toContain("passé composé");
    const row = await env.DB.prepare("SELECT grade, asked_for, error_kind FROM reviews WHERE session_id = ?").bind(session.id).first();
    expect(row).toEqual({ grade: 1, asked_for: "passe_compose|nous", error_kind: "wrong_tense" });
  });

  it("passes when the sentence matches, and the word stays at the top rung", async () => {
    const { me, userId } = await atRungFive({ "nous avons retrouvé nos clés": { tense: "passé composé", subject: "nous" } });
    for (const t of TENSES) {
      for (const p of PERSONS) {
        if (t === "passe_compose" && p === "nous") continue;
        await env.DB.prepare(
          "INSERT INTO reviews (id, user_id, word_id, rung, grade, asked_for, created_at) SELECT ?, ?, word_id, 5, 3, ?, 0 FROM user_words WHERE user_id = ?",
        )
          .bind(`rev_pass_${t}_${p.replace("/", "_")}`, userId, `${t}|${p}`, userId)
          .run();
      }
    }
    const session = await start(me);
    const card = session.cards[0] as Inflection;
    const result = await json<AnswerResult>(
      await me.call(`/sessions/${session.id}/answer`, { body: { wordId: card.wordId, text: "nous avons retrouvé nos clés", mode: "spoken" } }),
    );
    expect(result).toMatchObject({ correct: true, judged: { errorKind: null }, next: { rung: 5 } });
  });
});
