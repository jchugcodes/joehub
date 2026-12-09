/**
 * GF: the cheap change check a poll uses. Each area keeps one version number on the server, bumped on every write.
 * A poll reads only that number and loads the full list when it differs from the one the page last loaded.
 */

export function createVersionWatch(path, fetchImpl = (...args) => fetch(...args)) {
  let seen = null;
  return {
    /** The server's version, or null when it can't be read (a poll then does nothing and tries again later). */
    async read() {
      try {
        const response = await fetchImpl(path, { cache: "no-store" });
        if (!response.ok) return null;
        const body = await response.json();
        return body && typeof body.version === "string" ? body.version : null;
      } catch {
        return null;
      }
    },
    /** Remember the version a full load matched. */
    mark(version) {
      if (version !== null && version !== undefined) seen = version;
    },
    moved(version) {
      return version !== null && version !== undefined && version !== seen;
    },
    seen: () => seen,
  };
}

/** One poll tick: read the version, and run the full load only if it moved. Returns true when it loaded. */
export async function pollIfChanged(watch, load) {
  const version = await watch.read();
  if (!watch.moved(version)) return false;
  await load(version);
  return true;
}
