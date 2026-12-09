// M4: translation cards. A sentence from two or three pool words, either way;
// each word is graded and scheduled on its own.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { AiError } from "../src/server/ai.ts";
import { formOf, wordResultsFromCorrection } from "../src/server/services/translation.ts";
import type { Card } from "../src/shared/cards.ts";
import type { AnswerResult, SessionView, TodayView } from "../src/shared/types.ts";
import { fakeAi, GREVE, newLearner, RETROUVER, type Client } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;
type Translation = Extract<Card, { type: "translation" }>;

const FR = "J'ai retrouvé mes clés pendant la grève.";
const EN = "I found my keys again during the strike.";

function model(opts: { failSentence?: boolean } = {}) {
  return fakeAi({ retrouver: RETROUVER, grève: GREVE }, {}, {}, {
    generate: (user, system) => {
      if (system.includes("practice sentence")) {
        if (opts.failSentence) throw new AiError("down", true);
        return { fr: FR, en: EN, forms: ["retrouvé", "la grève"] };
      }
      // Example sentences for rung 3 words without one.
      return { examples: user.split("\n").map((l) => ({ lemma: l.split(" (")[0], fr: "Une phrase d'exemple ici.", form: null })) };
    },
    grade: (user, system) => {
      const body = JSON.parse(user) as { answer?: string; attempt?: string };
      if (system.includes("English translation of a French sentence")) {
        // FR → EN: right on retrouver, wrong on la grève.
        return { targets: [{ lemma: "retrouver", verdict: "right" }, { lemma: "la grève", verdict: "wrong" }], explanation: "La grève is a strike." };
      }
      // EN → FR, corrected like a journal line.
      const attempt = body.attempt ?? "";
      return attempt.includes("retrouver mes")
        ? { french: FR, fixes: [{ wrong: "retrouver", right: "retrouvé" }], explanation: "After ai, a participle.", learn: [] }
        : { french: attempt, fixes: [], explanation: null, learn: [] };
    },
  });
}

async function withWordsAtRungThree(ai: ReturnType<typeof model>) {
  const me = await newLearner(ai);
  await me.call("/dumps", { body: { text: "retrouver" } });
  await me.call("/dumps", { body: { text: "grève" } });
  const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
  await env.DB.prepare("UPDATE user_words SET rung = 3, reps = 2, interval_days = 6 WHERE user_id = ?").bind(user.id).run();
  const { session } = await json<{ session: SessionView }>(await me.call("/sessions/morning/start", { body: {} }));
  return { me, userId: user.id, session };
}

const answer = (me: Client, s: SessionView, card: Card, text: string) =>
  me.call(`/sessions/${s.id}/answer`, { body: { wordId: card.wordId, text } }).then((r) => json<AnswerResult>(r));

describe("translation cards", () => {
  it("replace the words they practise with one sentence card", async () => {
    const { session } = await withWordsAtRungThree(model());
    expect(session.cards).toHaveLength(1);
    const card = session.cards[0] as Translation;
    expect(card).toMatchObject({ type: "translation", french: FR, words: [{ lemma: "retrouver", form: "retrouvé" }, { lemma: "la grève", form: "la grève" }] });
    expect(card.prompt).toBe(card.direction === "fr-en" ? FR : EN);
  });

  it("grade and schedule each word on its own, and count as one card answered", async () => {
    const { me, userId, session } = await withWordsAtRungThree(model());
    const card = session.cards[0] as Translation;
    const result = await answer(me, session, card, card.direction === "fr-en" ? "I found my keys during the storm" : "J'ai retrouver mes clés pendant la grève.");
    const rows = await env.DB.prepare("SELECT w.lemma, r.grade FROM reviews r JOIN words w ON w.id = r.word_id WHERE r.session_id = ? ORDER BY w.lemma").bind(session.id).all();
    if (card.direction === "fr-en") {
      expect(result.translation?.words).toEqual([{ lemma: "retrouver", grade: 3, errorKind: null }, { lemma: "la grève", grade: 0, errorKind: "forgot" }]);
      expect(rows.results).toEqual([{ lemma: "la grève", grade: 0 }, { lemma: "retrouver", grade: 3 }]);
    } else {
      // retrouver was there but in a fixed part (a form slip); la grève was right.
      expect(result.translation).toMatchObject({ corrected: FR, fixes: [{ wrong: "retrouver", right: "retrouvé" }] });
      expect(rows.results).toEqual([{ lemma: "la grève", grade: 3 }, { lemma: "retrouver", grade: 1 }]);
    }
    const moved = await env.DB.prepare("SELECT count(*) AS n FROM user_words WHERE user_id = ? AND interval_days != 6").bind(userId).first();
    // Both words rescheduled, except a form slip into French: a grammar mistake leaves the word's schedule alone (M5).
    expect(moved).toEqual({ n: card.direction === "fr-en" ? 2 : 1 });
    expect(await json<TodayView>(await me.call("/sessions/today"))).toMatchObject({ state: "completed", reviewedToday: 1 });
  });

  it("fall back to the usual cards when no sentence can be made", async () => {
    const { session } = await withWordsAtRungThree(model({ failSentence: true }));
    expect(session.cards.map((c) => c.type)).not.toContain("translation");
    expect(session.cards).toHaveLength(2);
  });
});

describe("wordResultsFromCorrection", () => {
  const card = { words: [{ wordId: "w1", lemma: "retrouver", translation: "", form: "retrouvé" }, { wordId: "w2", lemma: "la grève", translation: "", form: "la grève" }] } as Translation;

  it("fails a missing word, holds a word inside a fix, passes the rest", () => {
    // The right word in the wrong form: a slip that holds the rung.
    expect(wordResultsFromCorrection(card, "J'ai retrouver mes clés pendant la grève.", [{ wrong: "retrouver", right: "retrouvé" }])).toMatchObject([
      { lemma: "retrouver", grade: 1, errorKind: "wrong_form" },
      { lemma: "la grève", grade: 3 },
    ]);
    // A different word ("trouvé" for retrouvé) means the word itself was missed.
    expect(wordResultsFromCorrection(card, "J'ai trouvé mes clés pendant la grève.", [{ wrong: "trouvé", right: "retrouvé" }])).toMatchObject([
      { lemma: "retrouver", grade: 0, errorKind: "forgot" },
      { lemma: "la grève", grade: 3 },
    ]);
    expect(wordResultsFromCorrection(card, "J'ai pris mes clés.", [])).toMatchObject([{ grade: 0, errorKind: "forgot" }, { grade: 0, errorKind: "forgot" }]);
  });
});

describe("formOf", () => {
  it("matches each word to its form by stem, whatever order the model listed them in", () => {
    const sentence = "Actuellement, je ne retrouve pas mon vélo à cause de la grève.";
    const listed = ["Actuellement", "retrouve", "la grève"]; // sentence order, not word order
    expect(formOf("retrouver", listed, sentence)).toBe("retrouve");
    expect(formOf("la grève", listed, sentence)).toBe("la grève");
    expect(formOf("actuellement", listed, sentence)).toBe("Actuellement");
    expect(formOf("le patron", listed, sentence)).toBeNull();
    expect(formOf("retrouver", [], sentence)).toBe("retrouve");
  });
});
