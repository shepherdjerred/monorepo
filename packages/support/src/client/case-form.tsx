import { useMutation } from "@tanstack/react-query";
import { useState, type SubmitEvent, type ReactNode } from "react";
import { Button, Dialog, Field, State } from "@shepherdjerred/console-ui";
import {
  CreateSchema,
  KindSchema,
  ProductSchema,
  type Product,
  type WriteReceipt,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { PRODUCTS, PRODUCT_IDS } from "./inbox-model.ts";
import { useRequestId, writeFailed } from "./inbox-data.ts";
import { useTRPC } from "./trpc.ts";

export const KIND_LABELS = {
  question: "Question",
  bug: "Bug",
  idea: "Idea",
} as const;

export const CONTEXT_LABELS: Readonly<Record<string, string>> = {
  category: "Category",
  diagnosticRef: "Diagnostic reference",
  episode: "Season and episode",
  lesson: "Lesson",
  location: "Location · Staff only",
  position: "Playback position",
  server: "Server",
  session: "Playback session",
  ticketNumber: "Minecraft ticket",
  title: "Media title",
};

const CONTEXT_FIELDS: Readonly<Record<Product, readonly string[]>> = {
  scout: ["server", "category"],
  media: ["title", "episode", "category", "position"],
  streambot: ["session", "position"],
  tsmc: ["server", "category", "location"],
  bsk: ["lesson"],
};

export function ReadableOptions<Value extends string>({
  values,
  labels,
}: {
  readonly values: readonly Value[];
  readonly labels: Readonly<Record<Value, string>>;
}): ReactNode {
  return values.map((value) => (
    <option key={value} value={value}>
      {labels[value]}
    </option>
  ));
}

function captureContext(
  product: Product,
  form: FormData,
): Record<string, string> {
  const entries = CONTEXT_FIELDS[product].flatMap((field) => {
    const value = form.get(`context-${field}`);
    return typeof value === "string" && value.trim().length > 0
      ? [[field, value.trim()] as const]
      : [];
  });
  return Object.fromEntries(entries);
}

function CreateCaseForm({
  initialProduct,
  onCancel,
  onCreated,
}: {
  readonly initialProduct: Product;
  readonly onCancel: () => void;
  readonly onCreated: (receipt: WriteReceipt) => Promise<void>;
}): React.JSX.Element {
  const [product, setProduct] = useState(initialProduct);
  const [validation, setValidation] = useState<string>();
  const request = useRequestId();
  const trpc = useTRPC();
  const create = useMutation(
    trpc.create.mutationOptions({
      onSuccess: async (receipt) => {
        request.complete();
        await onCreated(receipt);
      },
    }),
  );

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const input = {
      product,
      title: fields.get("title"),
      requester: fields.get("requester"),
      kind: fields.get("kind"),
      body: fields.get("body"),
      context: captureContext(product, fields),
    };
    const parsed = CreateSchema.safeParse({
      ...input,
      requestId: request.requestId(input),
    });
    if (!parsed.success) {
      setValidation(
        parsed.error.issues[0]?.message ?? "Check the required fields.",
      );
      return;
    }
    setValidation(undefined);
    create.mutate(parsed.data);
  }

  return (
    <form className="support-form" onSubmit={submit}>
      <div className="support-form-grid">
        <Field label="Product">
          {(control) => (
            <select
              {...control}
              value={product}
              onChange={(event) => {
                setProduct(ProductSchema.parse(event.target.value));
              }}
            >
              {PRODUCT_IDS.map((id) => (
                <option key={id} value={id}>
                  {PRODUCTS[id].label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Type">
          {(control) => (
            <select {...control} name="kind" defaultValue="question">
              <ReadableOptions
                values={KindSchema.options}
                labels={KIND_LABELS}
              />
            </select>
          )}
        </Field>
      </div>
      <Field label={product === "tsmc" ? "Player" : "Requester"}>
        {(control) => (
          <input {...control} name="requester" required maxLength={120} />
        )}
      </Field>
      <div className="support-form-grid" key={product}>
        {CONTEXT_FIELDS[product].map((field) => (
          <Field label={CONTEXT_LABELS[field] ?? field} key={field}>
            {(control) => (
              <input {...control} name={`context-${field}`} maxLength={240} />
            )}
          </Field>
        ))}
      </div>
      <Field label="Subject">
        {(control) => (
          <input {...control} name="title" required maxLength={120} />
        )}
      </Field>
      <Field label="Report">
        {(control) => (
          <textarea
            {...control}
            name="body"
            required
            rows={4}
            maxLength={8000}
          />
        )}
      </Field>
      {validation === undefined ? null : (
        <State kind="error">{validation}</State>
      )}
      {create.error === null ? null : (
        <State kind="error">{writeFailed(create.error)}</State>
      )}
      <div className="support-actions">
        <Button type="button" onClick={onCancel} disabled={create.isPending}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={create.isPending}>
          {create.isPending ? "Creating…" : "Create case"}
        </Button>
      </div>
    </form>
  );
}

export function NewCase({
  initialProduct,
  open,
  onClose,
  onCreated,
}: {
  readonly initialProduct: Product;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onCreated: (receipt: WriteReceipt) => Promise<void>;
}): React.JSX.Element {
  return (
    <Dialog
      title="New case"
      description="Record a report in Support. Cases with an unverified requester can hold private notes."
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      {open ? (
        <CreateCaseForm
          initialProduct={initialProduct}
          onCancel={onClose}
          onCreated={onCreated}
        />
      ) : null}
    </Dialog>
  );
}
