// One line's fixes, one at a time (canvas Journal · B): a bottom sheet on
// phones, a side panel at 900px and up, so the page stays a page. The marks
// stay on the ruling; the detail lives here.
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useNavigate } from "react-router";
import type { JournalLine } from "../../shared/types.ts";
import { ApiError } from "../lib/api.ts";
import { useStartChat } from "../lib/ask.ts";
import { askAbout, KIND_LABELS, markSegments } from "./marks.ts";
import s from "./FixSheet.module.css";

const DESKTOP = "(min-width: 900px)";

type Props = {
  line: JournalLine;
  date: string;
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  onUndo: (wordId: string) => void;
  undoing: boolean;
  undoError: string | null;
};

export function FixSheet({ line, date, index, onIndex, onClose, onUndo, undoing, undoError }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const navigate = useNavigate();
  const startChat = useStartChat();
  const c = line.correction!;
  const fixes = c.fixes;
  const fix = fixes[index]!;
  const total = fixes.length;
  // Lines corrected before each fix had its own why: the line's one explanation stands in.
  const why = fix.why ?? (fixes.some((f) => f.why) ? null : c.explanation);
  const whyIsLine = !fix.why && !!why && total > 1;

  const heading = useRef<HTMLHeadingElement>(null);

  // Open once: modal on phones (focus trapped, Escape closes), a panel beside the page on desktop.
  // Focus goes to the heading, and back to the mark that opened it on close.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    opener.current = document.activeElement;
    if (window.matchMedia(DESKTOP).matches) dialog.show();
    else dialog.showModal();
    heading.current?.focus();
    return () => {
      if (dialog.open) dialog.close();
      if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus();
    };
  }, []);

  // Stepping to the first or last fix disables the button that had focus: hand it to the heading.
  useEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLButtonElement && active.disabled) heading.current?.focus();
  }, [index]);

  const go = (i: number) => {
    if (i >= 0 && i < total) onIndex(i);
  };
  const onKey = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowRight") go(index + 1);
    else if (e.key === "ArrowLeft") go(index - 1);
  };

  const ask = () =>
    startChat.mutate({ journalDate: date }, { onSuccess: ({ id }) => navigate(`/ask/${id}`, { state: { draft: askAbout(fix) } }) });

  const wrote = line.attempt ? markSegments(line.attempt, fixes, (f) => f.wrong).segments : [];

  return (
    <dialog
      ref={ref}
      className={s.sheet}
      aria-labelledby="fix-heading"
      onKeyDown={onKey}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // A tap on the backdrop (the dialog itself, outside its body) closes it.
        if (e.target === ref.current) onClose();
      }}
    >
      <div className={s.body}>
        <span className={s.grip} aria-hidden="true" />
        <div className={s.head}>
          <h2 id="fix-heading" ref={heading} tabIndex={-1} className={s.count} aria-live="polite">
            Fix {index + 1} of {total}
          </h2>
          {fix.kind ? <span className={s.kind}>{KIND_LABELS[fix.kind]}</span> : null}
          <button type="button" className={s.close} onClick={onClose} aria-label="Close">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2.5 2.5l9 9M11.5 2.5l-9 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <p className={s.change}>
          <del className={s.wrong} lang="fr">
            {fix.wrong}
          </del>
          <span className={s.arrow} aria-label="becomes">
            →
          </span>
          <span className={s.right} lang="fr">
            {fix.right || "(leave it out)"}
          </span>
        </p>

        {why ? (
          <>
            {whyIsLine ? <p className={s.label}>About this line</p> : null}
            <p className={s.why}>{why}</p>
          </>
        ) : null}

        {line.attempt ? (
          <>
            <p className={s.label}>You wrote</p>
            <p className={s.wrote} lang="fr">
              {wrote.map((seg, i) =>
                seg.fix === null ? (
                  <span key={i}>{seg.text}</span>
                ) : (
                  <mark key={i} className={seg.fix === index ? s.wroteOn : s.wroteMark}>
                    {seg.text}
                  </mark>
                ),
              )}
            </p>
          </>
        ) : null}

        {c.added.map((a) => (
          <div key={a.wordId} className={s.pool}>
            <span className={s.poolTag}>{a.isNew ? "+ Pool" : "Tomorrow"}</span>
            <span className={s.poolText}>
              <span lang="fr" className={s.poolWord}>
                {a.lemma}
              </span>{" "}
              {a.isNew ? "added" : "comes back tomorrow"}
            </span>
            {a.isNew ? (
              <button type="button" className={s.undo} onClick={() => onUndo(a.wordId)} disabled={undoing}>
                Undo
              </button>
            ) : null}
          </div>
        ))}

        {undoError ? (
          <p className={s.error} role="alert">
            {undoError}
          </p>
        ) : null}
        {startChat.error ? (
          <p className={s.error} role="alert">
            {startChat.error instanceof ApiError ? startChat.error.message : "Couldn't open Ask. Try again."}
          </p>
        ) : null}

        <div className={s.actions}>
          <button type="button" className={s.ask} onClick={ask} disabled={startChat.isPending}>
            {startChat.isPending ? "Opening…" : "Ask about this"}
          </button>
          {total > 1 ? (
            <div className={s.pager} role="group" aria-label="Fixes in this line">
              <button type="button" className={s.step} onClick={() => go(index - 1)} disabled={index === 0} aria-label="Previous fix">
                ‹
              </button>
              <span className={s.pageCount} aria-hidden="true">
                {index + 1} / {total}
              </span>
              <button type="button" className={s.step} onClick={() => go(index + 1)} disabled={index === total - 1} aria-label="Next fix">
                ›
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
