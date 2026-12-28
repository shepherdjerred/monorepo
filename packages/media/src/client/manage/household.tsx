import { useMutation, useQuery } from "@tanstack/react-query";
import { CommandResultSchema, UserListSchema } from "#shared/api.ts";
import { queryClient, readApi, writeApi } from "#client/api.ts";
import { PageTitle } from "#client/components.tsx";
import { useUser } from "#client/shell/user.ts";
import { Button } from "#client/ui/button.tsx";
import { DataList, DataRow } from "#client/ui/data-list.tsx";
import { Badge, Callout, LoadError } from "#client/ui/feedback.tsx";
import { useSavedNotes } from "#client/ui/forms/form.tsx";
import { EmptyNote, Panel, SkeletonRows } from "#client/ui/panel.tsx";

type MemberUpdate = {
  id: string;
  name: string;
  version: number;
  restricted?: boolean;
  canKeepPermanent?: boolean;
};

export function HouseholdPage() {
  const user = useUser();
  const users = useQuery({
    queryKey: ["users"],
    queryFn: async () => readApi("/admin/users", UserListSchema),
  });
  const notes = useSavedNotes();
  const updateMember = useMutation({
    mutationFn: async (input: MemberUpdate) =>
      writeApi({
        actorId: user.id,
        path: `/admin/users/${encodeURIComponent(input.id)}`,
        body: {
          expectedVersion: input.version,
          ...(input.restricted === undefined
            ? {}
            : { restricted: input.restricted }),
          ...(input.canKeepPermanent === undefined
            ? {}
            : { canKeepPermanent: input.canKeepPermanent }),
        },
        schema: CommandResultSchema,
        method: "PATCH",
      }),
    onSuccess: async (_result, input) => {
      if (input.restricted !== undefined) {
        notes.saved(
          input.id,
          input.restricted
            ? `Requests paused for ${input.name}.`
            : `Requests resumed for ${input.name}.`,
        );
      } else if (input.canKeepPermanent !== undefined) {
        notes.saved(
          input.id,
          input.canKeepPermanent
            ? `${input.name} can now keep titles permanently.`
            : `${input.name} is now limited to temporary requests.`,
        );
      }
      return queryClient.invalidateQueries({ queryKey: ["users"] });
    },
  });
  return (
    <>
      <PageTitle title="Members">
        <p>
          Choose who in the shared library can make new requests or mark titles
          Permanent.
        </p>
      </PageTitle>
      <Panel
        title="Members"
        description="By default, members use temporary requests so Media can clean up watched titles. Grant Permanent access only to people you want to bypass cleanup."
      >
        {users.isPending && <SkeletonRows label="Loading members" rows={4} />}
        {users.error !== null && (
          <LoadError
            what="Members"
            error={users.error}
            retry={() => {
              void users.refetch();
            }}
          />
        )}
        {users.data?.length === 0 && (
          <EmptyNote>
            No one has signed in yet. People appear here the first time they
            sign in with Plex.
          </EmptyNote>
        )}
        {users.data !== undefined && users.data.length > 0 && (
          <DataList label="Members">
            {users.data.map((person) => {
              const changing =
                updateMember.isPending &&
                updateMember.variables.id === person.id;
              const permAllowed =
                person.role === "owner" || person.canKeepPermanent === true;
              return (
                <DataRow
                  key={person.id}
                  title={person.displayName}
                  detail={
                    person.role === "owner"
                      ? "Owner · Permanent allowed"
                      : permAllowed
                        ? "Member · Permanent allowed"
                        : "Member · Temporary only"
                  }
                  note={notes.note(person.id)}
                  status={
                    person.restricted ? (
                      <Badge tone="warn">Requests paused</Badge>
                    ) : (
                      <Badge tone="ok">Requests on</Badge>
                    )
                  }
                  actions={
                    person.role !== "owner" && (
                      <>
                        <Button
                          busy={changing}
                          disabled={updateMember.isPending}
                          onClick={() => {
                            notes.edited(person.id);
                            updateMember.mutate({
                              id: person.id,
                              name: person.displayName,
                              version: person.version,
                              canKeepPermanent: !permAllowed,
                            });
                          }}
                        >
                          {permAllowed ? "Revoke permanent" : "Allow permanent"}
                        </Button>
                        <Button
                          busy={changing}
                          disabled={updateMember.isPending}
                          onClick={() => {
                            notes.edited(person.id);
                            updateMember.mutate({
                              id: person.id,
                              name: person.displayName,
                              version: person.version,
                              restricted: !person.restricted,
                            });
                          }}
                        >
                          {person.restricted
                            ? "Resume requests"
                            : "Pause requests"}
                        </Button>
                      </>
                    )
                  }
                >
                  {updateMember.error !== null &&
                    updateMember.variables.id === person.id && (
                      <Callout tone="danger">
                        {person.displayName} was not changed.{" "}
                        {updateMember.error.message}
                      </Callout>
                    )}
                </DataRow>
              );
            })}
          </DataList>
        )}
      </Panel>
    </>
  );
}
