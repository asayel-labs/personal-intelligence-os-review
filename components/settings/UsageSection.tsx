import { requireUser } from "@/lib/auth/user";
import { createClient } from "@/lib/supabase/server";
import { usageOverview } from "@/lib/ai/usage";
import { dateLocale, type Locale } from "@/lib/i18n/config";
import { aiMode, paidAiAllowed } from "@/lib/ai/mode";

export type UsageLabels = {
  intro: string;
  day: string;
  month: string;
  calls: string;
  tokensIn: string;
  tokensOut: string;
  kind: string;
  model: string;
  limitsSpend: string;
  limitDayTokens: string;
  limitMonthTokens: string;
  limitDayCost: string;
  limitMonthCost: string;
  limitCall: string;
  limitsNote: string;
  limitsInvalid: string;
  limitsTitle: string;
  perHour: string;
  empty: string;
  monthValue: string;
  tableRegion: string;
  kinds: Record<string, string>;
  mode: string;
  modeFree: string;
  modeFreeNote: string;
  modeOpenai: string;
  modeOpenaiNote: string;
  provider: string;
  providerNone: string;
  providerOpenai: string;
  cost: string;
  costFree: string;
  costMeasured: string;
  costUnpriced: string;
  projected: string;
  projectedNote: string;
  withoutAi: string;
  withoutAiList: readonly string[];
  needsAi: string;
  needsAiList: readonly string[];
  details: string;
  howTo: string;
  costShort: string;
  costExact: string;
  costBelowCent: string;
};

/**
 * The AI run mode first, then counts only (no content): what AI features consumed, its cost
 * computed from measured tokens at list price (labelled as such; the invoice is authoritative), a
 * separately labelled month-end estimate, and the limits in force.
 */
export async function UsageSection({
  locale,
  labels: L,
}: {
  locale: Locale;
  labels: UsageLabels;
}) {
  const user = await requireUser();
  const o = await usageOverview(await createClient());
  const nf = new Intl.NumberFormat(dateLocale[locale]);
  const usd = new Intl.NumberFormat(dateLocale[locale], { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4 });
  // Headline money is read, not audited: cents only. The exact figure (4 decimals) is in the details.
  const cents = new Intl.NumberFormat(dateLocale[locale], { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = (n: number) => (n > 0 && n < 0.005 ? L.costBelowCent.replace("{v}", cents.format(0.01)) : cents.format(n));
  // Per account: an account that may not spend sees Free Mode, even where the deployment has a key.
  const free = !paidAiAllowed(process.env, user.id);
  const pair = (used: string, limit: string) => (
    // Locale digits keep the page direction; each number is isolated so "used / limit" reads in order.
    <dd>
      <bdi>{used}</bdi> / <bdi>{limit}</bdi>
    </dd>
  );
  return (
    <div className="settings-body">
      <dl className="usage-totals">
        <div>
          <dt className="label">{L.mode}</dt>
          <dd>{free ? L.modeFree : L.modeOpenai}</dd>
        </div>
        <div>
          <dt className="label">{L.cost}</dt>
          <dd>{free && o.cost.month.usd === 0 ? L.costFree : <bdi>{money(o.cost.month.usd)}</bdi>}</dd>
        </div>
      </dl>
      <p className="field-hint">{free ? L.modeFreeNote : L.modeOpenaiNote}</p>
      {aiMode() === "openai" && o.invalidLimits.length > 0 && (
        <p className="field-hint">
          {L.limitsInvalid} <bdi>{o.invalidLimits.join(", ")}</bdi>
        </p>
      )}
      <details className="fold usage-limits">
        <summary>{L.details}</summary>
        <dl className="usage-totals">
        <div>
            <dt className="label">{L.provider}</dt>
            <dd>{free ? L.providerNone : L.providerOpenai}</dd>
          </div>
        {!free && (
          <div>
            <dt className="label">{L.projected}</dt>
            <dd>
              <bdi>{money(o.cost.projectedMonth)}</bdi>
            </dd>
          </div>
        )}
        <div>
          <dt className="label">{L.month}</dt>
          <dd>
            {L.monthValue
              .replace("{calls}", nf.format(o.month.calls))
              .replace(
                "{tokens}",
                nf.format(o.month.tokensIn + o.month.tokensOut),
              )}
          </dd>
        </div>
        </dl>
        {(!free || o.cost.month.usd > 0) && <p className="field-hint">{L.costShort}</p>}
        {(!free || o.cost.month.usd > 0) && (
          <>
            <p>
              {L.costExact} <bdi>{usd.format(o.cost.month.usd)}</bdi>
              {!free && (
                <>
                  {" · "}
                  {L.projected} <bdi>{usd.format(o.cost.projectedMonth)}</bdi>
                </>
              )}
            </p>
            <p className="field-hint">
              {L.costMeasured.replace("{date}", o.cost.pricesAsOf)}
              {!free && ` ${L.projectedNote}`}
              {o.cost.month.unpriced > 0 && ` ${L.costUnpriced.replace("{n}", nf.format(o.cost.month.unpriced))}`}
            </p>
          </>
        )}
        <p>{L.intro}</p>
        <div className="usage-ai-split">
          <div>
            <h3 className="label">{L.withoutAi}</h3>
            <ul>
              {L.withoutAiList.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="label">{L.needsAi}</h3>
            <ul>
              {L.needsAiList.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </div>
        </div>
        <h3 className="label">{L.limitsSpend}</h3>
        <dl className="usage-totals">
          <div>
            <dt className="label">{L.limitDayCost}</dt>
            {pair(usd.format(o.spent.dayUsd), usd.format(o.limits.dailyUsd))}
          </div>
          <div>
            <dt className="label">{L.limitMonthCost}</dt>
            {pair(usd.format(o.spent.monthUsd), usd.format(o.limits.monthlyUsd))}
          </div>
          <div>
            <dt className="label">{L.limitDayTokens}</dt>
            {pair(nf.format(o.spent.dayTokens), nf.format(o.limits.dailyTokens))}
          </div>
          <div>
            <dt className="label">{L.limitMonthTokens}</dt>
            {pair(nf.format(o.spent.monthTokens), nf.format(o.limits.monthlyTokens))}
          </div>
          <div>
            <dt className="label">{L.limitCall}</dt>
            <dd>
              <bdi>{usd.format(o.limits.callUsd)}</bdi>
            </dd>
          </div>
        </dl>
        <p className="field-hint">{L.limitsNote}</p>
        {o.month.calls === 0 ? (
          <p className="field-hint">{L.empty}</p>
        ) : (
          <div
            className="usage-scroll"
            role="region"
            aria-label={L.tableRegion}
            tabIndex={0}
          >
            <table className="usage-table">
              <caption className="label">{L.month}</caption>
              <thead>
                <tr>
                  <th scope="col">{L.kind}</th>
                  <th scope="col">{L.model}</th>
                  <th scope="col">{L.calls}</th>
                  <th scope="col">{L.tokensIn}</th>
                  <th scope="col">{L.tokensOut}</th>
                </tr>
              </thead>
              <tbody>
                {o.month.byKind.map((r) => (
                  <tr key={`${r.kind}:${r.model}`}>
                    <th scope="row">{L.kinds[r.kind] ?? r.kind}</th>
                    <td className="latin">{r.model}</td>
                    <td>{nf.format(r.calls)}</td>
                    <td>{nf.format(r.tokensIn)}</td>
                    <td>{nf.format(r.tokensOut)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <h3 className="label">{L.limitsTitle}</h3>
        <ul>
          {Object.entries(o.hourlyLimits).map(([k, n]) => (
            <li key={k}>
              {L.kinds[k] ?? k}: {nf.format(n)} {L.perHour}
            </li>
          ))}
        </ul>
        <p className="field-hint">{L.howTo}</p>
      </details>
    </div>
  );
}
