// Writing tasks (M7): the kinds of text the exams mark separately from the
// topic. A fixed catalogue; the prompt is generated from the learner's own
// words. Which formats are offered is set by the grammar stage, never by a
// CEFR letter: the letters here are internal keys and never reach the screen.
import type { Tense } from "./cards.ts";

export type FormatBand = "A1" | "A2" | "B1";

export type WritingFormat = {
  id: string;
  band: FormatBand;
  /** The French name, as the exams use it. */
  name: string;
  /** What it asks for, in English. */
  describe: string;
  discourseType: "narrate" | "message" | "argue";
  addressee: string;
  socialAct: string;
  minWords: number;
  maxWords: number;
  /** Tenses the format would like; capped at the learner's stage before anything asks for them. */
  tenses: Tense[];
  /** What a draft is checked against, in order. */
  criteria: { id: string; label: string }[];
  /** Extra chips shown with the format (register, opinion…). */
  tags: string[];
};

export const FORMATS: WritingFormat[] = [
  {
    id: "carte-postale",
    band: "A1",
    name: "Carte postale",
    describe: "News to a friend: where you are, what you do, the weather.",
    discourseType: "message",
    addressee: "un ami",
    socialAct: "give news",
    minWords: 40,
    maxWords: 60,
    tenses: ["present", "futur_proche"],
    criteria: [
      { id: "addressee", label: "You greeted and signed off to a friend" },
      { id: "content", label: "You said where you are and what you do" },
      { id: "length", label: "Length" },
    ],
    tags: ["TU"],
  },
  {
    id: "message-court",
    band: "A1",
    name: "Message court",
    describe: "A short note with one purpose: to invite, to tell, to ask.",
    discourseType: "message",
    addressee: "un collègue",
    socialAct: "one purpose",
    minWords: 30,
    maxWords: 50,
    tenses: ["present", "futur_proche"],
    criteria: [
      { id: "purpose", label: "The purpose is clear" },
      { id: "details", label: "You gave the details needed (when, where)" },
      { id: "length", label: "Length" },
    ],
    tags: ["TU / VOUS"],
  },
  {
    id: "raconter",
    band: "A2",
    name: "Raconter une expérience",
    describe: "Describe or tell what you did, and give your impressions of it.",
    discourseType: "narrate",
    addressee: "un ami",
    socialAct: "narrate and react",
    minWords: 60,
    maxWords: 80,
    tenses: ["passe_compose", "imparfait"],
    criteria: [
      { id: "events", label: "You told what happened" },
      { id: "past", label: "Past tense used throughout" },
      { id: "opinion", label: "You said what you thought of it" },
      { id: "length", label: "Length" },
    ],
    tags: ["OPINION"],
  },
  {
    id: "lettre",
    band: "A2",
    name: "Lettre ou courriel",
    describe: "Invite, thank, apologise, accept or turn down — to a named person.",
    discourseType: "message",
    addressee: "une personne nommée",
    socialAct: "invite, thank, apologise, accept or decline",
    minWords: 60,
    maxWords: 80,
    tenses: ["present", "passe_compose", "futur_proche"],
    criteria: [
      { id: "opening", label: "An opening and a closing that fit the person" },
      { id: "register", label: "Tu or vous, kept the same throughout" },
      { id: "act", label: "You did what was asked (invite, thank…)" },
      { id: "length", label: "Length" },
    ],
    tags: ["FORMULE D'APPEL", "TU / VOUS", "POLITESSE"],
  },
  {
    id: "forum",
    band: "B1",
    name: "Article ou forum",
    describe: "Take a position on a question and argue it.",
    discourseType: "argue",
    addressee: "les lecteurs d'un forum",
    socialAct: "argue a position",
    minWords: 160,
    maxWords: 180,
    tenses: ["present", "passe_compose", "imparfait", "conditionnel"],
    criteria: [
      { id: "position", label: "Your position is clear" },
      { id: "reasons", label: "Two reasons or examples support it" },
      { id: "links", label: "Linked with words like d'abord, mais, donc" },
      { id: "length", label: "Length" },
    ],
    tags: ["PRENDRE POSITION"],
  },
];

/** Stages 1–3 get the A1 formats, 4–5 the A2 ones, 6–7 the B1 ones. */
export const bandForStage = (stage: number): FormatBand => (stage >= 6 ? "B1" : stage >= 4 ? "A2" : "A1");

export const BAND_STAGES: Record<FormatBand, string> = { A1: "Stages 1–3", A2: "Stages 4–5", B1: "Stages 6–7" };

const ORDER: FormatBand[] = ["A1", "A2", "B1"];

/** Where a band sits for this learner: behind (still open), current, or not yet (locked). */
export function bandState(band: FormatBand, stage: number): "behind" | "current" | "locked" {
  const at = ORDER.indexOf(bandForStage(stage));
  const i = ORDER.indexOf(band);
  return i < at ? "behind" : i === at ? "current" : "locked";
}

export const formatById = (id: string) => FORMATS.find((f) => f.id === id) ?? null;

/** Words in a draft, as the exams count them: runs of letters, with l' and qu' counting as their own words. */
export const countWords = (text: string) => (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).flatMap((w) => w.split(/['’]/)).filter(Boolean).length;
