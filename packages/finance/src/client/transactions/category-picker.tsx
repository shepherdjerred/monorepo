import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

/** Every category as a button, narrowed by typing part of a name. */
export function CategoryPicker({
  suggested,
  current,
  onPick,
}: {
  readonly suggested?: string | undefined;
  readonly current?: string | null;
  readonly onPick: (category: string) => void;
}) {
  const trpc = useTRPC();
  const [text, setText] = useState("");
  const categories = useQuery(trpc.categories.list.queryOptions());
  const wanted = text.trim().toLowerCase();
  return (
    <LoadingBlock values={{ all: Loaded.fromQuery(categories) }}>
      {({ all }) => {
        const shown = all.filter((name) => name.toLowerCase().includes(wanted));
        const ordered = [
          ...shown.filter((name) => name === suggested),
          ...shown.filter((name) => name !== suggested),
        ];
        return (
          <div className="picker">
            <label className="field">
              <span>Find a category</span>
              <input
                type="search"
                value={text}
                autoComplete="off"
                onChange={(event) => {
                  setText(event.target.value);
                }}
              />
            </label>
            {ordered.length === 0 ? (
              <p className="soft" role="status">
                No category has “{text.trim()}” in its name.
              </p>
            ) : (
              <ul className="picker-list">
                {ordered.map((name) => (
                  <li key={name}>
                    <button
                      type="button"
                      className={
                        name === suggested ? "button suggested" : "button"
                      }
                      disabled={name === current}
                      onClick={() => {
                        onPick(name);
                      }}
                    >
                      {name}
                      {name === suggested ? <small>Suggested</small> : null}
                      {name === current ? <small>Now</small> : null}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      }}
    </LoadingBlock>
  );
}
