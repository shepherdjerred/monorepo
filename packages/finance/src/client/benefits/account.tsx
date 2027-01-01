import { shortDay, plural } from "@shepherdjerred/finance/client/format.ts";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import type {
  AccountBenefits,
  Overview,
  Setting,
} from "@shepherdjerred/finance/engine/benefits/types.ts";
import { parseDollarsToCents } from "@shepherdjerred/finance/engine/money.ts";
import { Link } from "@tanstack/react-router";
import { BenefitsData } from "./overview.tsx";
import { Decisions, type BenefitEdits, useBenefitEdits } from "./edits.tsx";
import { LinkTransaction } from "./link.tsx";
import { cadenceNames, money, priceText } from "./summary.ts";

type Props = { readonly item: AccountBenefits; readonly data: Overview };

function field(form: FormData, key: string) {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function Settings({
  item,
  data,
  edits,
}: Props & { readonly edits: BenefitEdits }) {
  const settings = item.settings;
  return (
    <details className="more">
      <summary>Product settings</summary>
      <form
        aria-label="Product settings"
        className="benefit-stack"
        method="post"
        onSubmit={(e) => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          const updated: Setting = {
            ...settings,
            waived: fields.has("waived"),
          };
          for (const key of [
            "productId",
            "anniversary",
            "since",
            "airline",
          ] as const) {
            const value = field(fields, key);
            updated[key] = value === "" ? undefined : value;
          }
          edits.save(updated);
        }}
      >
        <label className="field">
          <span>Product</span>
          <select name="productId" defaultValue={settings.productId ?? ""}>
            <option value="">Automatic · {item.name}</option>
            <option value="none">No product</option>
            {data.products
              .filter((p) => p.id !== "none")
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
        <label className="field">
          <span>Track from</span>
          <input
            name="since"
            type="date"
            max={data.today}
            defaultValue={settings.since}
          />
        </label>
        <label className="field">
          <span>Membership anniversary</span>
          <input
            name="anniversary"
            type="date"
            defaultValue={settings.anniversary}
          />
        </label>
        <label className="field">
          <span>Selected airline</span>
          <input
            name="airline"
            maxLength={80}
            defaultValue={settings.airline}
          />
        </label>
        <label className="choice">
          <input
            name="waived"
            type="checkbox"
            defaultChecked={settings.waived}
          />
          Fee waived
        </label>
        <button
          type="submit"
          className="button primary"
          disabled={edits.pending}
        >
          Save product
        </button>
      </form>
    </details>
  );
}

function Custom({
  item,
  edits,
}: {
  readonly item: AccountBenefits;
  readonly edits: BenefitEdits;
}) {
  const custom = item.settings.custom ?? [];
  return (
    <details className="more">
      <summary>Custom benefits</summary>
      {custom.map((p) => (
        <div className="row" key={p.id}>
          {p.name}
          <button
            type="button"
            className="button"
            disabled={edits.pending}
            onClick={() => {
              edits.save({
                ...item.settings,
                custom: custom.filter((other) => other.id !== p.id),
              });
            }}
          >
            Remove<span className="visually-hidden"> {p.name}</span>
          </button>
        </div>
      ))}
      <form
        aria-label="Custom benefit"
        method="post"
        className="benefit-stack"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const fields = new FormData(form);
          const limit = field(fields, "limit");
          const cadence = cadences.find(
            (key) => key === field(fields, "cadence"),
          );
          if (cadence === undefined) throw new Error("Unknown benefit cadence");
          const benefit = {
            id: "custom-" + crypto.randomUUID(),
            name: field(fields, "name"),
            terms: field(fields, "terms"),
            cadence,
            cap: limit === "" ? null : Number(parseDollarsToCents(limit)),
          };
          edits.save({ ...item.settings, custom: [...custom, benefit] }, () => {
            form.reset();
          });
        }}
      >
        <label className="field">
          <span>Name (required)</span>
          <input name="name" required maxLength={100} />
        </label>
        <label className="field">
          <span>Terms (required)</span>
          <textarea name="terms" required maxLength={500} />
        </label>
        <label className="field">
          <span>Allowance in dollars (optional)</span>
          <input
            name="limit"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0.01"
            max="1000000"
          />
        </label>
        <label className="field">
          <span>Resets</span>
          <select name="cadence">
            {cadences.map((key) => (
              <option key={key} value={key}>
                {cadenceNames[key]}
              </option>
            ))}
          </select>
        </label>
        <button className="button" type="submit" disabled={edits.pending}>
          Add benefit
        </button>
      </form>
    </details>
  );
}

const cadences = [
  "month",
  "quarter",
  "half",
  "year",
  "anniversary",
  "once",
  "fourYears",
] as const;

function AccountPanel({ item, data }: Props) {
  const edits = useBenefitEdits(item.account.id, "fee");
  const latest = item.lastFee ?? item.charges.findLast((row) => row.amount < 0);
  return (
    <section>
      <h3>Benefits and costs</h3>
      <p>
        {item.name} · {priceText(item)}
        {item.settings.waived === true && item.price !== null
          ? ` (normally ${money(item.price)}/${item.billing})`
          : null}
      </p>
      {item.url === null ? null : (
        <a href={item.url} rel="noreferrer">
          Published terms
        </a>
      )}
      {latest === undefined ? (
        <p>No fee found in available history.</p>
      ) : (
        <p>
          Last fee {money(-latest.amount)} on{" "}
          {shortDay(latest.date, data.today)}.{" "}
          {item.previousFee !== undefined && item.previousFee !== -latest.amount
            ? `Previous fee ${money(item.previousFee)}.`
            : null}
        </p>
      )}
      {item.renewal === null ? null : (
        <p>Projected renewal {shortDay(item.renewal, "")}</p>
      )}
      <Link to="/benefits" search={{ in: item.account.id }}>
        {plural(item.perks.length, "benefit")} · {money(item.credits)} credited
        this year
      </Link>
      <details className="more">
        <summary>Check fee charges</summary>
        {item.charges.map((charge) => (
          <div className="benefit-stack" key={charge.id}>
            <Row
              opens={{ tx: charge.id }}
              title={charge.label}
              note={charge.reason}
              value={money(charge.amount)}
            />
            {charge.decisionId === undefined ? (
              <button
                type="button"
                className="button"
                disabled={edits.pending}
                onClick={() => {
                  edits.decide({ action: "reject", transactionId: charge.id });
                }}
              >
                Exclude fee on {shortDay(charge.date, data.today)}
              </button>
            ) : null}
          </div>
        ))}
        <LinkTransaction fee edits={edits} item={item} />
        <Decisions item={item} perkId="fee" edits={edits} />
      </details>
      <Settings item={item} data={data} edits={edits} />
      <Custom item={item} edits={edits} />
      {edits.message}
    </section>
  );
}

export function AccountBenefitsSection({ id }: { readonly id: string }) {
  return (
    <BenefitsData>
      {(data) => {
        const item = data.accounts.find((entry) => entry.account.id === id);
        return item === undefined ? null : (
          <AccountPanel item={item} data={data} />
        );
      }}
    </BenefitsData>
  );
}
