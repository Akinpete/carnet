// Finding a phrase in a sentence as whole words: "tard" is not in "en retard".
// Used to place journal fixes (server and page alike).

const WORDLIKE = /[\p{L}\p{N}]/u;

/**
 * Where `needle` starts in `text` at or after `from`, matched case-insensitively
 * and only on word boundaries; -1 if it isn't there. An empty needle is never found.
 */
export function indexOfWords(text: string, needle: string, from = 0): number {
  if (!needle) return -1;
  const hay = text.toLowerCase();
  const want = needle.toLowerCase();
  let at = hay.indexOf(want, from);
  while (at !== -1) {
    const before = at === 0 ? "" : hay[at - 1]!;
    const after = hay[at + want.length] ?? "";
    // A boundary is needed only where the phrase itself starts or ends with a letter or digit.
    const startOk = !WORDLIKE.test(want[0]!) || !WORDLIKE.test(before);
    const endOk = !WORDLIKE.test(want.at(-1)!) || !WORDLIKE.test(after);
    if (startOk && endOk) return at;
    at = hay.indexOf(want, at + 1);
  }
  return -1;
}
