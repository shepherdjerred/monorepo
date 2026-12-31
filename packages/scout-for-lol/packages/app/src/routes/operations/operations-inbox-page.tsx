import { useQuery } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { Button } from "@scout-for-lol/design-system/components/button";
import { EmptyState } from "@scout-for-lol/design-system/layout";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { OperationsInbox } from "./operations-inbox.tsx";

export function OperationsInboxPage() {
  const trpc = useTRPC();
  const inboxValue = Loaded.strict(
    Loaded.fromQuery(
      useQuery(
        trpc.operations.inbox.availability.queryOptions(undefined, {
          retry: false,
        }),
      ),
      ["Scout support inbox"],
    ),
  );

  return (
    <LoadingBlock values={{ inbox: inboxValue }}>
      {({ inbox }) =>
        inbox.available ? (
          <OperationsInbox />
        ) : (
          <section className="mx-auto max-w-3xl px-6 py-12">
            <EmptyState>
              <h1 className="text-xl font-semibold">
                Scout cases are in Support
              </h1>
              <Button asChild>
                <a href={inbox.supportUrl}>Open Support</a>
              </Button>
            </EmptyState>
          </section>
        )
      }
    </LoadingBlock>
  );
}
