import { describe, expect, it } from "vitest";
import { legacySkillOf, minutesFor, skillOf } from "./skills.ts";

describe("skillOf", () => {
  it.each([
    [{ type: "recognition" }, null, "reading"],
    [{ type: "contrast" }, null, "reading"],
    [{ type: "comprehension" }, null, "reading"],
    [{ type: "translation", direction: "fr-en" }, null, "reading"],
    [{ type: "listening" }, null, "listening"],
    [{ type: "recall" }, null, "writing"],
    [{ type: "fill" }, null, "writing"],
    [{ type: "translation", direction: "en-fr" }, null, "writing"],
    [{ type: "production" }, "typed", "writing"],
    [{ type: "inflection" }, "typed", "writing"],
    [{ type: "production" }, "spoken", "speaking"],
    [{ type: "inflection" }, "spoken", "speaking"],
    [{ type: "production" }, "skipped", null],
  ] as const)("%j answered %s counts for %s", (card, mode, skill) => {
    expect(skillOf(card, mode)).toBe(skill);
  });
});

describe("legacySkillOf", () => {
  it("uses the card when the session still has it, else the rung", () => {
    expect(legacySkillOf(3, null, { type: "listening" })).toBe("listening");
    expect(legacySkillOf(3, null, null)).toBe("reading");
    expect(legacySkillOf(2, null, null)).toBe("writing");
    expect(legacySkillOf(4, "spoken", null)).toBe("speaking");
    expect(legacySkillOf(5, null, null)).toBe("writing");
    expect(legacySkillOf(4, "skipped", null)).toBeNull();
  });

  it("estimates about thirty seconds a card", () => {
    expect([minutesFor(0), minutesFor(3), minutesFor(10), minutesFor(16)]).toEqual([1, 2, 5, 8]);
  });
});
