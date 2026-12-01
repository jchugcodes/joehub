import { loginHref, SIGNIN_ERRORS } from "../../lib/signin.mjs";
import { BrandMark, Wordmark } from "../../components/Brand";

export const dynamic = "force-dynamic";

type Search = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function SignInPage({ searchParams }: { searchParams?: Promise<Search> }) {
  const params = (await searchParams) || {};
  const error = one(params.e) || "";
  const message = (SIGNIN_ERRORS as Record<string, string>)[error] || "";
  const href = loginHref(error, one(params.next));
  return (
    <div data-ready="true" className="finance-type flex min-h-[70vh] min-w-0 flex-col justify-center px-6">
      <BrandMark size={40} className="mb-5" />
      <p className="text-meta text-muted"><Wordmark /></p>
      <h1 className="mt-1 text-title font-medium">Sign in</h1>
      {message ? (
        <p role="status" className="mt-4 text-body text-ink">
          {message}
        </p>
      ) : (
        <p className="mt-4 text-body text-muted">You stay signed in on this device until you sign out.</p>
      )}
      <a
        href={href}
        className="mt-8 inline-flex min-h-12 w-full max-w-sm items-center justify-center rounded-full bg-brand px-6 text-body font-medium text-on-brand"
      >
        Continue with Google
      </a>
    </div>
  );
}
