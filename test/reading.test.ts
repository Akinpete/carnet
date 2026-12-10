// M7: reading practice. A passage from the pool; reading it changes nothing,
// each question names a word and counts as a rung 3 comprehension review of it.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { PassageAnswer, PassageView } from "../src/shared/types.ts";
import { fakeAi, GREVE, newLearner, PATRON, RETROUVER } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;

const TEXT =
  "Ce matin, les trains ne roulaient pas : c'était la grève. Léa est arrivée au bureau en retard. Son patron l'a retrouvée devant la porte, l'air inquiet.";

function passageModel(over: Record<string, unknown> = {}) {
  return (user: string, system: string) => {
    if (!system.includes("reading passages")) throw new Error("unexpected generate call");
    const { ask } = JSON.parse(user) as { ask: string[] };
    return {
      title: "Un matin de grève",
      passage: TEXT,
      used: [
        { lemma: "la grève", form: "grève" },
        { lemma: "le patron", form: "patron" },
        { lemma: "retrouver", form: "retrouvée" },
      ],
      newWords: [
        { lemma: "rouler", form: "roulaient", en: "to run (of trains)" },
        { lemma: "inquiet", form: "inquiet", en: "worried" },
        { lemma: "le dragon", form: "dragon", en: "dragon" }, // not in the text: dropped
      ],
      questions: [
        ...ask.map((lemma) => ({ lemma, question: `Que se passe-t-il avec « ${lemma} » ?`, choices: ["Bonne réponse", "Mauvaise", "Autre"], answer: 0 })),
        { lemma: "la licorne", question: "Une question hors sujet ?", choices: ["a", "b", "c"], answer: 0 },
      ],
      ...over,
    };
  };
}

async function learner(model = passageModel()) {
  const ai = fakeAi({ retrouver: RETROUVER, "la grève": GREVE, "le patron": PATRON }, {}, {}, { generate: model });
  const me = await newLearner(ai);
  for (const text of ["retrouver", "la grève", "le patron"]) await me.call("/dumps", { body: { text } });
  return me;
}

const setWord = (lemma: string, rung: number, dueOn: string) =>
  env.DB.prepare("UPDATE user_words SET rung = ?, reps = 2, interval_days = 6, due_on = ? WHERE word_id = (SELECT id FROM words WHERE lemma = ?)")
    .bind(rung, dueOn, lemma)
    .run();

describe("reading practice", () => {
  it("writes a passage from the pool, marking your words and the new ones", async () => {
    const me = await learner();
    await setWord("la grève", 3, "2000-01-01");
    const res = await me.call("/skills/reading", { body: {} });
    expect(res.status).toBe(200);
    const p = await json<PassageView>(res);
    expect(p.text).toBe(TEXT);
    expect(p.yours).toBe(3);
    expect(p.dueHere).toBe(1);
    expect(p.marks.filter((m) => m.kind === "new").map((m) => m.lemma)).toEqual(["rouler", "inquiet"]);
    // The due rung 3 word comes first and counts; the off-topic question is gone.
    expect(p.questions[0]).toMatchObject({ lemma: "la grève", counts: true });
    expect(p.questions.slice(1).map((q) => [q.lemma, q.counts]).sort()).toEqual([
      ["le patron", false],
      ["retrouver", false],
    ]);
    expect(JSON.stringify(p)).not.toContain('"answer');
  });

  it("moves a due rung 3 word's schedule on its question, and leaves the others as practice", async () => {
    const me = await learner();
    await setWord("la grève", 3, "2000-01-01");
    await setWord("le patron", 3, "2999-01-01");
    const p = await json<PassageView>(await me.call("/skills/reading", { body: {} }));
    const greve = p.questions.find((q) => q.lemma === "la grève")!;
    const patron = p.questions.find((q) => q.lemma === "le patron")!;

    const counted = await json<PassageAnswer>(await me.call(`/skills/reading/${p.sessionId}/answer`, { body: { wordId: greve.wordId, choice: 0 } }));
    expect(counted).toMatchObject({ correct: true, practice: false, next: { rung: 4 } });

    const practised = await json<PassageAnswer>(await me.call(`/skills/reading/${p.sessionId}/answer`, { body: { wordId: patron.wordId, choice: 2 } }));
    expect(practised).toMatchObject({ correct: false, answerIndex: 0, practice: true, next: { rung: 3, dueOn: "2999-01-01" } });

    const again = await me.call(`/skills/reading/${p.sessionId}/answer`, { body: { wordId: patron.wordId, choice: 0 } });
    expect(again.status).toBe(409);

    const rows = await env.DB.prepare("SELECT card_type, skill, rung, grade FROM reviews WHERE session_id = ? ORDER BY created_at").bind(p.sessionId).all();
    expect(rows.results).toEqual([
      { card_type: "comprehension", skill: "reading", rung: 3, grade: 3 },
      { card_type: "comprehension", skill: "reading", rung: 3, grade: 0 },
    ]);
  });

  it("needs three words, and the model", async () => {
    const short = await newLearner(fakeAi({ retrouver: RETROUVER }, {}, {}, { generate: passageModel() }));
    await short.call("/dumps", { body: { text: "retrouver" } });
    expect((await short.call("/skills/reading", { body: {} })).status).toBe(409);

    const noModel = await newLearner(null);
    expect((await noModel.call("/skills/reading", { body: {} })).status).toBe(503);
  });

  it("fails cleanly when no question survives", async () => {
    const me = await learner(passageModel({ questions: [{ lemma: "la licorne", question: "Une question ?", choices: ["a", "b", "c"], answer: 0 }] }));
    const res = await me.call("/skills/reading", { body: {} });
    expect(res.status).toBe(503);
  });

  it("asks only for the tenses the grammar stage has reached", async () => {
    let sent = "";
    const me = await learner((user, system) => {
      sent = user;
      return passageModel()(user, system);
    });
    await me.call("/skills/reading", { body: {} });
    expect(JSON.parse(sent).tenses).toEqual(["présent"]);
  });
});
