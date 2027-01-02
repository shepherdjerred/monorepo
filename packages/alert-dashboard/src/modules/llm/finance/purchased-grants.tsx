import { Button, Field } from "@shepherdjerred/console-ui";
import { useId } from "react";
export type Reserve = {
  id: string;
  amount: string;
  start: string;
  end: string;
};
export function PurchasedGrants({
  reserves,
  onChange,
}: {
  readonly reserves: Reserve[];
  readonly onChange: (value: Reserve[]) => void;
}) {
  const id = useId();
  return (
    <>
      {reserves.map((reserve, index) => (
        <fieldset className="llm-form-grid" key={reserve.id}>
          <legend>Purchased grant {index + 1}</legend>
          {(
            [
              ["amount", "Remaining (USD)"],
              ["start", "Granted on"],
              ["end", "Expires on"],
            ] as const
          ).map(([key, label]) => (
            <Field key={key} id={`${id}-${reserve.id}-${key}`} label={label}>
              {(control) => (
                <input
                  {...control}
                  type={key === "amount" ? "number" : "date"}
                  required={key === "amount"}
                  step={key === "amount" ? "any" : undefined}
                  min={key === "amount" ? 0 : undefined}
                  name={`${reserve.id}-${key}`}
                  value={reserve[key]}
                  onChange={(event) => {
                    onChange(
                      reserves.with(index, {
                        ...reserve,
                        [key]: event.target.value,
                      }),
                    );
                  }}
                />
              )}
            </Field>
          ))}
          <Button
            type="button"
            onClick={() => {
              onChange(reserves.filter((item) => item.id !== reserve.id));
            }}
          >
            Remove grant
          </Button>
        </fieldset>
      ))}
      <Button
        type="button"
        onClick={() => {
          onChange([
            ...reserves,
            {
              id: crypto.randomUUID(),
              amount: "",
              start: "",
              end: "",
            },
          ]);
        }}
      >
        Add purchased grant
      </Button>
    </>
  );
}
