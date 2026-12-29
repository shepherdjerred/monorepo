import { X } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { announceStatus } from "#src/sync/announcer.ts";
import {
  dismissToast,
  pauseToast,
  resumeToast,
  useToasts,
  type ToastItem,
} from "#src/sync/toast-store.ts";

function hasOpenModalDialog(): boolean {
  if (typeof document === "undefined") return false;
  try {
    return document.querySelector("dialog:modal") !== null;
  } catch {
    return document.querySelector("dialog[open]") !== null;
  }
}

function setPopoverVisible(el: HTMLDivElement, visible: boolean): void {
  const hasNativePopover =
    typeof el.showPopover === "function" &&
    typeof el.hidePopover === "function";
  if (!hasNativePopover) {
    el.hidden = !visible;
    return;
  }
  const isOpen = el.matches(":popover-open");
  if (visible && !isOpen) {
    try {
      el.showPopover();
    } catch {
      // Ignore if disconnected or transitioning.
    }
  } else if (!visible && isOpen) {
    try {
      el.hidePopover();
    } catch {
      // Ignore if already closed.
    }
  }
}

function mutationCouldAffectModal(mutation: MutationRecord): boolean {
  if (mutation.type === "attributes") {
    return mutation.target instanceof HTMLDialogElement;
  }
  return mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0;
}

function noopSubscribe(): () => void {
  return () => {
    // No active toasts; skip MutationObserver subscription.
  };
}

function subscribeModalDialog(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") {
    return () => {
      // Non-DOM environment.
    };
  }
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutationCouldAffectModal(mutation)) {
        onStoreChange();
        return;
      }
    }
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["open"],
  });
  return () => {
    observer.disconnect();
  };
}

function getServerModalSnapshot(): boolean {
  return false;
}

function formatToastAnnouncement(toast: ToastItem): string {
  return toast.actionLabel !== undefined && toast.actionLabel !== ""
    ? `${toast.message}. Actions available.`
    : toast.message;
}

export function ToastStack() {
  const toasts = useToasts();
  const hasToasts = toasts.length > 0;
  const popRef = useRef<HTMLDivElement>(null);
  const priorFocusRef = useRef<HTMLElement | null>(null);
  const announcedIdsRef = useRef<Set<string>>(new Set());
  const suppressedIdsRef = useRef<Set<string>>(new Set());
  const modalOpen = useSyncExternalStore(
    hasToasts ? subscribeModalDialog : noopSubscribe,
    hasToasts ? hasOpenModalDialog : getServerModalSnapshot,
    getServerModalSnapshot,
  );

  useEffect(() => {
    const el = popRef.current;
    if (el === null) return;
    setPopoverVisible(el, hasToasts && !modalOpen);
  }, [hasToasts, modalOpen]);

  useEffect(() => {
    const suppressed = suppressedIdsRef.current;
    if (modalOpen) {
      for (const toast of toasts) {
        if (!suppressed.has(toast.id)) {
          suppressed.add(toast.id);
          pauseToast(toast.id);
        }
      }
      return;
    }
    if (suppressed.size > 0) {
      for (const id of suppressed) {
        resumeToast(id);
      }
      suppressed.clear();
    }
  }, [toasts, modalOpen]);

  useEffect(() => {
    const activeIds = new Set(toasts.map((toast) => toast.id));
    for (const id of announcedIdsRef.current) {
      if (!activeIds.has(id)) announcedIdsRef.current.delete(id);
    }
    for (const id of suppressedIdsRef.current) {
      if (!activeIds.has(id)) suppressedIdsRef.current.delete(id);
    }
    if (modalOpen) return;
    for (const toast of toasts) {
      if (announcedIdsRef.current.has(toast.id)) continue;
      announcedIdsRef.current.add(toast.id);
      announceStatus(
        formatToastAnnouncement(toast),
        toast.tone === "danger" ? "assertive" : "polite",
      );
    }
  }, [toasts, modalOpen]);

  const restoreFocusAfterDismiss = (remainingCount: number) => {
    requestAnimationFrame(() => {
      const container = popRef.current;
      if (container !== null && remainingCount > 0) {
        const nextControl = container.querySelector<HTMLButtonElement>(
          ".iris-toast-undo, .iris-toast-close",
        );
        if (nextControl !== null) {
          nextControl.focus({ preventScroll: true });
          return;
        }
      }
      const prior = priorFocusRef.current;
      priorFocusRef.current = null;
      if (prior?.isConnected === true) {
        prior.focus({ preventScroll: true });
      }
    });
  };

  const handleDismiss = (toastId: string) => {
    const focusInside =
      popRef.current?.contains(document.activeElement) === true;
    const remainingCount = toasts.filter((t) => t.id !== toastId).length;
    dismissToast(toastId);
    if (focusInside) {
      restoreFocusAfterDismiss(remainingCount);
    }
  };

  const handleAction = (toast: ToastItem) => {
    const focusInside =
      popRef.current?.contains(document.activeElement) === true;
    const remainingCount = toasts.filter((t) => t.id !== toast.id).length;
    toast.onAction?.();
    dismissToast(toast.id);
    if (focusInside) {
      restoreFocusAfterDismiss(remainingCount);
    }
  };

  return (
    <div
      ref={popRef}
      popover="manual"
      className="iris-toast-stack"
      role="region"
      aria-label="Notifications"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="iris-toast-pill"
          data-tone={toast.tone ?? "default"}
          onMouseEnter={() => {
            pauseToast(toast.id);
          }}
          onMouseLeave={(event) => {
            if (!event.currentTarget.contains(document.activeElement)) {
              resumeToast(toast.id);
            }
          }}
          onFocusCapture={(event) => {
            if (
              event.relatedTarget instanceof HTMLElement &&
              popRef.current !== null &&
              !popRef.current.contains(event.relatedTarget)
            ) {
              priorFocusRef.current = event.relatedTarget;
            }
            pauseToast(toast.id);
          }}
          onBlurCapture={(event) => {
            const nextTarget = event.relatedTarget;
            const stayedInside =
              nextTarget instanceof Node &&
              event.currentTarget.contains(nextTarget);
            if (!stayedInside && !event.currentTarget.matches(":hover")) {
              resumeToast(toast.id);
            }
          }}
        >
          <span className="iris-toast-message">{toast.message}</span>
          {toast.actionLabel !== undefined && toast.actionLabel !== "" ? (
            <button
              type="button"
              className="iris-toast-undo"
              onClick={() => {
                handleAction(toast);
              }}
            >
              {toast.actionLabel}
            </button>
          ) : null}
          <button
            type="button"
            className="iris-toast-close"
            aria-label={`Dismiss notification: ${toast.message}`}
            onClick={() => {
              handleDismiss(toast.id);
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
