// Ask (M6): chats live in TanStack Query; a reply being written streams into
// local state and joins the cached chat when it's done.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import type { AskChat, AskEvent, AskIndex, AskMessage } from "../../shared/ask.ts";
import type { ErrorBody } from "../../shared/types.ts";
import { api, ApiError, unwrap } from "./api.ts";

export const askIndexKey = ["ask", "index"] as const;
export const askChatKey = (id: string) => ["ask", "chat", id] as const;
const key = () => ({ headers: { "idempotency-key": crypto.randomUUID() } });

export function useAskIndex() {
  return useQuery({ queryKey: askIndexKey, queryFn: () => unwrap(api.ask.chats.$get()) as Promise<AskIndex> });
}

export function useAskChat(id: string) {
  return useQuery({
    queryKey: askChatKey(id),
    queryFn: () => unwrap(api.ask.chats[":id"].$get({ param: { id } })) as Promise<AskChat>,
  });
}

/** A chat about an answered card or a journal page (reopened if it exists), or a free one. */
export function useStartChat() {
  return useMutation({
    mutationFn: async (from: { sessionId: string; wordId: string } | { journalDate: string } | null) => {
      const json = from ?? {};
      try {
        return await unwrap(api.ask.chats.$post({ json }, key()));
      } catch (err) {
        // The card's answer may still be on its way to the server: try once more.
        if (err instanceof ApiError && err.code === "not_answered") {
          await new Promise((r) => setTimeout(r, 1200));
          return unwrap(api.ask.chats.$post({ json }, key()));
        }
        throw err;
      }
    },
  });
}

export function useDeleteChat() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => unwrap(api.ask.chats[":id"].$delete({ param: { id } }, key())),
    onSuccess: () => qc.invalidateQueries({ queryKey: askIndexKey }),
  });
}

export function useAddToPool(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (fr: string) => unwrap(api.ask.chats[":id"].pool.$post({ param: { id: chatId }, json: { fr } }, key())),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: askChatKey(chatId) });
      void qc.invalidateQueries({ queryKey: ["session", "today"] });
    },
  });
}

export function useQuizCheck() {
  return useMutation({
    mutationFn: (body: { english: string; model: string; answer: string }) => unwrap(api.ask.quiz.$post({ json: body }, key())),
  });
}

export type Pending = { message: AskMessage; reply: string; error: string | null };

/**
 * Sends a message and reads the reply as it's written. While it runs,
 * `pending` holds the question and the text so far; when it's done both join
 * the cached chat. A failure keeps the question, to resend.
 */
export function useSend(chatId: string) {
  const qc = useQueryClient();
  const [pending, setPending] = useState<Pending | null>(null);
  const busy = useRef(false);

  const send = useCallback(
    async (text: string, resendId?: string) => {
      if (busy.current) return;
      busy.current = true;
      const message: AskMessage = { id: resendId ?? crypto.randomUUID(), role: "learner", text, blocks: [], chips: [], createdAt: Date.now() };
      setPending({ message, reply: "", error: null });
      const fail = (error: string) => setPending((p) => (p ? { ...p, error } : p));
      try {
        const res = await fetch(`/api/ask/chats/${encodeURIComponent(chatId)}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: message.id, text }),
        });
        if (!res.ok || !res.body) {
          const body = (await res.json().catch(() => null)) as ErrorBody | null;
          return fail(body?.error?.message ?? "Couldn't answer just now. Try again.");
        }
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += value;
          let nl: number;
          while ((nl = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            if (!line.trim()) continue;
            const event = JSON.parse(line) as AskEvent;
            if (event.t === "text") setPending((p) => (p ? { ...p, reply: p.reply + event.d } : p));
            else if (event.t === "error") return fail(event.message);
            else {
              qc.setQueryData<AskChat>(askChatKey(chatId), (chat) =>
                chat
                  ? { ...chat, title: event.title || chat.title, messages: [...chat.messages, message, event.message], starters: event.message.chips }
                  : chat,
              );
              setPending(null);
              void qc.invalidateQueries({ queryKey: askChatKey(chatId) });
              void qc.invalidateQueries({ queryKey: askIndexKey });
              return;
            }
          }
        }
        fail("The answer broke off. Try again.");
      } catch {
        fail("Couldn't reach Carnet. Check your connection and try again.");
      } finally {
        busy.current = false;
      }
    },
    [chatId, qc],
  );

  return { pending, send, dismiss: () => setPending(null) };
}
