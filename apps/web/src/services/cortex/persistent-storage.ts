/**
 * Córtex: ask the browser to keep the saved projects and videos.
 *
 * Without this the browser may delete IndexedDB data when the phone runs low on space, and
 * Safari wipes sites that were not opened for 7 days. Chrome on Android grants it silently for
 * sites used often; Safari keeps it for sites added to the home screen. Asking is harmless.
 */
let asked: Promise<boolean> | null = null;

export function requestPersistentStorage(): Promise<boolean> {
  if (asked) return asked;
  asked = (async () => {
    try {
      const storage = typeof navigator === "undefined" ? undefined : navigator.storage;
      if (!storage?.persist) return false;
      if (await storage.persisted?.()) return true;
      return await storage.persist();
    } catch {
      return false;
    }
  })();
  // A refusal now (site still "new" to the browser) can turn into a yes later: ask again next time.
  void asked.then((granted) => {
    if (!granted) asked = null;
  });
  return asked;
}
