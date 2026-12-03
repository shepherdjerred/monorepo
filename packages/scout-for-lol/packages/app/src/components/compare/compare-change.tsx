import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@scout-for-lol/design-system/components/overlays/dialog";
import { NameText } from "@scout-for-lol/design-system/domain/profile/name-text";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import type { CompareData } from "#src/lib/compare/compare.ts";
import {
  comparePath,
  type CompareSideName,
} from "#src/lib/compare/compare-paths.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/**
 * Swap one of the two people for someone else the viewer can see. The other
 * person is not offered, since two rows of one person are not a comparison.
 */
export function CompareChange(props: {
  data: CompareData;
  which: CompareSideName;
}) {
  const { data, which } = props;
  const trpc = useTRPC();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const roster = useQuery(
    trpc.consumerPlayer.roster.queryOptions(undefined, { enabled: open }),
  );
  const current = data[which];
  const other = data[which === "left" ? "right" : "left"];
  const choices = (roster.data?.players ?? []).filter(
    (person) =>
      !person.memberships.some(
        (membership) => membership.playerId === other.playerId,
      ),
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        className={chipVariants({ variant: "ghost" })}
        aria-label={`Change ${current.alias} for another player`}
      >
        <ArrowLeftRight aria-hidden="true" size={16} />
        Change
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{`Compare ${other.alias} with`}</DialogTitle>
        <DialogDescription className="scout-sr-only">
          Choose a player
        </DialogDescription>
        {roster.isError ? (
          <p className="m-0 mt-4 text-scout-subtle">
            Players could not be loaded.
          </p>
        ) : null}
        <ul className="m-0 mt-4 grid list-none gap-0.5 p-0">
          {choices.map((person) => (
            <li key={person.playerId}>
              <button
                type="button"
                aria-current={
                  person.memberships.some(
                    (membership) => membership.playerId === current.playerId,
                  )
                    ? "true"
                    : undefined
                }
                className="grid w-full grid-cols-[46px_minmax(0,1fr)] items-center gap-3.5 rounded-[var(--scout-radius-pill)] px-3 py-[7px] text-left hover:bg-[var(--scout-surface-inset)] aria-[current=true]:bg-[var(--scout-brand-soft)]"
                onClick={() => {
                  setOpen(false);
                  void navigate(
                    comparePath(
                      which === "left" ? person.playerId : other.playerId,
                      which === "left" ? other.playerId : person.playerId,
                    ),
                  );
                }}
              >
                <PersonInitial name={person.alias} you={person.isYou} />
                <b className="min-w-0 font-display text-xl">
                  <NameText>{person.alias}</NameText>
                </b>
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
