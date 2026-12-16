// A chat (canvas Ask.dc.html on phones, AskDesktop.dc.html at 900px and up):
// the card it came from, the conversation, chips and a composer. Used as its
// own screen, and inside the session player, which keeps its card underneath.
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import type { AskChat, AskContext, AskMessage } from "../../shared/ask.ts";
import { Button } from "../components/Button.tsx";
import { MicIcon } from "../components/icons.tsx";
import { Sheet } from "../components/Sheet.tsx";
import { ApiError } from "../lib/api.ts";
import { useAskChat, useDeleteChat, useSend } from "../lib/ask.ts";
import { frenchLongDay } from "../lib/dates.ts";
import { useSpeech } from "../lib/speech.ts";
import s from "./Ask.module.css";
import { Block, Prose } from "./Blocks.tsx";

const CARD_NAMES: Record<AskContext["cardType"], string> = {
  recognition: "recognition",
  recall: "recall",
  fill: "fill the gap",
  listening: "listening",
  comprehension: "in context",
  production: "speaking",
  inflection: "speaking, with a tense",
  contrast: "contrast",
  translation: "translation",
};

const ERROR_NAMES: Record<string, string> = {
  forgot: "forgotten",
  confused_pair: "mixed up with a similar word",
  false_cognate: "false cognate",
  wrong_form: "wrong form",
  wrong_tense: "tense or person not as asked",
  unusable: "not an answer",
};

const time = (ms: number) => new Date(ms).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

type Props = {
  chatId: string;
  /** Inside the session player: back returns to the card, and there's no link to the list. */
  onBack?: () => void;
};

export function Thread({ chatId, onBack }: Props) {
  const navigate = useNavigate();
  // "Ask about this" on a journal fix arrives with its question written, not sent.
  const prefill = (useLocation().state as { draft?: unknown } | null)?.draft;
  const chat = useAskChat(chatId);
  const { pending, send, dismiss } = useSend(chatId);
  const remove = useDeleteChat();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const back = onBack ?? (() => navigate("/ask"));

  const c = chat.data;
  const messages = c?.messages ?? [];
  const inPool = useMemo(() => new Set([...(c?.inPool ?? []), ...(c?.added ?? []).map((a) => a.lemma.toLowerCase())]), [c]);
  const sendable = pending && !pending.error ? null : (text: string) => void send(text);

  // Keep the newest words in view as they arrive.
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, pending?.reply, pending?.message.id]);

  if (chat.isPending) return <div className={s.thread} aria-busy="true" />;
  if (!c) {
    return (
      <div className={s.thread}>
        <div className={s.centre}>
          <p className={s.title}>{chat.error instanceof ApiError ? chat.error.message : "Couldn't open that chat."}</p>
          <Button onClick={back}>Back</Button>
        </div>
      </div>
    );
  }

  const chips = pending ? [] : c.starters;
  const from = c.context
    ? c.origin === "missed"
      ? "from a missed card"
      : "from a card you got right"
    : c.journalDate
      ? "from your journal"
      : "a free question";
  const meta = `${time(c.createdAt)} · ${from}${messages.length ? ` · ${messages.length} messages` : ""}`;

  return (
    <div className={s.thread}>
      <div className={s.column}>
        <header className={s.threadHead}>
          <button type="button" className={s.iconButton} onClick={back} aria-label={onBack ? "Back to the card" : "All questions"}>
            <svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M10 3 5 8l5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className={s.threadTitle}>
            <h1 className={s.title}>{c.title}</h1>
            <p className={s.mono}>{meta}</p>
          </div>
          {messages.length ? (
            <button type="button" className={s.iconButton} onClick={() => setConfirmDelete(true)} aria-label="Delete this chat">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          ) : null}
        </header>

        {c.context ? <CardBox chat={c} /> : c.journalDate ? <JournalBox chat={c} /> : null}

        <div className={s.messages} ref={scroller} aria-live="polite">
          {messages.length === 0 && !pending ? (
            <p className={s.hint}>
              {c.context
                ? "Ask anything about this card: why, how it's used, or to be quizzed on it."
                : c.journalDate
                  ? "Ask anything about this page: a fix, why it's wrong, or to be quizzed on your mistakes."
                  : "Ask anything in French: a word, a rule, how to say something."}
            </p>
          ) : null}
          {messages.map((m) => (
            <Message key={m.id} m={m} chatId={chatId} inPool={inPool} onSend={sendable} />
          ))}
          {pending ? (
            <>
              <Message m={pending.message} chatId={chatId} inPool={inPool} onSend={null} />
              <div className={s.carnet}>
                <p className={s.mono}>Carnet</p>
                {pending.reply ? <Prose text={pending.reply.replace(/\*(?=[^*]*$)/, "")} /> : !pending.error ? <p className={s.typing}>Thinking…</p> : null}
                {pending.error ? (
                  <div className={s.failed} role="alert">
                    <p>{pending.error}</p>
                    <Button variant="secondary" onClick={() => void send(pending.message.text, pending.message.id)}>
                      Try again
                    </Button>
                    <Button variant="quiet" onClick={dismiss}>
                      Leave it
                    </Button>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </div>

        <Composer
          chips={chips}
          disabled={!!pending && !pending.error}
          onSend={(t) => void send(t)}
          placeholder={c.context ? "Ask about this card" : c.journalDate ? "Ask about this page" : "Ask anything in French"}
          initial={messages.length === 0 && typeof prefill === "string" ? prefill.slice(0, 1000) : ""}
        />
      </div>

      <aside className={s.aside} aria-label="What the AI can see">
        <SeePanel chat={c} />
      </aside>

      <Sheet open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete this chat?">
        <p className={s.sheetLine}>Words you added from it stay in your pool.</p>
        <Button
          variant="ink"
          block
          onClick={() =>
            remove.mutate(chatId, {
              onSuccess: () => {
                setConfirmDelete(false);
                back();
              },
            })
          }
        >
          {remove.isPending ? "Deleting…" : "Delete"}
        </Button>
        <Button variant="secondary" block onClick={() => setConfirmDelete(false)}>
          Keep it
        </Button>
      </Sheet>
    </div>
  );
}

function Message({ m, chatId, inPool, onSend }: { m: AskMessage; chatId: string; inPool: ReadonlySet<string>; onSend: ((t: string) => void) | null }) {
  if (m.role === "learner") {
    return (
      <div className={s.learnerRow}>
        <p className={s.learner}>{m.text}</p>
      </div>
    );
  }
  return (
    <div className={s.carnet}>
      <p className={s.mono}>Carnet</p>
      <Prose text={m.text} />
      {m.blocks.map((b, i) => (
        <Block key={i} block={b} chatId={chatId} inPool={inPool} onSend={onSend} />
      ))}
    </div>
  );
}

/** Phones: the card this came from, folded; open, it shows what the AI can see. */
function CardBox({ chat }: { chat: AskChat }) {
  const [open, setOpen] = useState(false);
  const x = chat.context!;
  return (
    <div className={s.cardBoxWrap}>
      <div className={s.cardBox}>
        <button type="button" className={s.cardBoxToggle} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span className={s.monoAmber}>The card this came from</span>
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true" className={open ? s.flip : ""}>
            <path d="M4 6.5 8 10.5l4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <CardSummary x={x} />
        {open ? (
          <div className={s.cardBoxMore}>
            <SeeDetails chat={chat} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Phones: the journal page this chat is about, with the way back to it. */
function JournalBox({ chat }: { chat: AskChat }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={s.cardBoxWrap}>
      <div className={s.cardBox}>
        <button type="button" className={s.cardBoxToggle} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span className={s.monoAmber}>The page this came from</span>
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true" className={open ? s.flip : ""}>
            <path d="M4 6.5 8 10.5l4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <JournalSummary chat={chat} />
        {open ? (
          <div className={s.cardBoxMore}>
            <SeeDetails chat={chat} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function JournalSummary({ chat }: { chat: AskChat }) {
  const j = chat.journal;
  const date = chat.journalDate!;
  return (
    <p className={s.cardLine}>
      <Link to={`/journal/${date}`} className={s.cardWord}>
        {frenchLongDay(date)}
      </Link>
      {j ? (
        <span className={s.faint}>
          {" "}
          · {j.lines} {j.lines === 1 ? "line" : "lines"} · {j.fixes} {j.fixes === 1 ? "fix" : "fixes"}
        </span>
      ) : null}
    </p>
  );
}

function CardSummary({ x }: { x: AskContext }) {
  return (
    <>
      <p className={s.cardLine}>
        <span className={s.cardWord} lang="fr">
          {x.lemma}
        </span>{" "}
        → {x.translation}
        <span className={s.faint}>
          {" "}
          · {CARD_NAMES[x.cardType]} · rung {x.rung}
        </span>
      </p>
      {x.answer ? (
        <p className={x.correct ? s.cardGood : s.cardMissed}>
          {x.correct ? "You said " : "You answered "}
          <span className={x.correct ? "" : s.struck} lang={x.rung >= 4 || x.cardType === "fill" || x.cardType === "recall" ? "fr" : undefined}>
            {x.answer}
          </span>
          {x.correct ? ", right" : x.errorKind ? `: ${ERROR_NAMES[x.errorKind] ?? x.errorKind}` : ""}
        </p>
      ) : null}
    </>
  );
}

function SeeDetails({ chat }: { chat: AskChat }) {
  const x = chat.context;
  return (
    <>
      {x ? (
        <>
          <p className={s.monoSmall}>The card</p>
          <p className={s.panelText}>{x.task}</p>
          {x.answer ? (
            <>
              <p className={s.monoSmall}>You said</p>
              <p className={x.correct ? s.panelSaid : s.panelSaidMissed} lang="fr">
                « {x.answer} »
              </p>
            </>
          ) : null}
          {x.explanation ? <p className={s.panelWhy}>{x.explanation}</p> : null}
          {x.corrected ? (
            <p className={s.panelText} lang="fr">
              « {x.corrected} »
            </p>
          ) : null}
          {x.routed ? (
            <p className={s.routed}>
              <span aria-hidden="true">→</span>{" "}
              {x.routed === "grammar" ? (
                <>
                  Sent to grammar, not vocabulary <span className={s.monoAmber}>Stage {x.stage}</span>
                </>
              ) : (
                "Back to vocabulary: the word comes back sooner."
              )}
            </p>
          ) : null}
        </>
      ) : chat.journalDate ? (
        <p className={s.panelText}>
          Your journal page for {frenchLongDay(chat.journalDate)}: every line in English, the French you wrote, the corrected French and each fix. It's read
          again with each message, so new lines count. It goes only to this chat, never into a shared cache.
        </p>
      ) : (
        <p className={s.panelText}>A free question: the AI sees your messages, your grammar stage and the pool words below.</p>
      )}
      <p className={`${s.monoSmall} ${s.panelGap}`}>
        {chat.poolSent.length ? `Pool words it sees · ${chat.poolSent.length}` : "Pool words it sees · none"}
      </p>
      {chat.poolSent.length ? (
        <p className={s.panelFaint}>
          {chat.poolSent.map((w, i) => (
            <span key={w.lemma}>
              {i > 0 ? ", " : ""}
              <span lang="fr">{w.lemma}</span>
            </span>
          ))}
          . Nothing else from your pool is sent.
        </p>
      ) : null}
      <p className={`${s.monoSmall} ${s.panelGap}`}>Came out of this chat</p>
      {chat.added.length ? (
        <ul className={s.outcomes}>
          {chat.added.map((a) => (
            <li key={a.wordId}>
              <em lang="fr">{a.lemma}</em>
              <span className={s.monoAccent}>In your pool</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={s.panelFaint}>Nothing yet. « + Pool » on a word adds it to your sessions.</p>
      )}
      <p className={s.panelFaint}>Nothing here is scored. Only cards and the journal move your schedule.</p>
    </>
  );
}

function SeePanel({ chat }: { chat: AskChat }) {
  return (
    <>
      <p className={s.monoInk}>What the AI can see</p>
      <div className={s.panelCard}>
        {chat.context ? (
          <div className={s.panelSummary}>
            <CardSummary x={chat.context} />
          </div>
        ) : chat.journalDate ? (
          <div className={s.panelSummary}>
            <JournalSummary chat={chat} />
          </div>
        ) : null}
        <SeeDetails chat={chat} />
      </div>
    </>
  );
}

function Composer({
  chips,
  disabled,
  onSend,
  placeholder,
  initial,
}: {
  chips: string[];
  disabled: boolean;
  onSend: (text: string) => void;
  placeholder: string;
  initial: string;
}) {
  const [draft, setDraft] = useState(initial);
  const speech = useSpeech("any");
  const field = useRef<HTMLTextAreaElement>(null);
  const listening = speech.state === "listening";

  useEffect(() => {
    if (speech.state === "done" && speech.text) {
      setDraft((d) => (d.trim() ? `${d.trim()} ${speech.text}` : speech.text));
      speech.reset();
      field.current?.focus();
    }
  }, [speech]);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || disabled) return;
    onSend(text);
    setDraft("");
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia("(hover: hover)").matches) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className={s.composerWrap}>
      {chips.length ? (
        <div className={s.chips}>
          {chips.map((chip) => (
            <button key={chip} type="button" className={s.chip} disabled={disabled} onClick={() => onSend(chip)}>
              {chip}
            </button>
          ))}
        </div>
      ) : null}
      {speech.error ? <p className={s.composerNote}>{speech.error}</p> : null}
      {listening && speech.interim ? <p className={s.composerNote}>{speech.interim}</p> : null}
      <form className={s.composer} onSubmit={submit}>
        <div className={s.field}>
          <textarea
            ref={field}
            rows={1}
            className={s.input}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKey}
            placeholder={placeholder}
            aria-label="Your question"
            maxLength={1000}
          />
          {speech.path !== "none" ? (
            <button
              type="button"
              className={`${s.dictate} ${listening ? s.dictateLive : ""}`}
              onClick={() => (listening ? speech.stop() : speech.start())}
              disabled={speech.state === "transcribing"}
              aria-label={listening ? "Stop dictating" : "Dictate"}
              aria-pressed={listening}
            >
              <MicIcon />
            </button>
          ) : null}
        </div>
        <button type="submit" className={s.send} disabled={!draft.trim() || disabled} aria-label="Send">
          <svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </form>
    </div>
  );
}

/** /ask/:id, full screen like the session player. */
export default function ThreadRoute() {
  const id = useParams().id ?? "";
  return <Thread key={id} chatId={id} />;
}
