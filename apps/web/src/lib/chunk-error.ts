/**
 * Recovery for stale lazy-loaded chunks.
 *
 * Vite emits content-hashed asset names, and a Cloudflare Workers deploy replaces the
 * whole asset set. A tab opened before a deploy still references the old chunk names,
 * which now fall through to the SPA index.html fallback and fail to evaluate as JS.
 * Reloading fetches the current index.html and new chunks; the sessionStorage
 * timestamp keeps a broken/offline reload from looping forever.
 */

const RELOAD_KEY = "cf-pan-chunk-reload";
const RELOAD_COOLDOWN_MS = 10_000;

export function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Loading chunk \S+ failed/i.test(msg);
}

/** Returns true if a reload is allowed now (and records it so an immediate repeat is skipped). */
export function reloadOnce(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? "0");
    if (Date.now() - last < RELOAD_COOLDOWN_MS) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // Storage can be unavailable (privacy mode); still try one reload.
  }
  return true;
}

/** Catch Vite's preload errors globally (e.g. CSS/module preloads outside the router's lazy wrapper). */
export function installChunkReload(): void {
  window.addEventListener("vite:preloadError", (event) => {
    event.preventDefault();
    if (reloadOnce()) window.location.reload();
  });
}
