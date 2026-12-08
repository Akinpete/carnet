// M3: after a confused-pair mistake, the word's next card sets the two words
// side by side and asks which fits two gaps. Graded on the device.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { AiError } from "../src/server/ai.ts";
import { contrastChoice, type Card } from "../src/shared/cards.ts";
import type { AnswerResult, SessionView } from "../src/shared/types.ts";
import { fakeAi, newLearner, RETROUVER, type Client } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;
type Contrast = Extract<Card, { type: "contrast" }>;

const CONTENT = {
  other: { lemma: "rencontrer", translation: "to meet for the first time" },
  difference: "Use retrouver for someone or something you already knew, rencontrer for a first meeting.",
  items: [
    { fr: "J'ai ___ mes clés sous le canapé.", wordForm: "retrouvé", otherForm: "rencontré", answer: "word", en: "I found my keys under the sofa." },
    { fr: "À la fête, j'ai ___ une fille très sympa.", wordForm: "retrouvé", otherForm: "rencontré", answer: "other", en: "At the party I met a very nice girl." },
  ],
};

async function learner(generate: (user: string) => unknown, grade?: (user: string) => unknown) {
  const me = await newLearner(fakeAi({ retrouver: RETROUVER }, {}, {}, { generate, ...(grade ? { grade } : {}) }));
  await me.call("/dumps", { body: { text: "retrouver" } });
  const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
  return { me, userId: user.id };
}

const start = async (me: Client) => (await json<{ session: SessionView }>(await me.call("/sessions/morning/start", { body: {} }))).session;
const state = (userId: string) => env.DB.prepare("SELECT rung, contrast_with FROM user_words WHERE user_id = ?").bind(userId).first();

describe("contrast cards", () => {
  it("remember the word a learner confused, from a spoken sentence", async () => {
    const grade = () => ({
      usesWord: true, subject: "je", tense: "passé composé", meaningInSentence: "to meet", sense: "similar_french_word",
      mixedUpWith: "rencontrer", mistake: null, explanation: "That's rencontrer.", corrected: null, example: null,
    });
    const { me, userId } = await learner(() => CONTENT, grade);
    await env.DB.prepare("UPDATE user_words SET rung = 4, reps = 3, interval_days = 15 WHERE user_id = ?").bind(userId).run();
    const session = await start(me);
    const card = session.cards[0] as Card;
    const result = await json<AnswerResult>(
      await me.call(`/sessions/${session.id}/answer`, { body: { wordId: card.wordId, text: "j'ai retrouvé une nouvelle amie", mode: "spoken" } }),
    );
    expect(result).toMatchObject({ correct: false, judged: { errorKind: "confused_pair" } });
    expect(await state(userId)).toEqual({ rung: 3, contrast_with: "rencontrer" });
  });

  it("replace the word's usual card with the pair, and clear once both gaps are right", async () => {
    const { me, userId } = await learner(() => CONTENT);
    await env.DB.prepare("UPDATE user_words SET rung = 3, reps = 2, interval_days = 6, contrast_with = 'rencontrer' WHERE user_id = ?").bind(userId).run();
    const session = await start(me);
    const card = session.cards[0] as Contrast;
    expect(card).toMatchObject({ type: "contrast", rung: 3, lemma: "retrouver", other: { lemma: "rencontrer" } });
    expect(card.items.map((i) => i.choices[i.answerIndex])).toEqual(["retrouvé", "rencontré"]);

    const right = contrastChoice(card.items[0]!.answerIndex, card.items[1]!.answerIndex);
    const result = await json<AnswerResult>(await me.call(`/sessions/${session.id}/answer`, { body: { wordId: card.wordId, choice: right } }));
    expect(result).toMatchObject({ correct: true, next: { rung: 3 } }); // a pass holds the rung
    expect(await state(userId)).toEqual({ rung: 3, contrast_with: null });
  });

  it("keep the pair when a gap is wrong, without a second drop", async () => {
    const { me, userId } = await learner(() => CONTENT);
    await env.DB.prepare("UPDATE user_words SET rung = 3, reps = 2, interval_days = 6, contrast_with = 'rencontrer' WHERE user_id = ?").bind(userId).run();
    const session = await start(me);
    const card = session.cards[0] as Contrast;
    const wrong = contrastChoice(1 - card.items[0]!.answerIndex, card.items[1]!.answerIndex);
    const result = await json<AnswerResult>(await me.call(`/sessions/${session.id}/answer`, { body: { wordId: card.wordId, choice: wrong } }));
    expect(result).toMatchObject({ correct: false, next: { rung: 3, intervalDays: 1 } });
    expect(await state(userId)).toEqual({ rung: 3, contrast_with: "rencontrer" });
  });

  it("fall back to the usual card when the pair can't be made, or comes back unusable", async () => {
    const failing = await learner(() => {
      throw new AiError("down", true);
    });
    await env.DB.prepare("UPDATE user_words SET contrast_with = 'rencontrer' WHERE user_id = ?").bind(failing.userId).run();
    expect((await start(failing.me)).cards[0]).toMatchObject({ type: "recognition" });

    const sameWay = await learner(() => ({ ...CONTENT, items: [CONTENT.items[0], CONTENT.items[0]] }));
    await env.DB.prepare("UPDATE user_words SET contrast_with = 'rencontrer' WHERE user_id = ?").bind(sameWay.userId).run();
    expect((await start(sameWay.me)).cards[0]).toMatchObject({ type: "recognition" });
  });
});
