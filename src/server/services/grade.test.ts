// The rung 4 verdict is decided here from the model's observations, so the
// spec's rules are testable without a model.
import { describe, expect, it } from "vitest";
import { constraintMarkersMissing, decideProduction, judgementFrom } from "./grade.ts";

const seen = (over: Partial<Parameters<typeof decideProduction>[0]> = {}) => ({
  usesWord: true,
  meaningInSentence: "to find again",
  sense: "correct" as const,
  mixedUpWith: null,
  mistake: null,
  explanation: "Why.",
  corrected: "Fixed.",
  example: { fr: "J'ai retrouvé mes clés.", en: "I found my keys." },
  ...over,
});

describe("one thing worth knowing (the pass screen)", () => {
  it("comes through on a clean pass only", () => {
    const note = "Retrouver is for meeting by arrangement; a stranger is rencontrer.";
    expect(decideProduction(seen({ oneThing: note }), "to find again").oneThing).toBe(note);
    expect(decideProduction(seen({ oneThing: note, mistake: "gender", explanation: "x", corrected: "y" }), "to find again").oneThing).toBeUndefined();
    const right = judgementFrom({ verdict: "right", errorKind: null, mixedUpWith: null, meaning: "strike", explanation: null, oneThing: note }, "strike");
    expect(right.oneThing).toBe(note);
    const close = judgementFrom({ verdict: "close", errorKind: null, mixedUpWith: null, meaning: "strike", explanation: "x", oneThing: note }, "strike");
    expect(close.oneThing).toBeNull();
  });
});

describe("decideProduction", () => {
  it("passes a clean sentence and drops the fix it doesn't need", () => {
    expect(decideProduction(seen(), "to find again")).toMatchObject({ grade: 3, correct: true, close: false, errorKind: null, explanation: null, corrected: null });
  });

  it("passes slips in gender, agreement, prepositions and elision with a note (meaning over form)", () => {
    for (const mistake of ["gender", "agreement", "preposition", "elision", "other"] as const) {
      expect(decideProduction(seen({ mistake }), "x")).toMatchObject({ grade: 2, correct: true, close: true, errorKind: null, corrected: "Fixed." });
    }
  });

  it("holds the rung for a broken verb or a missed tense: grammar, not vocabulary", () => {
    expect(decideProduction(seen({ mistake: "conjugation" }), "x")).toMatchObject({ grade: 1, correct: false, errorKind: "wrong_form" });
    expect(decideProduction(seen({ mistake: "pronoun" }), "x")).toMatchObject({ grade: 1, errorKind: "wrong_form" });
  });

  it("fails the wrong word or the wrong sense, whatever the grammar", () => {
    expect(decideProduction(seen({ usesWord: false }), "x")).toMatchObject({ grade: 0, errorKind: "forgot" });
    expect(decideProduction(seen({ sense: "english_lookalike", mistake: "gender" }), "x")).toMatchObject({ grade: 0, errorKind: "false_cognate" });
    expect(decideProduction(seen({ sense: "similar_french_word" }), "x")).toMatchObject({ grade: 0, errorKind: "confused_pair" });
    expect(decideProduction(seen({ sense: "nonsense" }), "x")).toMatchObject({ grade: 0, errorKind: "unusable" });
  });
});

describe("decideProduction with a constraint (rung 5)", () => {
  const asked = { tense: "passe_compose" as const, person: "nous" as const };

  it("passes when the tense and subject match what was asked", () => {
    expect(decideProduction(seen({ tense: "passé composé", subject: "nous" }), "x", asked)).toMatchObject({ grade: 3, correct: true });
  });

  it("holds the rung when the tense or the subject is off, and says what was asked", () => {
    const tense = decideProduction(seen({ tense: "présent", subject: "nous", explanation: null }), "x", asked);
    expect(tense).toMatchObject({ grade: 1, errorKind: "wrong_tense", explanation: "This one asked for the passé composé. Your sentence is in the présent." });
    const person = decideProduction(seen({ tense: "passé composé", subject: "je", explanation: null }), "x", asked);
    expect(person).toMatchObject({ grade: 1, errorKind: "wrong_tense", explanation: "This one asked for “nous” as the subject. Its subject is “je”." });
  });

  it("reads the model's words loosely: elle and on are il/elle, accents or not", () => {
    const third = { tense: "futur_proche" as const, person: "il/elle" as const };
    expect(decideProduction(seen({ tense: "Futur Proche", subject: "elle" }), "x", third)).toMatchObject({ grade: 3 });
    expect(decideProduction(seen({ tense: "futur proche", subject: "on" }), "x", third)).toMatchObject({ grade: 3 });
    expect(decideProduction(seen({ tense: "futur simple", subject: "elle" }), "x", third)).toMatchObject({ grade: 1, errorKind: "wrong_tense" });
  });

  it("still fails the wrong word first, whatever the tense", () => {
    expect(decideProduction(seen({ usesWord: false, tense: "présent", subject: "je" }), "x", asked)).toMatchObject({ grade: 0, errorKind: "forgot" });
  });
});

describe("judgementFrom (rung 3)", () => {
  it("keeps the confused word only for a confused pair", () => {
    expect(judgementFrom({ verdict: "wrong", errorKind: "confused_pair", mixedUpWith: "rencontrer", meaning: "m", explanation: "x" }, "f")).toMatchObject({ mixedUpWith: "rencontrer" });
    expect(judgementFrom({ verdict: "wrong", errorKind: "forgot", mixedUpWith: "rencontrer", meaning: "m", explanation: "x" }, "f")).toMatchObject({ mixedUpWith: null });
  });

  it("maps right / close / wrong to 3 / 2 / 0, and a wrong without a kind to forgot", () => {
    expect(judgementFrom({ verdict: "right", errorKind: null, meaning: "found", explanation: "x" }, "f")).toMatchObject({ grade: 3, explanation: null });
    expect(judgementFrom({ verdict: "close", errorKind: null, meaning: null, explanation: "x" }, "f")).toMatchObject({ grade: 2, close: true, meaning: "f" });
    expect(judgementFrom({ verdict: "wrong", errorKind: null, meaning: "m", explanation: "x" }, "f")).toMatchObject({ grade: 0, errorKind: "forgot" });
  });
});

describe("constraintMarkersMissing", () => {
  const fp = { tense: "futur_proche" as const, person: "ils/elles" as const };
  const pc = { tense: "passe_compose" as const, person: "nous" as const };

  it("needs aller + an infinitive for the futur proche", () => {
    expect(constraintMarkersMissing("Ils vont retrouver leur chien demain", fp).tense).toBe(false);
    expect(constraintMarkersMissing("Ils vont nous retrouver au café", fp).tense).toBe(false);
    expect(constraintMarkersMissing("Ils ne vont pas se rendre compte", fp).tense).toBe(false);
    expect(constraintMarkersMissing("Ils feront la grève la semaine prochaine", fp).tense).toBe(true);
  });

  it("needs an auxiliary for the passé composé", () => {
    expect(constraintMarkersMissing("Nous avons fait la grève hier", pc).tense).toBe(false);
    expect(constraintMarkersMissing("Nous sommes allés au marché", pc).tense).toBe(false);
    expect(constraintMarkersMissing("Nous faisons la grève", pc).tense).toBe(true);
  });

  it("needs je, tu, nous or vous in the sentence when asked; il/elle and ils/elles can be nouns", () => {
    expect(constraintMarkersMissing("Nous avons fait la grève", pc).person).toBe(false);
    expect(constraintMarkersMissing("J'ai retrouvé mes clés", { tense: "passe_compose", person: "je" }).person).toBe(false);
    expect(constraintMarkersMissing("Actuellement nous habitons à Lagos", { tense: "present", person: "je" }).person).toBe(true);
    expect(constraintMarkersMissing("Les cheminots vont faire grève", fp).person).toBe(false);
  });

  it("needs the endings of the imparfait, futur simple and conditionnel", () => {
    const at = (tense: "imparfait" | "futur_simple" | "conditionnel") => ({ tense, person: "il/elle" as const });
    expect(constraintMarkersMissing("Il pleuvait quand je suis sorti", at("imparfait")).tense).toBe(false);
    expect(constraintMarkersMissing("Il pleut", at("imparfait")).tense).toBe(true);
    expect(constraintMarkersMissing("Elle partira demain", at("futur_simple")).tense).toBe(false);
    expect(constraintMarkersMissing("Elle part demain", at("futur_simple")).tense).toBe(true);
    expect(constraintMarkersMissing("Elle partirait volontiers", at("conditionnel")).tense).toBe(false);
    expect(constraintMarkersMissing("Elle partira", at("conditionnel")).tense).toBe(true);
  });

  it("catches a model that calls the futur simple a futur proche", () => {
    const wrongLabel = seen({ tense: "futur proche", subject: "ils/elles" });
    expect(decideProduction(wrongLabel, "x", fp, "ils feront la grève la semaine prochaine")).toMatchObject({ grade: 1, errorKind: "wrong_tense" });
    expect(decideProduction(wrongLabel, "x", fp, "ils vont faire la grève")).toMatchObject({ grade: 3 });
  });
});
