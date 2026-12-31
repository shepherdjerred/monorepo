import { z } from "zod";
import { prefersReducedMotion } from "#src/sync/view-transitions.ts";

type PushAction = "enablePush" | "disablePush" | "openSettings" | "testPush";
type HapticKind = "light" | "medium";
type Message =
  | { readonly type: "haptic"; readonly kind: HapticKind | "error" }
  | {
      readonly type:
        | "ready"
        | "pushStatus"
        | "canScanDocument"
        | "canFollowRun"
        | "stopFollowing"
        | PushAction;
    }
  | { readonly type: "scanDocument"; readonly sessionId: string }
  | {
      readonly type: "followRun";
      readonly sessionId: string;
      readonly messageId: string;
    };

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

const ScannedAttachment = z.object({
  blobRef: z.string().startsWith("attachments/"),
  name: z.string().min(1),
  mediaType: z.literal("application/pdf"),
  sizeBytes: z.number().int().positive(),
});

const ApprovalId = z.string().regex(/^[\w-]{1,128}$/u);
const NotificationTarget = z.object({
  sessionId: z.string().regex(/^(?:home|topic-[\w-]{1,128})$/u),
  kind: z.enum(["approval", "question", "plan", "heartbeat", "done", "test"]),
  approvalId: ApprovalId.nullish(),
  approvalResolved: z.boolean().optional(),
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

function appHaptic(kind: HapticKind | "error"): void {
  notify({ type: "haptic", kind });
}

export function triggerSendErrorHaptic(): void {
  if (isIrisApp() && !prefersReducedMotion()) appHaptic("error");
}

const MEDIUM_SECOND_TICK_MS = 35;
let cachedHapticLabel: HTMLLabelElement | null = null;

function supportsSwitchHaptics(): boolean {
  return (
    typeof document !== "undefined" &&
    typeof HTMLInputElement !== "undefined" &&
    "switch" in HTMLInputElement.prototype &&
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(pointer: coarse)").matches &&
    !prefersReducedMotion()
  );
}

function ensureHapticLabel(): HTMLLabelElement | null {
  if (cachedHapticLabel?.isConnected === true) return cachedHapticLabel;
  try {
    const label = document.createElement("label");
    label.setAttribute("aria-hidden", "true");
    label.style.position = "fixed";
    label.style.inlineSize = "1px";
    label.style.blockSize = "1px";
    label.style.opacity = "0";
    label.style.pointerEvents = "none";
    label.style.overflow = "hidden";

    const input = document.createElement("input");
    input.type = "checkbox";
    input.setAttribute("switch", "");
    input.tabIndex = -1;
    input.setAttribute("aria-hidden", "true");

    label.append(input);
    document.body.append(label);
    cachedHapticLabel = label;
    return label;
  } catch {
    return null;
  }
}

function clickHapticLabel(label: HTMLLabelElement): void {
  try {
    label.click();
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError") {
      return;
    }
    console.warn("Iris could not trigger browser haptic feedback.");
  }
}

export function triggerHaptic(kind: HapticKind = "light"): void {
  if (isIrisApp()) {
    if (!prefersReducedMotion()) appHaptic(kind);
    return;
  }
  if (!supportsSwitchHaptics()) return;
  const label = ensureHapticLabel();
  if (label === null) return;
  clickHapticLabel(label);
  if (kind === "medium") {
    globalThis.setTimeout(() => {
      if (label.isConnected) clickHapticLabel(label);
    }, MEDIUM_SECOND_TICK_MS);
  }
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

export async function supportsNativeAction(
  type: "canScanDocument" | "canFollowRun",
) {
  try {
    return isIrisApp() && (await send({ type })) === true;
  } catch (error) {
    // This is the response shipped in older native Iris builds.
    if (!(
      error instanceof Error &&
      error.message === "Invalid Iris message or untrusted origin."
    )) {
      console.warn("Iris could not check a native feature.", type);
    }
    return false;
  }
}

export async function scanDocument(sessionId: string) {
  return ScannedAttachment.nullable().parse(
    await send({ type: "scanDocument", sessionId }),
  );
}

export async function followRun(sessionId: string, messageId: string) {
  if ((await send({ type: "followRun", sessionId, messageId })) !== true) {
    throw new Error("Could not follow this run.");
  }
}

export async function stopFollowing() {
  if ((await send({ type: "stopFollowing" })) !== true) {
    throw new Error("Could not stop following this run.");
  }
}

type AppNavigate = (
  sessionId: string,
  approval: boolean,
  replace: boolean,
  target?: { readonly approvalId?: string; readonly resolved?: boolean },
) => void;

/** Opens the approval named in the address, which the navigation then clears. */
function followApprovalLink(navigate: AppNavigate, currentSession: string) {
  const query = new URLSearchParams(globalThis.location.search);
  const approval = query.get("irisApproval");
  if (approval === "1") {
    const id = ApprovalId.safeParse(query.get("irisApprovalId"));
    if (id.success)
      navigate(currentSession, true, true, { approvalId: id.data });
    else navigate(currentSession, true, true);
  } else if (approval === "resolved")
    navigate(currentSession, false, true, { resolved: true });
}

export function observeAppNavigation(
  navigate: AppNavigate,
  currentSession: string,
) {
  if (!isIrisApp()) {
    // Safari arrives here from "Approve in Safari" in the app.
    followApprovalLink(navigate, currentSession);
    return;
  }
  function receive(event: Event) {
    if (!(event instanceof CustomEvent)) return;
    const target = NotificationTarget.safeParse(event.detail);
    if (target.success) {
      const { sessionId, kind, approvalId, approvalResolved } = target.data;
      if (approvalResolved === true)
        navigate(sessionId, false, false, { resolved: true });
      else if (kind === "approval" && approvalId != null)
        navigate(sessionId, true, false, { approvalId });
      else navigate(sessionId, kind === "approval", false);
    }
  }
  globalThis.addEventListener("iris:navigate", receive);
  followApprovalLink(navigate, currentSession);
  notify({ type: "ready" });
  return () => {
    globalThis.removeEventListener("iris:navigate", receive);
  };
}
