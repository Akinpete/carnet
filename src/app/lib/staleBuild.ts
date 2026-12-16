// After a deploy, a tab still running the old build can ask for a chunk the
// new deploy removed. The server answers 404 and the import fails. Reload
// once onto the new build; a guard in sessionStorage stops it ever looping.

const GUARD = "carnet.reloadedForNewBuild";
/** Once the app has run this long without a failed import, a later deploy may reload it again. */
const SETTLED_MS = 15_000;

/** The ways browsers say a module or chunk failed to load. */
const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|is not a valid JavaScript MIME type|Unable to preload CSS|Loading (CSS )?chunk [\w-]+ failed|ChunkLoadError/i;

export function isChunkError(err: unknown): boolean {
  if (!err) return false;
  const text = err instanceof Error ? `${err.name}: ${err.message}` : typeof err === "string" ? err : "";
  return CHUNK_ERROR.test(text);
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Reloads unless it already did in this tab; true if a reload is under way. */
export function reloadOnce(store: Store | null = session(), reload: () => void = () => location.reload()): boolean {
  if (!store) return false;
  try {
    if (store.getItem(GUARD)) return false;
    store.setItem(GUARD, String(Date.now()));
  } catch {
    return false;
  }
  reload();
  return true;
}

export function installStaleBuildRecovery() {
  // Vite fires this when a lazy route's chunk or its CSS fails to load.
  window.addEventListener("vite:preloadError", (event) => {
    if (reloadOnce()) event.preventDefault();
  });
  window.addEventListener("unhandledrejection", (event) => {
    if (isChunkError(event.reason)) reloadOnce();
  });
  // Running fine: clear the guard, so the next deploy can recover this tab too.
  window.setTimeout(() => {
    try {
      session()?.removeItem(GUARD);
    } catch {
      // Nothing to clear.
    }
  }, SETTLED_MS);
}

function session(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}
