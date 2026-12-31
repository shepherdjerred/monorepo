export type TailscaleIngressFailureReason =
  | "verification_failed"
  | "verification_unavailable";

export class TailscaleIngressIdentityError extends Error {
  override readonly name = "TailscaleIngressIdentityError";
  readonly reason: TailscaleIngressFailureReason;

  constructor(
    message: string,
    reason: TailscaleIngressFailureReason = "verification_failed",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.reason = reason;
  }
}
