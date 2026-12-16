// Carnet's own error screen, in place of React Router's default: one plain
// sentence and a way out. The raw message and stack never reach the learner.
import { useEffect } from "react";
import { useRouteError } from "react-router";
import { isChunkError, reloadOnce } from "../lib/staleBuild.ts";
import { Button } from "./Button.tsx";
import s from "./AppError.module.css";

export function AppError() {
  const error = useRouteError();
  const stale = isChunkError(error);
  // A screen from the last build is gone: the first time, quietly load the new one.
  useEffect(() => {
    if (stale) reloadOnce();
    else console.error(error);
  }, [stale, error]);

  return (
    <main className={s.screen}>
      <h1 className={s.title}>{stale ? "Carnet has been updated." : "This screen didn't load."}</h1>
      <p className={s.line}>{stale ? "Reload to open the new version." : "Your words and answers are safe. Reload to try again."}</p>
      <Button variant="ink" onClick={() => location.reload()}>Reload</Button>
      <a className={s.home} href="/">
        Back to Capture
      </a>
    </main>
  );
}
