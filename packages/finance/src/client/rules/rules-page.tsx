import { Switch } from "@base-ui/react/switch";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { problemOf, useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { RuleItem } from "@shepherdjerred/finance/server/types.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type SyntheticEvent, useId, useState } from "react";

function RuleRow({ rule }: { readonly rule: RuleItem }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const nameId = useId();
  const toggle = useMutation(
    trpc.rules.toggle.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: trpc.rules.pathKey() }),
    }),
  );
  return (
    <li className="row">
      <span className="row-left">
        <span className="row-title" id={nameId}>
          {rule.name}
        </span>
        <span className="row-note">
          When {rule.match}: {rule.action}
        </span>
        {toggle.error === null ? null : (
          <span role="alert" className="bad">
            That did not work. {problemOf(toggle.error)}
          </span>
        )}
      </span>
      <Switch.Root
        className="switch"
        aria-labelledby={nameId}
        checked={rule.enabled}
        disabled={toggle.isPending}
        onCheckedChange={() => {
          toggle.mutate({ id: rule.id });
        }}
      >
        <Switch.Thumb className="switch-thumb" />
      </Switch.Root>
    </li>
  );
}

function Hints({ saved }: { readonly saved: string }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [text, setText] = useState(saved);
  const save = useMutation(
    trpc.rules.saveHints.mutationOptions({
      onSuccess: () =>
        queryClient.invalidateQueries({ queryKey: trpc.rules.pathKey() }),
    }),
  );
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    save.mutate({ hintsText: text });
  };
  return (
    <form className="hints" onSubmit={submit}>
      <label className="field">
        <span>Hints, one on each line</span>
        <textarea
          rows={10}
          spellCheck={false}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
      </label>
      <p className="soft">
        Write a plain sentence, or part of a shop&rsquo;s name, then =&gt;, then
        a category. For example: Example Cafe =&gt; Eating out
      </p>
      {save.error === null ? null : (
        <p role="alert" className="bad">
          That did not work. {problemOf(save.error)}
        </p>
      )}
      <button
        type="submit"
        className="button primary"
        disabled={text === saved || save.isPending}
      >
        {save.isPending ? "Saving…" : "Save hints"}
      </button>
      {text === saved && save.isSuccess ? (
        <p role="status" className="soft">
          Saved.
        </p>
      ) : null}
    </form>
  );
}

/** What Finance is told about sorting, beyond the choices made in Review. */
export function RulesPage() {
  const trpc = useTRPC();
  const query = useQuery(trpc.rules.list.queryOptions());
  return (
    <LoadingBlock values={{ list: Loaded.fromQuery(query) }}>
      {({ list }, meta) => (
        <div className="page">
          <StaleNotice errors={meta.errors} />
          <h1>Rules for sorting</h1>
          <p className="sub">
            Finance learns from what you choose in Review. Rules and hints are
            for telling it something it cannot learn that way.
          </p>
          <div className="two">
            <section>
              <h2 className="group-head">Rules</h2>
              {list.rules.length === 0 ? (
                <p className="soft">There are no rules.</p>
              ) : (
                <ul className="rows">
                  {list.rules.map((rule) => (
                    <RuleRow key={rule.id} rule={rule} />
                  ))}
                </ul>
              )}
            </section>
            <section>
              <h2 className="group-head">Hints</h2>
              <Hints saved={list.hintsText} />
            </section>
          </div>
        </div>
      )}
    </LoadingBlock>
  );
}
