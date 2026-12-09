import { describe, expect, it } from "vitest";
import { creditUnit, gateProgress, stageById, suits, unlockedTenses } from "./curriculum.ts";

describe("which verbs suit which stage", () => {
  it("knows être verbs, pronominal verbs and the rest", () => {
    for (const v of ["aller", "partir", "naître", "se lever", "s'éloigner", "se rendre compte", "revenir"]) expect(suits("etre", v)).toBe(true);
    for (const v of ["retrouver", "prendre", "finir", "annuler"]) expect(suits("etre", v)).toBe(false);
    expect(suits("avoir", "retrouver")).toBe(true);
    expect(suits("avoir", "se lever")).toBe(false);
  });

  it("keeps stage 1 to regular verbs and stage 2 to the big four", () => {
    for (const v of ["parler", "chercher", "finir", "attendre", "annuler"]) expect(suits("regular", v)).toBe(true);
    for (const v of ["aller", "prendre", "être", "se laver", "pouvoir"]) expect(suits("regular", v)).toBe(false);
    for (const v of ["être", "avoir", "aller", "faire"]) expect(suits("big4", v)).toBe(true);
    expect(suits("big4", "prendre")).toBe(false);
  });
});

describe("gates", () => {
  it("counts, counts distinct verbs, and needs each unit", () => {
    expect(gateProgress(stageById(4), { all: 14 })).toEqual({ done: 14, needed: 15, met: false });
    expect(gateProgress(stageById(4), { all: 15 }).met).toBe(true);
    const one = stageById(1);
    expect(creditUnit(one, "Parler", "present")).toBe("parler");
    expect(gateProgress(one, { parler: 3, finir: 0 })).toEqual({ done: 1, needed: 15, met: false });
    const two = stageById(2);
    expect(gateProgress(two, { etre: 3, avoir: 3, aller: 3, faire: 2 })).toEqual({ done: 11, needed: 12, met: false });
    expect(gateProgress(two, { etre: 5, avoir: 3, aller: 3, faire: 3 }).met).toBe(true);
    const seven = stageById(7);
    expect(creditUnit(seven, "partir", "conditionnel")).toBe("conditionnel");
    expect(gateProgress(seven, { futur_simple: 10, conditionnel: 9 }).met).toBe(false);
  });

  it("unlocks tenses as stages are reached", () => {
    expect(unlockedTenses(1)).toEqual(["present"]);
    expect(unlockedTenses(4)).toEqual(["present", "futur_proche", "passe_compose"]);
    expect(unlockedTenses(7)).toEqual(["present", "futur_proche", "passe_compose", "imparfait", "futur_simple", "conditionnel"]);
  });
});
