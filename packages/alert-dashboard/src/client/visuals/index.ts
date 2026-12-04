import * as stackTreeModule from "./stack-tree.tsx";
import "#styles/visuals.css";

export type StackCheckState = stackTreeModule.StackCheckState;
export type StackReviewDecision = stackTreeModule.StackReviewDecision;
export type StackMergeableState = stackTreeModule.StackMergeableState;
export type StackPullRequest = stackTreeModule.StackPullRequest;
export type StackTreeProps = stackTreeModule.StackTreeProps;

export function StackTree(props: StackTreeProps): React.JSX.Element {
  return stackTreeModule.StackTree(props);
}
