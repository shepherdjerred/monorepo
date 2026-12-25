import { z } from "zod/v4";

const ErrorBodySchema = z.object({
  code: z.string(),
  dispatched: z.boolean().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});
type ErrorBody = z.infer<typeof ErrorBodySchema>;

function parseErrorBody(body: string): ErrorBody | undefined {
  try {
    return ErrorBodySchema.safeParse(JSON.parse(body)).data;
  } catch {
    // Not every failure comes from the browser service itself.
    return undefined;
  }
}

/** A refusal from the browser service, with its machine-readable reason. */
export class PromotionBrowserHttpError extends Error {
  /** The start of the response body, for people. */
  readonly detail: string;
  readonly code: string | undefined;
  readonly details: Readonly<Record<string, unknown>>;
  private readonly dispatched: boolean | undefined;

  constructor(
    readonly suffix: string,
    readonly status: number,
    body: string,
  ) {
    const detail = body.slice(0, 1000);
    super(`Promotion browser ${suffix} HTTP ${String(status)}: ${detail}`);
    this.name = "PromotionBrowserHttpError";
    this.detail = detail;
    const parsed = parseErrorBody(body);
    this.code = parsed?.code;
    this.dispatched = parsed?.dispatched;
    this.details = parsed?.details ?? {};
  }

  /**
   * True only when the service states that the page saw no click, key or text.
   * Anything else, including a lost response, may have been sent.
   */
  get refusedBeforeInput(): boolean {
    return (
      /^\/v1\/tabs\/[^/]+\/action$/.test(this.suffix) &&
      this.dispatched === false
    );
  }
}

/** The page was replaced while the service ran a script in it. */
export function isPageReplaced(error: unknown): boolean {
  return (
    error instanceof PromotionBrowserHttpError &&
    error.status === 409 &&
    error.code === "page_replaced"
  );
}

/** The page has no element for the requested selector yet. */
export function isMissingElement(error: unknown): boolean {
  return (
    error instanceof PromotionBrowserHttpError &&
    error.status === 404 &&
    error.code === "element_not_found"
  );
}

/** A page still loading: reading it again later can succeed. */
export function isPageNotReady(error: unknown): boolean {
  return (
    isMissingElement(error) ||
    isPageReplaced(error) ||
    (error instanceof PromotionBrowserHttpError &&
      error.status === 409 &&
      error.code === "page_changed")
  );
}
