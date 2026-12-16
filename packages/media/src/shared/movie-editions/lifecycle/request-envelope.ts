import type { MovieEditionContextV4 } from "#shared/movie-editions/lifecycle/public-v4.ts";
import type { MovieEditionKey } from "#shared/movie-editions/registry.ts";

export type MovieRequestContextLike = {
  mediaId: string;
  subjectUserId: string;
  mediaVersion: number;
  registryVersion: MovieEditionContextV4["registryVersion"];
  options: readonly {
    edition: MovieEditionKey;
    targetVersion: number | null;
    storedDefinition: MovieEditionContextV4["options"][number]["storedDefinition"];
    definitionVersion: MovieEditionContextV4["options"][number]["definitionVersion"];
    definitionDigest: string;
    request: {
      id: string;
      version: number;
      choiceRevision: number;
    } | null;
  }[];
};

export function movieRequestEnvelope(
  context: MovieRequestContextLike,
  edition: MovieEditionKey,
) {
  const selected = context.options.find((option) => option.edition === edition);
  if (selected === undefined)
    throw new Error("Choose an edition from the current options.");
  return {
    mediaId: context.mediaId,
    subjectUserId: context.subjectUserId,
    expected: {
      mediaVersion: context.mediaVersion,
      targetVersion: selected.targetVersion,
      definition: selected.storedDefinition,
      request:
        selected.request === null
          ? null
          : {
              id: selected.request.id,
              version: selected.request.version,
              choiceRevision: selected.request.choiceRevision,
            },
    },
    selection: {
      edition,
      definitionVersion: selected.definitionVersion,
      definitionDigest: selected.definitionDigest,
      registryVersion: context.registryVersion,
    },
  };
}
