import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cents, shortDay } from "@shepherdjerred/finance/client/format.ts";
import { useTRPC, problemOf } from "@shepherdjerred/finance/client/trpc.ts";
import type { Plan } from "@shepherdjerred/finance/server/ledger/bill-types.ts";
import { useId } from "react";

const cadences = [
  "weekly",
  "biweekly",
  "monthly",
  "quarterly",
  "annual",
] as const;

function value(fields: FormData, key: string) {
  const v = fields.get(key);
  if (typeof v !== "string") throw new TypeError("Missing bill field " + key);
  return v;
}

function ScheduleActions({
  plan,
  pending,
  stop,
}: {
  readonly plan: Plan | undefined;
  readonly pending: boolean;
  readonly stop: (plan: Plan) => void;
}) {
  return (
    <div className="actions">
      <button className="button primary" type="submit" disabled={pending}>
        {plan?.active === false
          ? "Resume tracking"
          : plan?.possible === true
            ? "Track bill"
            : "Save bill"}
      </button>
      {plan?.active === true ? (
        <button
          className="button"
          type="button"
          disabled={pending}
          onClick={() => {
            stop(plan);
          }}
        >
          {plan.possible ? "Dismiss" : "Stop tracking"}
        </button>
      ) : null}
    </div>
  );
}

function Schedule({
  plan,
  today,
}: {
  readonly plan?: Plan;
  readonly today: string;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const save = useMutation(
    trpc.bills.save.mutationOptions({
      onSuccess: async () =>
        queryClient.invalidateQueries({ queryKey: trpc.bills.pathKey() }),
    }),
  );
  const title = useId();
  return (
    <details className="more">
      <summary id={title}>
        {plan === undefined
          ? "Add a bill"
          : `${plan.name} · ${plan.variable ? "About " : ""}${cents(plan.amount)} ${plan.cadence} · ${plan.active ? shortDay(plan.nextDueDate, today) : "Off"}`}
      </summary>
      <form
        className="benefit-stack"
        method="post"
        aria-labelledby={title}
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const fields = new FormData(form);
          const cadence = cadences.find((c) => c === value(fields, "cadence"));
          if (cadence === undefined) throw new Error("Unknown cadence");
          save.mutate(
            {
              ...(plan === undefined ? {} : { id: plan.id }),
              name: value(fields, "name"),
              amount: Number(value(fields, "amount")),
              cadence,
              nextDueDate: value(fields, "due"),
              active: true,
            },
            {
              onSuccess: () => {
                if (plan === undefined) form.reset();
              },
            },
          );
        }}
      >
        {plan === undefined ? (
          <p className="soft">
            Use the merchant name on the statement to match payments, or “Rent”
            for rent payments.
          </p>
        ) : (
          <Link to="/transactions" search={{ search: plan.name }}>
            View transactions
          </Link>
        )}
        <label className="field">
          <span>Merchant (required)</span>
          <input
            name="name"
            readOnly={plan !== undefined}
            defaultValue={plan?.name}
            required
            maxLength={250}
          />
        </label>
        <label className="field">
          <span>Expected amount in dollars (required)</span>
          <input
            type="number"
            name="amount"
            defaultValue={plan?.amount}
            min="0.01"
            max="1000000"
            inputMode="decimal"
            step="0.01"
            required
          />
        </label>
        <label className="field">
          <span>Repeats</span>
          <select name="cadence" defaultValue={plan?.cadence ?? "monthly"}>
            {cadences.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Next due date (required)</span>
          <input
            type="date"
            name="due"
            defaultValue={plan?.nextDueDate ?? today}
            required
            min="1900-01-01"
            max="9998-12-31"
          />
        </label>
        <ScheduleActions
          plan={plan}
          pending={save.isPending}
          stop={(current) => {
            const { id, name, amount, cadence, nextDueDate } = current;
            save.mutate({
              id,
              name,
              amount,
              cadence,
              nextDueDate,
              active: false,
            });
          }}
        />
        <p className="soft">
          Only changes Finance. Contact the provider to cancel a subscription.
        </p>
        {save.isError ? (
          <p role="alert" className="bad">
            {problemOf(save.error)}
          </p>
        ) : (
          <p role="status">{save.isSuccess ? "Saved." : null}</p>
        )}
      </form>
    </details>
  );
}

export function Schedules({
  plans,
  today,
}: {
  readonly plans: readonly Plan[];
  readonly today: string;
}) {
  const possible = plans.filter((p) => p.possible);
  const tracked = plans.filter((p) => !p.possible);
  return (
    <section className="two">
      <div>
        <h2 className="group-head">Manage bills</h2>
        <Schedule today={today} />
        {tracked.length === 0 ? null : (
          <details className="more">
            <summary>
              Edit schedules and stopped bills ({tracked.length})
            </summary>
            {tracked.map((plan) => (
              <Schedule key={plan.id} plan={plan} today={today} />
            ))}
          </details>
        )}
      </div>
      {possible.length === 0 ? null : (
        <div>
          <h2 className="group-head">Possible recurring expenses</h2>
          <p className="soft">Excluded from totals until confirmed.</p>
          {possible.map((plan) => (
            <Schedule key={plan.id} plan={plan} today={today} />
          ))}
        </div>
      )}
    </section>
  );
}
