// M5 add-on drills: built from the learner's own nouns, sentences and past
// mistakes; honest when there isn't enough yet.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { changedWords, nounAndArticle } from "../src/server/services/drills.ts";
import type { CurriculumView, DrillCard, DumpView, TransformCheck } from "../src/shared/types.ts";
import { extracted, fakeAi, FENETRE, GREVE, newLearner, OCCUPE, PATRON, RETROUVER, type Client } from "./helpers.ts";

const json = async <T>(res: Response) => (await res.json()) as T;
const TEXT = "Le patron m'a retrouvé une table près de la fenêtre.";

function model() {
  return fakeAi(
    { grève: GREVE, fenêtre: FENETRE, patron: PATRON, retrouver: RETROUVER, occupé: OCCUPE },
    { [TEXT]: extracted({ form: "patron", lemma: "le patron", pos: "noun" }, { form: "retrouvé", lemma: "retrouver", pos: "verb" }) },
    {},
    {
      generate: (user, system) => {
        if (system.includes("agreement practice")) return { items: [{ lemma: "occupé", fr: "La salle est ___ aujourd'hui.", answer: "occupée", en: "The room is taken today." }] };
        if (system.includes("collocation")) {
          return { items: [{ lemma: "la grève", fr: "Les ouvriers ___ la grève.", verb: "font", wrong: ["prennent", "font", "donnent", "mettent"], en: "The workers go on strike." }] };
        }
        return { examples: [] };
      },
      grade: (user, system) => {
        if (system.includes("transformation")) {
          const { answer } = JSON.parse(user) as { answer: string };
          return answer.includes("ne") ? { verdict: "right", suggestion: answer, explanation: null } : { verdict: "wrong", suggestion: "Le patron ne m'a pas retrouvé de table.", explanation: "Put ne … pas around the helper." };
        }
        return { french: "Je suis allé au marché.", fixes: [{ wrong: "ai allé", right: "suis allé" }], explanation: "Aller takes être.", learn: [] };
      },
    },
  );
}

const drill = (me: Client, kind: string) => me.call(`/curriculum/drills/${kind}`);

describe("add-on drills", () => {
  it("say what's missing when the pool can't support a drill yet", async () => {
    const me = await newLearner(model());
    const res = await drill(me, "gender");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { message: "Needs 3 nouns in your pool; you have 0." } });
    const view = await json<CurriculumView>(await me.call("/curriculum"));
    expect(view.drills.map((d) => [d.kind, d.available])).toEqual([
      ["gender", false],
      ["transform", false],
      ["mistakes", false],
      ["collocations", false],
    ]);
  });

  it("build gender and agreement from the learner's nouns and adjectives", async () => {
    const me = await newLearner(model());
    for (const w of ["grève", "fenêtre", "patron", "occupé"]) await me.call("/dumps", { body: { text: w } });
    const { cards } = await json<{ cards: DrillCard[] }>(await drill(me, "gender"));
    const genders = cards.filter((c) => c.kind === "gender").map((c) => c.kind === "gender" && [c.noun, c.answer]);
    expect(genders.sort()).toEqual([["fenêtre", "une"], ["grève", "une"], ["patron", "un"]].sort());
    expect(cards.find((c) => c.kind === "agree")).toMatchObject({ before: "La salle est ", after: " aujourd'hui.", answer: "occupée" });
  });

  it("offer the learner's own sentences to transform, and check them with the model", async () => {
    const me = await newLearner(model());
    const { dump } = await json<{ dump: DumpView }>(await me.call("/dumps", { body: { text: TEXT } }));
    await me.call(`/dumps/${dump.id}`);
    await me.call("/journal/2026-12-09/lines", { body: { english: "I'm going to the market.", mode: "attempt", attempt: "Je vais au marché." } });
    const { cards } = await json<{ cards: DrillCard[] }>(await drill(me, "transform"));
    expect(cards.map((c) => c.kind === "transform" && c.sentence).sort()).toEqual([TEXT, "Je vais au marché."].sort());
    const ok = await json<TransformCheck>(await me.call("/curriculum/transform", { body: { sentence: TEXT, change: "negative", answer: "Le patron ne m'a pas retrouvé de table." } }));
    expect(ok.verdict).toBe("right");
    const no = await json<TransformCheck>(await me.call("/curriculum/transform", { body: { sentence: TEXT, change: "negative", answer: "Le patron m'a retrouvé." } }));
    expect(no).toMatchObject({ verdict: "wrong", explanation: "Put ne … pas around the helper." });
  });

  it("bring back the learner's own past mistakes, with the words that were wrong", async () => {
    const me = await newLearner(model());
    await me.call("/journal/2026-12-09/lines", { body: { english: "I went to the market.", mode: "attempt", attempt: "J'ai allé au marché." } });
    const { cards } = await json<{ cards: DrillCard[] }>(await drill(me, "mistakes"));
    expect(cards).toEqual([{ kind: "mistake", sentence: "J'ai allé au marché.", wrong: ["ai allé"], corrected: "Je suis allé au marché.", explanation: "Aller takes être." }]);
  });

  it("leave out sentences that only missed a requested tense: those were correct French", async () => {
    const me = await newLearner(model());
    const { user } = await json<{ user: { id: string } }>(await me.call("/me"));
    const add = (id: string, answer: string, corrected: string, kind: string) =>
      env.DB.prepare("INSERT INTO reviews (id, user_id, word_id, rung, grade, error_kind, answer_text, diagnosis, created_at) VALUES (?, ?, 'w', 5, 1, ?, ?, ?, 1)")
        .bind(id, user.id, kind, answer, JSON.stringify({ explanation: "x", corrected, mixedUpWith: null, meaning: null }))
        .run();
    await add("r1", "J'ai retrouvé mes clés hier.", "Je retrouve mes clés.", "wrong_tense");
    await add("r2", "Elle a retrouvée son chat.", "Elle a retrouvé son chat.", "wrong_form");
    const { cards } = await json<{ cards: DrillCard[] }>(await drill(me, "mistakes"));
    expect(cards.map((c) => c.kind === "mistake" && c.sentence)).toEqual(["Elle a retrouvée son chat."]);
  });

  it("make collocation choices without duplicating the right verb", async () => {
    const me = await newLearner(model());
    for (const w of ["grève", "fenêtre", "patron"]) await me.call("/dumps", { body: { text: w } });
    const { cards } = await json<{ cards: DrillCard[] }>(await drill(me, "collocations"));
    const c = cards[0];
    if (c?.kind !== "collocation") throw new Error("expected a collocation");
    expect(c.choices).toHaveLength(4);
    expect(new Set(c.choices).size).toBe(4);
    expect(c.choices[c.answerIndex]).toBe("font");
  });
});

describe("helpers", () => {
  it("separate a noun from its article", () => {
    expect(nounAndArticle("la grève", "f")).toEqual({ noun: "grève", answer: "une" });
    expect(nounAndArticle("l'hôtel", "m")).toEqual({ noun: "hôtel", answer: "un" });
    expect(nounAndArticle("retrouver", null)).toBeNull();
  });

  it("find the words a correction changed", () => {
    expect(changedWords("elle a retrouvée son chat", "elle a retrouvé son chat")).toEqual(["retrouvée"]);
    expect(changedWords("Il y a un grève demain.", "Il y a une grève demain.")).toEqual(["un"]);
    expect(changedWords("Bonjour.", "Bonjour")).toEqual([]);
  });
});

