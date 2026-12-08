import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { JournalDay, JournalLine } from "../../shared/types.ts";
import { api, unwrap } from "./api.ts";

const dayKey = (date: string) => ["journal", date] as const;
const indexKey = ["journal", "index"] as const;
const key = () => ({ headers: { "idempotency-key": crypto.randomUUID() } });

export function useJournalDay(date: string) {
  return useQuery({ queryKey: dayKey(date), queryFn: () => unwrap(api.journal[":date"].$get({ param: { date } })) });
}

export function useJournalIndex() {
  return useQuery({ queryKey: indexKey, queryFn: async () => (await unwrap(api.journal.$get())).days });
}

/** Puts a changed line into the day's cached list, and refreshes the rest. */
function useLineUpdate(date: string) {
  const qc = useQueryClient();
  return (line: JournalLine) => {
    qc.setQueryData<JournalDay>(dayKey(date), (day) => {
      const lines = day?.lines ?? [];
      const i = lines.findIndex((l) => l.id === line.id);
      return { date, lines: i === -1 ? [...lines, line] : lines.map((l) => (l.id === line.id ? line : l)) };
    });
    void qc.invalidateQueries({ queryKey: indexKey });
    // Words may have joined the pool, so today's session may have grown.
    void qc.invalidateQueries({ queryKey: ["session", "today"] });
  };
}

export type NewLine = { english: string; mode: JournalLine["mode"]; attempt?: string };

export function useAddLine(date: string) {
  const update = useLineUpdate(date);
  return useMutation({
    mutationFn: async (json: NewLine) => (await unwrap(api.journal[":date"].lines.$post({ param: { date }, json }, key()))).line,
    onSuccess: update,
  });
}

export function useEditLine(date: string) {
  const update = useLineUpdate(date);
  return useMutation({
    mutationFn: async ({ id, ...json }: { id: string; english?: string; attempt?: string; mode?: JournalLine["mode"] }) =>
      (await unwrap(api.journal.lines[":id"].$patch({ param: { id }, json }, key()))).line,
    onSuccess: update,
  });
}

export function useUndoWord(date: string) {
  const update = useLineUpdate(date);
  return useMutation({
    mutationFn: async ({ id, wordId }: { id: string; wordId: string }) =>
      (await unwrap(api.journal.lines[":id"].words[":wordId"].$delete({ param: { id, wordId } }, key()))).line,
    onSuccess: update,
  });
}

/**
 * Accents without a French keyboard (FRONTEND.md, Input handling): e' → é,
 * a` e` u` → à è ù, a^ e^ i^ o^ u^ → â ê î ô û. French elision never puts an
 * e before the apostrophe (l', qu', j', c', d'), so e' is safe. Quotes and
 * commas are left alone ("le" in quotation marks, "avec, et"); ë, ï and ç
 * are on the accent row.
 */
const MARKS: Record<string, Record<string, string>> = {
  "'": { e: "é", E: "É" },
  "`": { a: "à", e: "è", u: "ù", A: "À", E: "È", U: "Ù" },
  "^": { a: "â", e: "ê", i: "î", o: "ô", u: "û", A: "Â", E: "Ê", I: "Î", O: "Ô", U: "Û" },
};

export function typeAccents(text: string): string {
  return text.replace(/([aeiouAEIOU])(['`^])/g, (whole, letter: string, mark: string) => MARKS[mark]?.[letter] ?? whole);
}

/** The accent row on phones: what a French keyboard has that an English one doesn't. */
export const ACCENT_ROW = ["é", "è", "ê", "à", "â", "ç", "ù", "û", "î", "ï", "ô", "ë", "œ", "«", "»"] as const;
