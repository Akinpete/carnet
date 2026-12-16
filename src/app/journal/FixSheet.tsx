// One line's fixes, one at a time (canvas Journal · B): a bottom sheet on
// phones, a side panel at 900px and up, so the page stays a page. The marks
// stay on the ruling; the detail lives here. With no fix chosen it shows the
// line's own notes: a shown line, or the words a right line added.
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useNavigate } from "react-router";
import type { JournalLine } from "../../shared/types.ts";
import { ApiError } from "../lib/api.ts";
import { useStartChat } from "../lib/ask.ts";
import { askAbout, fixesOf, KIND_GROUP, KIND_LABELS, markSegments } from "./marks.ts";
import s from "./FixSheet.module.css";

const DESKTOP = "(min-width: 900px)";
const GROUP_CLASS = { spelling: s.kindSpelling, grammar: s.kindGrammar, word: s.kindWord } as const;

type Props = {
  line: JournalLine;
  date: string;
  /** The fix shown, or null for the line's own notes. */
  index: number | null;
  onIndex: (i: number) => void;
  onClose: () => void;
  onUndo: (wordId: string) => void;
  undoing: boolean;
  undoError: string | null;
};

export function FixSheet({ line, date, index, onIndex, onClose, onUndo, undoing, undoError }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const navigate = useNavigate();
  const startChat = useStartChat();
  const c = line.correction!;
  const fixes = fixesOf(c);
  const total = fixes.length;
  const fix = index === null ? null : fixes[index]!;
  // Lines corrected before each fix had its own why: the line's one explanation stands in.
  const why = fix?.leftOut ? null : fix ? (fix.why ?? (c.fixes.some((f) => f.why) ? null : c.explanation)) : null;
  const whyIsLine = !!fix && !fix.why && !!why && total > 1;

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
    } else if (index !== null && e.key === "ArrowRight") go(index + 1);
    else if (index !== null && e.key === "ArrowLeft") go(index - 1);
  };

  const draft = fix ? askAbout(fix) : `Can you explain « ${line.french ?? ""} »?`;
  const ask = () => startChat.mutate({ journalDate: date }, { onSuccess: ({ id }) => navigate(`/ask/${id}`, { state: { draft } }) });

  // What was written, with each fix's wrong words marked (what was left out isn't in it).
  const wrote = fix && line.attempt ? markSegments(line.attempt, c.fixes, (f) => f.wrong).segments : [];
  const shown = line.mode === "reveal";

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
        // A tap on the dimmed page (the dialog itself, outside its body) closes it.
        if (e.target === ref.current) onClose();
      }}
    >
      <div className={s.body}>
        <span className={s.grip} aria-hidden="true" />
        <div className={s.head}>
          <h2 id="fix-heading" ref={heading} tabIndex={-1} className={s.count} aria-live="polite">
            {index === null ? (shown ? "Shown" : "First try") : `Fix ${index + 1} of ${total}`}
          </h2>
          {fix?.leftOut ? (
            <span className={`${s.kind} ${s.kindWord}`}>Left out</span>
          ) : fix?.kind ? (
            <span className={`${s.kind} ${GROUP_CLASS[KIND_GROUP[fix.kind]]}`}>{KIND_LABELS[fix.kind]}</span>
          ) : null}
          <button type="button" className={s.close} onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        {fix?.leftOut ? (
          <>
            <p className={s.label}>You didn't write</p>
            <p className={s.skipped}>{fix.leftOut}</p>
            <p className={s.label}>In French</p>
            <p className={s.line} lang="fr" translate="no">
              {fix.right}
            </p>
            {line.attempt ? (
              <>
                <p className={s.label}>You wrote</p>
                <p className={s.wrote} lang="fr" translate="no">
                  {line.attempt}
                </p>
              </>
            ) : null}
          </>
        ) : fix ? (
          <>
            <p className={s.change}>
              <del className={s.wrong} lang="fr" translate="no">
                {fix.wrong}
              </del>
              <span className={s.arrow} aria-label="becomes">
                →
              </span>
              <span className={s.right} lang="fr" translate="no">
                {fix.right || "(leave it out)"}
              </span>
            </p>

            {why ? (
              <>
                {whyIsLine ? <p className={s.label}>About this line</p> : null}
                <p className={whyIsLine ? s.whyAfterLabel : s.why}>{why}</p>
              </>
            ) : null}

            {line.attempt ? (
              <>
                <p className={s.label}>You wrote</p>
                <p className={s.wrote} lang="fr" translate="no">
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
          </>
        ) : (
          <>
            <p className={s.line} lang="fr" translate="no">
              {line.french}
            </p>
            <p className={s.why}>{shown ? "You asked to see this one." : "Right first try. Nothing to fix."}</p>
          </>
        )}

        {c.added.map((a) => (
          <div key={a.wordId} className={s.pool}>
            <span className={s.poolTag}>{a.isNew ? "+ Pool" : "Tomorrow"}</span>
            <span className={s.poolText}>
              <span lang="fr" translate="no" className={s.poolWord}>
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
          {index !== null && total > 1 ? (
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
