import type {
  DecisionConversationItem,
  PredicateQuestion,
} from "@shepherdjerred/llm-runtime";

export type VariantCandidateInput = {
  candidateKey: string;
  title: string;
  providerId?: string | undefined;
  sizeBytes?: number | undefined;
};

export type VariantDecisionCacheStore = {
  variantDecisionCache: {
    findMany: (args: {
      where: {
        kind: string;
        tmdbId: number;
        normalizedVariant: string;
        candidateKey: { in: string[] };
      };
    }) => PromiseLike<
      {
        candidateKey: string;
        matched: boolean;
        confidence: number;
        model: string;
      }[]
    >;
    upsert: (args: {
      where: {
        kind_tmdbId_normalizedVariant_candidateKey: {
          kind: string;
          tmdbId: number;
          normalizedVariant: string;
          candidateKey: string;
        };
      };
      create: {
        kind: string;
        tmdbId: number;
        normalizedVariant: string;
        candidateKey: string;
        matched: boolean;
        confidence: number;
        model: string;
        decidedAt: Date;
      };
      update: {
        matched: boolean;
        confidence: number;
        model: string;
        decidedAt: Date;
      };
    }) => PromiseLike<unknown>;
  };
};

export function buildVariantDecisionInput(input: {
  kind: "movie" | "series";
  title: string;
  year: number | null;
  variant: string;
  candidates: readonly VariantCandidateInput[];
}): readonly DecisionConversationItem[] {
  const yearSuffix = input.year === null ? "" : ` (${String(input.year)})`;
  return [
    {
      role: "developer",
      content:
        "You evaluate whether torrent/release titles match a user's requested media variant or edition. " +
        "Answer each predicate strictly based on release naming cues (e.g., Extended, Director's Cut, IMAX, Superfan, Peacock, Criterion, Open Matte, Final Cut, Unrated). " +
        "If the release title clearly represents a different cut or lacks any indication of a special requested variant, answer false.",
    },
    {
      role: "user",
      content: [
        {
          type: "input_text",
          text: `Target ${input.kind}: ${input.title}${yearSuffix}. Requested variant: "${input.variant}".`,
        },
        {
          type: "input_json",
          data: input.candidates.map((candidate, index) => ({
            index,
            title: candidate.title,
            ...(candidate.providerId === undefined
              ? {}
              : { tracker: candidate.providerId }),
          })),
        },
      ],
    },
  ];
}

export function buildVariantPredicateQuestions(
  variant: string,
  candidates: readonly VariantCandidateInput[],
): {
  questions: PredicateQuestion[];
  questionToKey: Map<string, string>;
} {
  const questions: PredicateQuestion[] = [];
  const questionToKey = new Map<string, string>();
  for (const [index, candidate] of candidates.entries()) {
    const name = `candidate_${String(index)}`;
    questionToKey.set(name, candidate.candidateKey);
    questions.push({
      type: "predicate",
      name,
      instructions: `Does release #${String(index)} ("${candidate.title}") match the requested variant "${variant}"?`,
    });
  }
  return { questions, questionToKey };
}
