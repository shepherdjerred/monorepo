import { z } from "zod";

type PushAction = "enablePush" | "disablePush" | "openSettings" | "testPush";
type Message =
  | { readonly type: "haptic"; readonly kind: "light" | "medium" }
  | { readonly type: "ready" | "pushStatus" | PushAction };

type IrisHandler = {
  readonly postMessage: (
    message: Message & { readonly version: 1 },
  ) => Promise<unknown>;
};

type AppHost = typeof globalThis & {
  readonly webkit?: {
    readonly messageHandlers?: { readonly iris?: IrisHandler };
  };
};

const PushStatus = z.object({
  permission: z.enum(["notDetermined", "denied", "authorized"]),
  enabled: z.boolean(),
});

const NotificationTarget = z.object({
  sessionId: z.string().regex(/^(?:home|topic-[\w-]{1,128})$/u),
  kind: z.enum(["approval", "question", "plan", "heartbeat", "done", "test"]),
});

function handler(): IrisHandler | undefined {
  const host: AppHost = globalThis;
  if (typeof window === "undefined" || host.top !== host.self) return;
  return host.webkit?.messageHandlers?.iris;
}

export function isIrisApp(): boolean {
  return typeof handler()?.postMessage === "function";
}

async function send(message: Message): Promise<unknown> {
  const bridge = handler();
  if (!bridge) throw new Error("Iris for iPhone is unavailable.");
  return bridge.postMessage({ version: 1, ...message });
}

function notify(message: Message): void {
  Promise.resolve(send(message)).catch((error: unknown) => {
    if (error instanceof DOMException && error.name === "AbortError") return;
    // A closing web view can drop one-way events. Never retry a haptic.
    console.warn("Iris could not deliver a native event.", message.type);
  });
}

export function appHaptic(kind: "light" | "medium"): void {
  notify({ type: "haptic", kind });
}

export async function pushStatus() {
  return PushStatus.parse(await send({ type: "pushStatus" }));
}

export async function changePush(action: PushAction) {
  const reply = await send({ type: action });
  if (action === "enablePush" || action === "disablePush")
    return PushStatus.parse(reply);
  if (reply !== true) throw new Error("iPhone could not complete the request.");
  return null;
}

export function observeAppNavigation(
  navigate: (sessionId: string, approval: boolean, replace: boolean) => void,
  currentSession: string,
) {
  if (!isIrisApp()) return;
  function receive(event: Event) {
    if (!(event instanceof CustomEvent)) return;
    const target = NotificationTarget.safeParse(event.detail);
    if (target.success) {
      navigate(target.data.sessionId, target.data.kind === "approval", false);
    }
  }
  globalThis.addEventListener("iris:navigate", receive);
  if (
    new URLSearchParams(globalThis.location.search).get("irisApproval") === "1"
  ) {
    navigate(currentSession, true, true);
  }
  notify({ type: "ready" });
  return () => {
    globalThis.removeEventListener("iris:navigate", receive);
  };
}
