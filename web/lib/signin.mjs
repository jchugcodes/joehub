import { safeNext } from "./session-ttl.mjs";

/** Reasons the sign-in page knows how to explain. Anything else shows the plain page. */
export const SIGNIN_ERRORS = {
  expired: "That sign-in didn't finish. Try again.",
  owner: "That Google account isn't the one joehub knows. Pick a different account.",
  busy: "Too many tries in a row. Wait a minute, then try again.",
  down: "joehub couldn't reach its sign-in service. Try again in a moment.",
};

export function signinHref(error, next) {
  const params = new URLSearchParams();
  if (error && SIGNIN_ERRORS[error]) params.set("e", error);
  const target = safeNext(next);
  if (target !== "/") params.set("next", target);
  const query = params.toString();
  return query ? `/signin?${query}` : "/signin";
}

/** The Google button's link. After a wrong-account error it asks Google to show the account chooser. */
export function loginHref(error, next) {
  const params = new URLSearchParams();
  const target = safeNext(next);
  if (target !== "/") params.set("next", target);
  if (error === "owner") params.set("pick", "1");
  const query = params.toString();
  return query ? `/api/auth/login?${query}` : "/api/auth/login";
}
