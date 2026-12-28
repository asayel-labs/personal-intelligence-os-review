import Link from "next/link";
import { cookies, headers } from "next/headers";
import { fmt } from "@/components/inbox/format";
import { findClient } from "@/lib/external/client";
import { isLocal, readRequest, redirectAllowed, REQUEST_COOKIE, serverOrigin } from "@/lib/external/oauth";
import { sharedCount } from "@/lib/external/service";
import { context } from "@/lib/memory/service";
import type { Locale } from "@/lib/i18n/config";
import type { DictionaryShape } from "@/lib/i18n/dictionaries/ar";
import { ConsentForm } from "./ConsentForm";

/** One screen before anything is read: who asks, where the answer goes, what they would see, and until when. */
export async function AuthorizeBody({ searchParams, labels, locale }: { searchParams: Promise<Record<string, string | string[] | undefined>>; labels: DictionaryShape["external"]; locale: Locale }) {
  const L = labels.consent;
  const [ctx, sp, jar, h] = await Promise.all([context(), searchParams, cookies(), headers()]);
  const origin = serverOrigin(h.get("host"));
  const kept = jar.get(REQUEST_COOKIE)?.value;
  const q = new URLSearchParams(kept ?? "");
  const client = kept && !sp.problem ? await findClient(q.get("client_id")) : null;
  const r = client && origin && redirectAllowed(client, q.get("redirect_uri") ?? "") ? readRequest(q, origin) : null;
  if (!client || !r?.ok) {
    const problem = sp.problem === "client" ? L.problems.client : sp.problem === "redirect" ? L.problems.redirect : L.problems.none;
    return (
      <>
        <h1 className="display display-md">{L.problemTitle}</h1>
        <p role="alert">{problem}</p>
        <Link className="btn btn-line" href={`/${locale}/settings#set-connections`}>{L.toSettings}</Link>
      </>
    );
  }
  const [count, profile] = await Promise.all([sharedCount(ctx), ctx.db.from("profiles").select("is_demo").eq("user_id", ctx.user.id).maybeSingle()]);
  const back = new URL(r.request.redirectUri).origin;
  return (
    <>
      <p className="label">{L.eyebrow}</p>
      <h1 className="display display-md">{L.title.split("{app}")[0]}<bdi className="latin">{client.name}</bdi>{L.title.split("{app}")[1]}</h1>
      <dl className="st-perms ext-facts">
        <div><dt>{L.from}</dt><dd><bdi className="latin">{client.host}</bdi></dd></div>
        <div><dt>{L.account}</dt><dd><bdi className="latin">{ctx.user.email}</bdi></dd></div>
        <div><dt>{L.back}</dt><dd><bdi className="latin">{back}</bdi>{isLocal(back) && <span className="field-hint">{L.local}</span>}</dd></div>
        <div>
          <dt>{L.sees}</dt>
          <dd>{count ? fmt(labels.sharedCount, { n: count }, locale) : L.nothingShared}</dd>
        </div>
      </dl>
      {profile.data?.is_demo ? <p role="alert">{labels.demo}</p> : <ConsentForm request={kept!} scopes={r.request.scopes} labels={labels} />}
    </>
  );
}
