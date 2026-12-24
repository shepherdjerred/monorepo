export class DeliveryError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND"
      | "CONFLICT"
      | "BUSY"
      | "FORBIDDEN"
      | "UNAUTHORIZED"
      | "INVALID"
      | "SOURCE_SUPERSEDED"
      /**
       * The running image policy differs from the reviewed source. Delivery's
       * own rollout to that source resolves it, so the caller may wait for it.
       */
      | "POLICY_MISMATCH"
      | "PAUSED"
      /**
       * A dependency Delivery reads through is briefly unreachable, such as
       * the Kubernetes API during a control-plane restart. Unlike PAUSED,
       * which is a refusal, the caller may retry the same request.
       */
      | "UNAVAILABLE",
    message: string,
  ) {
    super(message);
    this.name = "DeliveryError";
  }
}
