/** One failed step of the pipeline, with its whole log. */
export type TrainFailedStep = {
  readonly name: string;
  readonly exitCode: number;
  readonly log: string;
};

/** Changed files of one PR; null when GitHub could not list them all. */
export type TrainFailureBatch = {
  readonly batchId: string;
  readonly members: readonly {
    readonly pr: number;
    readonly files: readonly string[] | null;
  }[];
};

export type TrainFailureVerdict =
  | { readonly kind: "retry" }
  | {
      readonly kind: "split";
      readonly batchId: string;
      readonly evidence: string;
    }
  | {
      readonly kind: "culprit";
      readonly batchId: string;
      readonly pr: number;
      readonly evidence: string;
    }
  | { readonly kind: "bisect"; readonly why: string };
