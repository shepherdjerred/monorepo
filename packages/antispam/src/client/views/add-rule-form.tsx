import { useState } from "react";
import {
  Field,
  FormActions,
  Select,
  Switch,
  Textarea,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import {
  MATCH_FIELD_OPTIONS,
  RULE_ACTION_OPTIONS,
  RULE_KIND_OPTIONS,
  RuleActionSchema,
  RuleKindSchema,
  type AccountPolicyItem,
  type RuleActionValue,
  type RuleKindValue,
} from "@shepherdjerred/antispam/client/format.ts";

export type NewRuleInput = {
  readonly kind: RuleKindValue;
  readonly action: RuleActionValue;
  readonly scopeAccountId: string | null;
  readonly matchField: string | null;
  readonly matchValue: string | null;
  readonly promptText: string | null;
  readonly enabled: boolean;
};

export type AddRuleFormProps = {
  readonly accounts: readonly AccountPolicyItem[];
  readonly isPending: boolean;
  readonly onSubmitRule: (input: NewRuleInput, reset: () => void) => void;
};

function defaultActionForKind(
  kind: RuleKindValue,
  current: RuleActionValue,
): RuleActionValue {
  if (kind === "allowlist") return "keep";
  if (kind === "blocklist" || kind === "alias_quarantine") return "move_spam";
  return current;
}

export function AddRuleForm({
  accounts,
  isPending,
  onSubmitRule,
}: AddRuleFormProps): React.JSX.Element {
  const [kind, setKind] = useState<RuleKindValue>("allowlist");
  const [action, setAction] = useState<RuleActionValue>("keep");
  const [scopeAccountId, setScopeAccountId] = useState<string>("all");
  const [matchField, setMatchField] = useState<string>("from_address");
  const [matchValue, setMatchValue] = useState<string>("");
  const [promptText, setPromptText] = useState<string>("");
  const [enabled, setEnabled] = useState<boolean>(true);
  const [formError, setFormError] = useState<string | null>(null);

  const scopeOptions: readonly PickerOption[] = [
    { value: "all", label: "All accounts" },
    ...accounts.map((account) => ({
      value: account.accountId,
      label: account.emailAddress,
    })),
  ];

  const handleSubmit = (): void => {
    const isPromptRule = kind === "llm_prompt";
    if (isPromptRule && promptText.trim() === "") {
      setFormError("Enter plain-English prompt guidance for this LLM rule.");
      return;
    }
    if (!isPromptRule && matchValue.trim() === "") {
      setFormError("Enter a match value for this deterministic rule.");
      return;
    }
    setFormError(null);
    onSubmitRule(
      {
        kind,
        action,
        scopeAccountId: scopeAccountId === "all" ? null : scopeAccountId,
        matchField: isPromptRule ? null : matchField,
        matchValue: isPromptRule ? null : matchValue.trim(),
        promptText: isPromptRule ? promptText.trim() : null,
        enabled,
      },
      () => {
        setMatchValue("");
        setPromptText("");
      },
    );
  };

  return (
    <form
      className="antispam-form"
      onSubmit={(event) => {
        event.preventDefault();
        handleSubmit();
      }}
    >
      <div className="antispam-form-grid">
        <Field label="Rule kind">
          {(control) => (
            <Select
              id={control.id}
              label="Rule kind"
              value={kind}
              options={RULE_KIND_OPTIONS}
              fill
              onValueChange={(next) => {
                const parsed = RuleKindSchema.parse(next);
                setKind(parsed);
                setAction((prev) => defaultActionForKind(parsed, prev));
              }}
            />
          )}
        </Field>

        <Field label="Action">
          {(control) => (
            <Select
              id={control.id}
              label="Action"
              value={action}
              options={RULE_ACTION_OPTIONS}
              fill
              onValueChange={(next) => {
                setAction(RuleActionSchema.parse(next));
              }}
            />
          )}
        </Field>

        <Field label="Account scope">
          {(control) => (
            <Select
              id={control.id}
              label="Account scope"
              value={scopeAccountId}
              options={scopeOptions}
              fill
              onValueChange={setScopeAccountId}
            />
          )}
        </Field>

        {kind === "llm_prompt" ? null : (
          <Field label="Match field">
            {(control) => (
              <Select
                id={control.id}
                label="Match field"
                value={matchField}
                options={MATCH_FIELD_OPTIONS}
                fill
                onValueChange={setMatchField}
              />
            )}
          </Field>
        )}
      </div>

      {kind === "llm_prompt" ? (
        <Field
          label="Plain-English LLM prompt rule"
          hint="Appended to classifier guidance for matching accounts."
          error={formError ?? undefined}
        >
          {(control) => (
            <Textarea
              {...control}
              rows={3}
              placeholder="e.g. Treat unsolicited agency outreach pitching SEO or link-building as llm_cold_outreach."
              value={promptText}
              onChange={(event) => {
                setPromptText(event.currentTarget.value);
              }}
            />
          )}
        </Field>
      ) : (
        <Field
          label="Match value"
          hint="Exact address, domain, alias, or substring."
          error={formError ?? undefined}
        >
          {(control) => (
            <input
              {...control}
              type="text"
              placeholder="e.g. recruiter@example.com or leaked@sjer.red"
              value={matchValue}
              onChange={(event) => {
                setMatchValue(event.currentTarget.value);
              }}
            />
          )}
        </Field>
      )}

      <Switch
        label="Enabled immediately"
        checked={enabled}
        onCheckedChange={setEnabled}
      />

      <FormActions
        submit="Add rule"
        pending={isPending}
        pendingLabel="Adding rule…"
      />
    </form>
  );
}
