// The four skills (M7). A review counts for one skill, decided by the card it
// answered and how it was answered: never by the rung alone, since rung 3
// holds reading, listening and writing cards, and a production card can be
// spoken or typed.
import type { Card } from "./cards.ts";

export const SKILLS = ["reading", "listening", "writing", "speaking"] as const;
export type Skill = (typeof SKILLS)[number];

export const SKILL_NAMES: Record<Skill, string> = {
  reading: "Reading",
  listening: "Listening",
  writing: "Writing",
  speaking: "Speaking",
};

export const isSkill = (s: string | null | undefined): s is Skill => (SKILLS as readonly string[]).includes(s ?? "");

export type AnswerMode = "spoken" | "typed" | "skipped" | null;

/**
 * Which skill an answer counts for; null when it counts for none (a skipped
 * speaking card). Choice and English answers are reading; typed French is
 * writing; spoken French is speaking.
 */
export function skillOf(card: Pick<Card, "type"> & { direction?: "fr-en" | "en-fr" }, mode: AnswerMode): Skill | null {
  switch (card.type) {
    case "recognition":
    case "contrast":
    case "comprehension":
      return "reading";
    case "listening":
      return "listening";
    case "recall":
    case "fill":
      return "writing";
    case "translation":
      return card.direction === "fr-en" ? "reading" : "writing";
    case "production":
    case "inflection":
      return mode === "skipped" ? null : mode === "spoken" ? "speaking" : "writing";
  }
}

/**
 * Older reviews (before M7) carry no card type. Their session's cards say
 * which card it was when the row is still there; otherwise the rung and
 * answer mode decide, which is exact everywhere but rung 3.
 */
export function legacySkillOf(
  rung: number,
  mode: AnswerMode,
  card: (Pick<Card, "type"> & { direction?: "fr-en" | "en-fr" }) | null,
): Skill | null {
  if (card) return skillOf(card, mode);
  if (rung >= 4) return mode === "skipped" ? null : mode === "spoken" ? "speaking" : "writing";
  if (rung === 2) return "writing";
  return "reading";
}

/** Rough minutes for a session of n cards: about thirty seconds a card. */
export const minutesFor = (n: number) => Math.max(1, Math.round(n / 2));
