/** When the session has ended, an API call answers 401. Send the page to sign-in instead of
 *  leaving it on an error, and come back to the same page after. */
export function isExpiredApiResponse(input, response, origin) {
  if (!response || response.status !== 401) return false;
  let url;
  try {
    url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  if (!url.pathname.startsWith("/api/")) return false;
  return !url.pathname.startsWith("/api/auth/") && !url.pathname.startsWith("/api/session/") && !url.pathname.startsWith("/api/ingest");
}

export function installExpiredFetch(win) {
  if (!win || win.__joehubExpiredFetch) return () => {};
  const original = win.fetch.bind(win);
  let leaving = false;
  win.__joehubExpiredFetch = true;
  win.fetch = async (input, init) => {
    const response = await original(input, init);
    if (!leaving && isExpiredApiResponse(input, response, win.location.origin) && win.location.pathname !== "/signin") {
      leaving = true;
      const next = `${win.location.pathname}${win.location.search}`;
      win.location.assign(next === "/" ? "/signin" : `/signin?next=${encodeURIComponent(next)}`);
    }
    return response;
  };
  return () => {
    win.fetch = original;
    win.__joehubExpiredFetch = false;
  };
}
