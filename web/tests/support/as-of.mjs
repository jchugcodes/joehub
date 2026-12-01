/**
 * The synthetic ledger is all November 2026, so a browser test that reads Finance must not depend on
 * today's date. This script runs in the page before the app and adds a fixed asOf to every Finance API
 * call that does not already carry one, so the pin survives client-side tab switches (FinanceTabs links
 * do not carry asOf). A test that sets its own asOf in the URL keeps it.
 */
export const PINNED_AS_OF = "2026-11-20T12:00:00-05:00";

export function pinAsOfScript(asOf = PINNED_AS_OF) {
  return `(() => {
  const real = window.fetch.bind(window);
  const pin = (url) => {
    if (!url.includes("/api/finance/") || /[?&]asOf=/.test(url)) return url;
    return url + (url.includes("?") ? "&" : "?") + "asOf=" + encodeURIComponent(${JSON.stringify(asOf)});
  };
  window.fetch = (input, init) => {
    if (typeof input === "string") return real(pin(input), init);
    if (input instanceof URL) return real(pin(input.href), init);
    if (input instanceof Request && pin(input.url) !== input.url) return real(new Request(pin(input.url), input), init);
    return real(input, init);
  };
})();`;
}
