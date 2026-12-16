// Journal fix marks (canvas Journal · B): where each fix sits in a line, and
// which fixes the learner has opened. "Opened" is a per-device convenience,
// kept in localStorage (owner, 2026-12-16).
import type { FixKind, JournalCorrection, JournalFix } from "../../shared/types.ts";
import { indexOfWords } from "../../shared/words.ts";

export type Segment = { text: string; fix: number | null };

/**
 * Splits `text` around each fix's words (`pick` chooses which: the right
 * words in the corrected French, the wrong ones in what was written), in
 * order and without overlap. A fix whose words can't be found is unplaced:
 * the line still offers it, after the sentence.
 */
export function markSegments(text: string, fixes: readonly JournalFix[], pick: (f: JournalFix) => string): { segments: Segment[]; unplaced: number[] } {
  const segments: Segment[] = [];
  const unplaced: number[] = [];
  let cursor = 0;
  fixes.forEach((f, i) => {
    const words = pick(f).trim();
    const at = indexOfWords(text, words, cursor);
    if (at === -1) {
      unplaced.push(i);
      return;
    }
    if (at > cursor) segments.push({ text: text.slice(cursor, at), fix: null });
    segments.push({ text: text.slice(at, at + words.length), fix: i });
    cursor = at + words.length;
  });
  if (cursor < text.length) segments.push({ text: text.slice(cursor), fix: null });
  return { segments, unplaced };
}

export const KIND_LABELS: Record<FixKind, string> = {
  tense: "Tense",
  form: "Form",
  agreement: "Agreement",
  gender: "Gender",
  spelling: "Spelling",
  word: "Word",
  order: "Word order",
  missing: "Missing word",
};

/** The tag's colour family (canvas Journal · D): spelling, grammar, or the word itself. */
export const KIND_GROUP: Record<FixKind, "spelling" | "grammar" | "word"> = {
  spelling: "spelling",
  tense: "grammar",
  form: "grammar",
  agreement: "grammar",
  gender: "grammar",
  order: "grammar",
  word: "word",
  missing: "word",
};

/** A fix's identity for "opened": the line, its place and its words, so a re-corrected line starts unopened. */
export const fixKey = (lineId: string, index: number, fix: JournalFix) => `${lineId}:${index}:${fix.wrong}`;

const STORE = "carnet.journal.opened";
/** Enough for months of journal; the oldest are forgotten first. */
export const OPENED_MAX = 2000;

export function loadOpened(storage: Pick<Storage, "getItem"> | null = safeStorage()): string[] {
  try {
    const raw = storage?.getItem(STORE);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

/** Adds a key and returns the new list, newest last, capped at OPENED_MAX. */
export function addOpened(list: readonly string[], key: string): string[] {
  if (list.includes(key)) return [...list];
  const next = [...list, key];
  return next.length > OPENED_MAX ? next.slice(next.length - OPENED_MAX) : next;
}

export function saveOpened(list: readonly string[], storage: Pick<Storage, "setItem"> | null = safeStorage()) {
  try {
    storage?.setItem(STORE, JSON.stringify(list));
  } catch {
    // Private mode or a full store: marks simply stay unopened next time.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** A fix as the page and the sheet show it; `leftOut` is the English the attempt skipped. */
export type ShownFix = JournalFix & { leftOut?: string };

/** A line's fixes in reading order, then what was left out (its French ends the corrected line). */
export function fixesOf(c: JournalCorrection | null | undefined): ShownFix[] {
  if (!c) return [];
  return c.left ? [...c.fixes, { wrong: "", right: c.left.french, kind: "missing", why: null, leftOut: c.left.english }] : c.fixes;
}

/** The question "Ask about this" writes for the learner (they can change it before sending). */
export const askAbout = (fix: ShownFix) =>
  fix.leftOut ? `How would I say "${fix.leftOut}" in French?` : `Why « ${fix.right} » and not « ${fix.wrong} »?`;
