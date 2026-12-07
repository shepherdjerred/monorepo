import { z } from "zod";
import {
  Connection,
  isGrpcCancelledError,
  isGrpcServiceError,
  makeGrpcRetryInterceptor,
} from "@temporalio/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createShutdownSafeGrpcRetryInterceptor,
  type GrpcInterceptor,
} from "./grpc-retry-shutdown.ts";

type NextCall = Parameters<GrpcInterceptor>[1];
type InterceptingCallInterface = ReturnType<NextCall>;
type StartParams = Parameters<InterceptingCallInterface["start"]>;
type CallMetadata = StartParams[0];
type InterceptingListener = NonNullable<StartParams[1]>;
type StatusCode = Parameters<
  NonNullable<InterceptingListener["onReceiveStatus"]>
>[0]["code"];

function grpcStatusCode(code: 0 | 1 | 14): StatusCode {
  return z.custom<StatusCode>((value) => value === code).parse(code);
}

const GRPC_STATUS_OK = grpcStatusCode(0);
const GRPC_STATUS_CANCELLED = grpcStatusCode(1);
const GRPC_STATUS_UNAVAILABLE = grpcStatusCode(14);

const wrapCall = makeGrpcRetryInterceptor({
  retryableDecider: () => false,
  delayFunction: () => 0,
});

async function settleRpc(
  rpcPromise: Promise<unknown>,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly error: unknown }
> {
  try {
    await rpcPromise;
    return { ok: true };
  } catch (error: unknown) {
    return { ok: false, error };
  }
}

type AttemptAction =
  | {
      readonly kind: "respond";
      readonly code: StatusCode;
      readonly details?: string;
      readonly payload?: Uint8Array;
    }
  | {
      readonly kind: "manual";
      readonly onStart: (controls: {
        readonly deliverStatus: (code: StatusCode, details: string) => void;
      }) => void;
    }
  | {
      readonly kind: "passthrough";
    };

function createMockTransport(script: readonly AttemptAction[]): {
  readonly interceptor: GrpcInterceptor;
  readonly sentMessages: unknown[];
  getAttempts: () => number;
} {
  let attempts = 0;
  const sentMessages: unknown[] = [];

  const interceptor: GrpcInterceptor = (options, nextCall) => {
    attempts += 1;
    const action = script[attempts - 1] ?? {
      kind: "respond",
      code: GRPC_STATUS_OK,
      payload: new Uint8Array(),
    };
    if (action.kind === "passthrough") {
      return wrapCall(options, nextCall);
    }

    const fakeCall: InterceptingCallInterface = {
      start(
        metadata: CallMetadata,
        listener?: Partial<InterceptingListener>,
      ): void {
        if (action.kind === "manual") {
          action.onStart({
            deliverStatus(code: StatusCode, details: string) {
              listener?.onReceiveMessage?.(null);
              listener?.onReceiveStatus?.({
                code,
                details,
                metadata: metadata.clone(),
              });
            },
          });
          return;
        }
        queueMicrotask(() => {
          listener?.onReceiveMessage?.(action.payload ?? null);
          listener?.onReceiveStatus?.({
            code: action.code,
            details: action.details ?? "",
            metadata: metadata.clone(),
          });
        });
      },
      sendMessageWithContext(_context, message): void {
        sentMessages.push(message);
      },
      sendMessage(message): void {
        sentMessages.push(message);
      },
      halfClose(): void {
        // No-op in mock transport.
      },
      cancelWithStatus(): void {
        // No-op in mock transport.
      },
      getPeer(): string {
        return "mock://temporal";
      },
      startRead(): void {
        // No-op in mock transport.
      },
      getAuthContext() {
        return null;
      },
    };

    return wrapCall(options, () => fakeCall);
  };

  return {
    interceptor,
    sentMessages,
    getAttempts: () => attempts,
  };
}

describe("createShutdownSafeGrpcRetryInterceptor", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries normally on a retryable status when not closed", async () => {
    vi.useFakeTimers();
    const grpcRetry = createShutdownSafeGrpcRetryInterceptor({
      retryableDecider: (attempt, status) =>
        attempt < 3 && status.code === GRPC_STATUS_UNAVAILABLE,
      delayFunction: () => 150,
    });
    const transport = createMockTransport([
      {
        kind: "respond",
        code: GRPC_STATUS_UNAVAILABLE,
        details: "transient outage",
      },
      {
        kind: "respond",
        code: GRPC_STATUS_OK,
        payload: new Uint8Array(),
      },
    ]);
    const connection = Connection.lazy({
      address: "127.0.0.1:1",
      interceptors: [grpcRetry.interceptor, transport.interceptor],
    });

    try {
      const rpcPromise = connection.workflowService.getSystemInfo({});
      await vi.advanceTimersByTimeAsync(150);
      const response = await rpcPromise;
      expect(response).toBeDefined();
      expect(transport.getAttempts()).toBe(2);
      expect(transport.sentMessages).toHaveLength(2);
    } finally {
      grpcRetry.close();
      await connection.close();
    }
  });

  it("cancels pending retry timers on close and delivers CANCELLED without calling nextCall again", async () => {
    vi.useFakeTimers();
    const grpcRetry = createShutdownSafeGrpcRetryInterceptor({
      retryableDecider: (attempt, status) =>
        attempt < 5 && status.code === GRPC_STATUS_UNAVAILABLE,
      delayFunction: () => 500,
    });
    const transport = createMockTransport([
      {
        kind: "respond",
        code: GRPC_STATUS_UNAVAILABLE,
        details: "server restarting",
      },
      // If a retry were ever attempted after connection.close(), passthrough
      // would hit the closed channel and throw "Channel has been shut down".
      { kind: "passthrough" },
    ]);
    const connection = Connection.lazy({
      address: "127.0.0.1:1",
      interceptors: [grpcRetry.interceptor, transport.interceptor],
    });

    const rpcPromise = connection.workflowService.getSystemInfo({});
    // Catch early so vitest never flags an unhandled rejection during close().
    const settled = settleRpc(rpcPromise);

    // Let attempt 1 fail and schedule its 500ms retry timer.
    await vi.advanceTimersByTimeAsync(10);
    expect(transport.getAttempts()).toBe(1);

    grpcRetry.close();
    await connection.close();

    // Advance well past the scheduled retry delay to confirm the timer was cleared.
    await vi.advanceTimersByTimeAsync(5000);

    const outcome = await settled;
    expect(outcome.ok).toBe(false);
    if (outcome.ok) {
      throw new Error("expected RPC to reject with CANCELLED");
    }
    expect(isGrpcCancelledError(outcome.error)).toBe(true);
    expect(isGrpcServiceError(outcome.error)).toBe(true);
    if (isGrpcServiceError(outcome.error)) {
      expect(outcome.error.code).toBe(GRPC_STATUS_CANCELLED);
      expect(outcome.error.details).toBe("Client connection is shutting down");
    }
    expect(transport.getAttempts()).toBe(1);
  });

  it("does not retry a retryable status that arrives after close()", async () => {
    vi.useFakeTimers();
    let deliverAttempt1Status:
      | ((code: StatusCode, details: string) => void)
      | undefined;
    const grpcRetry = createShutdownSafeGrpcRetryInterceptor({
      retryableDecider: (attempt, status) =>
        attempt < 5 && status.code === GRPC_STATUS_UNAVAILABLE,
      delayFunction: () => 100,
    });
    const transport = createMockTransport([
      {
        kind: "manual",
        onStart: ({ deliverStatus }) => {
          deliverAttempt1Status = deliverStatus;
        },
      },
      { kind: "passthrough" },
    ]);
    const connection = Connection.lazy({
      address: "127.0.0.1:1",
      interceptors: [grpcRetry.interceptor, transport.interceptor],
    });

    const rpcPromise = connection.workflowService.getSystemInfo({});
    const settled = settleRpc(rpcPromise);

    expect(transport.getAttempts()).toBe(1);
    expect(deliverAttempt1Status).toBeDefined();

    // Close before attempt 1 reports UNAVAILABLE.
    grpcRetry.close();
    await connection.close();
    deliverAttempt1Status?.(GRPC_STATUS_UNAVAILABLE, "channel closed");

    await vi.advanceTimersByTimeAsync(5000);

    const outcome = await settled;
    expect(outcome.ok).toBe(false);
    if (outcome.ok) {
      throw new Error("expected RPC to reject");
    }
    expect(isGrpcServiceError(outcome.error)).toBe(true);
    if (isGrpcServiceError(outcome.error)) {
      expect(outcome.error.code).toBe(GRPC_STATUS_UNAVAILABLE);
    }
    expect(transport.getAttempts()).toBe(1);
  });

  it("rejects new RPCs started after close() with CANCELLED without calling nextCall", async () => {
    const grpcRetry = createShutdownSafeGrpcRetryInterceptor();
    const transport = createMockTransport([{ kind: "passthrough" }]);
    const connection = Connection.lazy({
      address: "127.0.0.1:1",
      interceptors: [grpcRetry.interceptor, transport.interceptor],
    });

    grpcRetry.close();
    await connection.close();

    let caught: unknown;
    try {
      await connection.workflowService.getSystemInfo({});
    } catch (error: unknown) {
      caught = error;
    }

    expect(isGrpcCancelledError(caught)).toBe(true);
    expect(transport.getAttempts()).toBe(0);
  });
});
