import { useId, useState } from "react";
import {
  Button,
  Dialog,
  DialogClose,
  Field,
  Fieldset,
  isComposing,
  RadioGroup,
} from "@shepherdjerred/console-ui";
import { viewIcons } from "./view-icons.tsx";
import type { SavedView } from "./view-params.ts";

export type ViewDraft = {
  name: string;
  icon: string;
  /** The team the view belongs to, or null for every team. */
  teamKey: string | null;
};

/**
 * Name a view, give it an icon and say whose it is: this team's, or every
 * team's. Used to save a new view and to rename or re-scope one.
 */
export function ViewDialog({
  open,
  title,
  submitLabel,
  teamKey,
  view,
  onSubmit,
  onClose,
}: {
  open: boolean;
  title: string;
  submitLabel: string;
  /** The team in view, which "This team" means. */
  teamKey: string;
  view?: SavedView;
  onSubmit: (draft: ViewDraft) => void;
  onClose: () => void;
}) {
  const formId = useId();
  const [name, setName] = useState(view?.name ?? "");
  const [icon, setIcon] = useState(view?.icon ?? "list");
  const [global, setGlobal] = useState(view?.teamKey === null);
  const ownTeam = view?.teamKey ?? teamKey;
  return (
    <Dialog
      title={title}
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      actions={
        <>
          <DialogClose render={<Button />}>Cancel</DialogClose>
          <Button type="submit" form={formId} variant="primary">
            {submitLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="detail-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() === "") {
            return;
          }
          onSubmit({
            name: name.trim(),
            icon,
            teamKey: global ? null : ownTeam,
          });
        }}
      >
        <Field label="Name">
          {(control) => (
            <input
              {...control}
              name="view-name"
              value={name}
              required
              maxLength={200}
              placeholder="e.g. My overdue bugs"
              autoComplete="off"
              onChange={(event) => {
                setName(event.target.value);
              }}
              onKeyDown={(event) => {
                // The Enter that confirms an IME conversion does not submit.
                if (event.key === "Enter" && isComposing(event.nativeEvent)) {
                  event.preventDefault();
                }
              }}
            />
          )}
        </Field>
        <Fieldset legend="Icon">
          <div className="icon-choices">
            {viewIcons.map((choice) => (
              <label
                key={choice.name}
                className="icon-choice"
                title={choice.label}
              >
                <input
                  type="radio"
                  name="view-icon"
                  value={choice.name}
                  checked={icon === choice.name}
                  aria-label={choice.label}
                  onChange={() => {
                    setIcon(choice.name);
                  }}
                />
                <choice.Icon aria-hidden="true" />
              </label>
            ))}
          </div>
        </Fieldset>
        <Fieldset legend="Show in">
          <RadioGroup
            label="Show in"
            value={global ? "all" : "team"}
            onValueChange={(value) => {
              setGlobal(value === "all");
            }}
            options={[
              { value: "team", label: `This team (${ownTeam})` },
              { value: "all", label: "All teams" },
            ]}
          />
        </Fieldset>
      </form>
    </Dialog>
  );
}
