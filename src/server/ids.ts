/** Prefixed random IDs, e.g. `usr_3f9c…`. The prefix makes logs readable. */
export function newId(prefix: "usr" | "dmp" | "wrd" | "rev" | "ses" | "jrn"): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`;
}
