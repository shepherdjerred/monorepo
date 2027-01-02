import type { ReactNode } from "react";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { cn } from "#src/lib/cn.ts";

/** The server being set up, named above the title. Choosing it goes back. */
export type OnboardingServer = { name: string; onChange: () => void };

/**
 * The column every setup step sits in: a title, the step, and the way out.
 * `wide` is for the moments that lead with art.
 */
export function OnboardingShell(props: {
  title?: string;
  lead?: string;
  server?: OnboardingServer | undefined;
  onSkip?: () => void;
  wide?: boolean;
  children: ReactNode;
}) {
  const { server } = props;
  return (
    <div
      className={cn(
        "scout-friendly mx-auto grid w-full content-start gap-6 px-4 py-6 sm:py-12",
        props.wide === true ? "max-w-[68rem]" : "max-w-[47rem]",
      )}
    >
      {props.title === undefined ? null : (
        <PageTitle
          title={props.title}
          {...(props.lead === undefined ? {} : { facts: props.lead })}
          {...(server === undefined
            ? {}
            : {
                back: {
                  label: server.name,
                  href: "/app/welcome",
                  onClick: (event) => {
                    event.preventDefault();
                    server.onChange();
                  },
                },
              })}
        />
      )}
      {props.children}
      {props.onSkip === undefined ? null : (
        <div className="flex justify-end">
          <button
            type="button"
            className={chipVariants({ variant: "ghost" })}
            onClick={props.onSkip}
          >
            Skip setup
          </button>
        </div>
      )}
    </div>
  );
}
