import { z } from "zod";
import {
  defaultGrpcRetryOptions,
  makeGrpcRetryInterceptor,
  type ConnectionOptions,
  type GrpcRetryOptions,
} from "@temporalio/client";

export type GrpcInterceptor = NonNullable<
  ConnectionOptions["interceptors"]
>[number];

type InterceptorOptions = Parameters<GrpcInterceptor>[0];
type NextCall = Parameters<GrpcInterceptor>[1];
type InterceptingCallInterface = ReturnType<NextCall>;
type StartParams = Parameters<InterceptingCallInterface["start"]>;
type CallMetadata = StartParams[0];
type InterceptingListener = NonNullable<StartParams[1]>;
type StatusObject = Parameters<
  NonNullable<InterceptingListener["onReceiveStatus"]>
>[0];
type MessageContext = Parameters<
  InterceptingCallInterface["sendMessageWithContext"]
>[0];

// Standard gRPC status code `CANCELLED` (avoids adding a direct dependency on
// transitive `@grpc/grpc-js` under Bun's isolated linker).
const GRPC_STATUS_CANCELLED = z
  .custom<StatusObject["code"]>((value) => value === 1)
  .parse(1);
const SHUTDOWN_CANCELLED_DETAILS = "Client connection is shutting down";

type PendingRetry = {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly cancel: () => void;
};

// `@temporalio/client` exposes `makeGrpcRetryInterceptor`, which returns a real
// `@grpc/grpc-js` `InterceptingCall` instance wrapping the call returned by its
// `nextCall` argument. Using a never-retrying wrapper lets us return a genuine
// `InterceptingCall` with zero type assertions and without adding a direct
// dependency on `@grpc/grpc-js`.
const wrapInInterceptingCall = makeGrpcRetryInterceptor({
  retryableDecider: () => false,
  delayFunction: () => 0,
});

function emptyMetadataFrom(source: CallMetadata): CallMetadata {
  const cloned = source.clone();
  for (const key of Object.keys(cloned.getMap())) {
    cloned.remove(key);
  }
  return cloned;
}

function cancelledStatus(metadataSource: CallMetadata): StatusObject {
  return {
    code: GRPC_STATUS_CANCELLED,
    details: SHUTDOWN_CANCELLED_DETAILS,
    metadata: emptyMetadataFrom(metadataSource),
  };
}

export type ShutdownSafeGrpcRetry = {
  readonly interceptor: GrpcInterceptor;
  readonly close: () => void;
};

/**
 * Shutdown-safe replacement for `@temporalio/client`'s default
 * `makeGrpcRetryInterceptor`.
 *
 * Temporal's default retry interceptor schedules retries with an untracked
 * `setTimeout(retry, delay)`. When `Connection.close()` runs while a retry
 * timer is pending, the timer still fires later and calls `nextCall(options)`
 * against the closed channel, synchronously throwing
 * `Error: Channel has been shut down` as an uncaught exception from the timer
 * callback.
 *
 * Call `close()` right before `clientConnection.close()` to cancel every
 * pending retry timer, deliver a clean `CANCELLED` status to awaiting callers,
 * and prevent any further retries from being scheduled.
 */
export function createShutdownSafeGrpcRetryInterceptor(
  options?: GrpcRetryOptions,
): ShutdownSafeGrpcRetry {
  const retryOptions = options ?? defaultGrpcRetryOptions();
  const pendingRetries = new Set<PendingRetry>();
  let closing = false;

  const interceptor: GrpcInterceptor = (
    callOptions: InterceptorOptions,
    nextCall: NextCall,
  ) => {
    let currentCall: InterceptingCallInterface | undefined = closing
      ? undefined
      : nextCall(callOptions);
    let savedMetadata: CallMetadata | undefined;
    let savedSendMessage: unknown;
    let savedMessageContext: MessageContext | undefined;
    let hasSendMessage = false;
    let halfClosed = false;
    let savedReceiveMessage: unknown = null;
    let settled = false;
    let activePendingRetry: PendingRetry | undefined;
    let lastStatusMetadata: CallMetadata | undefined;
    let activeListener: Partial<InterceptingListener> | undefined;

    const clearPendingRetry = (): void => {
      if (activePendingRetry === undefined) return;
      clearTimeout(activePendingRetry.timer);
      pendingRetries.delete(activePendingRetry);
      activePendingRetry = undefined;
    };

    const deliverFinal = (status: StatusObject): void => {
      if (settled) return;
      settled = true;
      clearPendingRetry();
      activeListener?.onReceiveMessage?.(savedReceiveMessage);
      activeListener?.onReceiveStatus?.(status);
    };

    const customCall: InterceptingCallInterface = {
      start(
        metadata: CallMetadata,
        listener?: Partial<InterceptingListener>,
      ): void {
        savedMetadata = metadata;
        activeListener = listener;
        if (closing || currentCall === undefined) {
          deliverFinal(cancelledStatus(metadata));
          return;
        }

        let attempt = 1;

        const retry = (): void => {
          if (closing || settled) {
            deliverFinal(cancelledStatus(lastStatusMetadata ?? metadata));
            return;
          }
          attempt += 1;
          const retryCall = nextCall(callOptions);
          currentCall = retryCall;
          retryCall.start(metadata, attemptListener);
          if (hasSendMessage) {
            retryCall.sendMessageWithContext(
              savedMessageContext ?? {},
              savedSendMessage,
            );
          }
          if (halfClosed) {
            retryCall.halfClose();
          }
        };

        const onReceiveStatus = (status: StatusObject): void => {
          if (settled) return;
          lastStatusMetadata = status.metadata;
          if (!closing && retryOptions.retryableDecider(attempt, status)) {
            const delayMs = retryOptions.delayFunction(attempt, status);
            const entry: PendingRetry = {
              timer: setTimeout(() => {
                pendingRetries.delete(entry);
                if (activePendingRetry === entry) {
                  activePendingRetry = undefined;
                }
                retry();
              }, delayMs),
              cancel: () => {
                deliverFinal(cancelledStatus(status.metadata));
              },
            };
            activePendingRetry = entry;
            pendingRetries.add(entry);
            return;
          }
          deliverFinal(status);
        };

        const attemptListener: Partial<InterceptingListener> = {
          onReceiveMetadata(receivedMetadata) {
            listener?.onReceiveMetadata?.(receivedMetadata);
          },
          onReceiveMessage(message) {
            savedReceiveMessage = message;
          },
          onReceiveStatus,
        };

        currentCall.start(metadata, attemptListener);
      },
      sendMessageWithContext(context: MessageContext, message: unknown): void {
        savedMessageContext = context;
        savedSendMessage = message;
        hasSendMessage = true;
        if (!settled && currentCall !== undefined) {
          currentCall.sendMessageWithContext(context, message);
        }
      },
      sendMessage(message: unknown): void {
        customCall.sendMessageWithContext({}, message);
      },
      halfClose(): void {
        halfClosed = true;
        if (!settled && currentCall !== undefined) {
          currentCall.halfClose();
        }
      },
      cancelWithStatus(code, details): void {
        if (settled) return;
        if (activePendingRetry !== undefined) {
          const metadataSource = lastStatusMetadata ?? savedMetadata;
          if (metadataSource !== undefined) {
            deliverFinal({
              code,
              details,
              metadata: emptyMetadataFrom(metadataSource),
            });
            return;
          }
        }
        currentCall?.cancelWithStatus(code, details);
      },
      getPeer(): string {
        return currentCall?.getPeer() ?? "";
      },
      startRead(): void {
        currentCall?.startRead();
      },
      getAuthContext() {
        return currentCall?.getAuthContext() ?? null;
      },
    };

    return wrapInInterceptingCall(callOptions, () => customCall);
  };

  const close = (): void => {
    if (closing) return;
    closing = true;
    for (const pending of pendingRetries) {
      clearTimeout(pending.timer);
      pendingRetries.delete(pending);
      pending.cancel();
    }
  };

  return { interceptor, close };
}
