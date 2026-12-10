import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./api.ts";

const key = () => ({ headers: { "idempotency-key": crypto.randomUUID() } });

/** The skills read-out (M7). Moves only when answers do, so it can sit for a minute. */
export function useSkills() {
  return useQuery({
    queryKey: ["skills"],
    queryFn: () => unwrap(api.skills.$get()),
    staleTime: 60 * 1000,
  });
}

/** A new reading passage from the pool. */
export function useStartPassage() {
  return useMutation({
    mutationFn: () => unwrap(api.skills.reading.$post({}, key())),
  });
}

export function useAnswerPassage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ sessionId, wordId, choice, latencyMs }: { sessionId: string; wordId: string; choice: number; latencyMs: number }) =>
      unwrap(api.skills.reading[":id"].answer.$post({ param: { id: sessionId }, json: { wordId, choice, latencyMs } }, key())),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["skills"] });
      void qc.invalidateQueries({ queryKey: ["session", "today"] });
    },
  });
}

/** A writing task for one kind of text. */
export function useStartTask() {
  return useMutation({
    mutationFn: (formatId: string) => unwrap(api.skills.writing.task.$post({ json: { formatId } }, key())),
  });
}

export function useCheckDraft() {
  return useMutation({
    mutationFn: ({ taskId, text }: { taskId: string; text: string }) =>
      unwrap(api.skills.writing[":id"].check.$post({ param: { id: taskId }, json: { text } }, key())),
  });
}

/** Listening practice: real speakers, words read but never heard first. */
export function useStartListening() {
  return useMutation({
    mutationFn: () => unwrap(api.skills.listening.$post({}, key())),
  });
}

export function useRevealWord() {
  return useMutation({
    mutationFn: ({ sessionId, wordId }: { sessionId: string; wordId: string }) =>
      unwrap(api.skills.listening[":id"].reveal.$post({ param: { id: sessionId }, json: { wordId } }, key())),
  });
}

export function useAnswerListening() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ sessionId, wordId, text, latencyMs }: { sessionId: string; wordId: string; text: string; latencyMs: number }) =>
      unwrap(api.skills.listening[":id"].answer.$post({ param: { id: sessionId }, json: { wordId, text, latencyMs } }, key())),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["skills"] });
      void qc.invalidateQueries({ queryKey: ["session", "today"] });
    },
  });
}
