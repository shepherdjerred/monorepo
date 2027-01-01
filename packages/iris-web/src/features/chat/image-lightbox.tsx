import { Download, ExternalLink, X, ZoomIn, ZoomOut } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useLightboxGestures } from "#src/features/mobile/use-lightbox-gestures.ts";
import {
  closeAnimatedDialog,
  DIALOG_LIGHT_DISMISS_ATTRS,
  focusDialogContainer,
  useDialogLightDismiss,
} from "#src/features/shell/menu-hooks.tsx";
import {
  prefersReducedMotion,
  runDocumentViewTransition,
  supportsDocumentViewTransition,
} from "#src/sync/view-transitions.ts";

const ZOOMED_THRESHOLD = 1.05;
const LIGHTBOX_HERO_VT = "iris-lightbox-hero";

function setHeroName(el: HTMLElement | null, active: boolean): void {
  if (el === null) return;
  if (active) el.style.setProperty("view-transition-name", LIGHTBOX_HERO_VT);
  else el.style.removeProperty("view-transition-name");
}

function swapHeroName(from: HTMLElement | null, to: HTMLElement | null): void {
  setHeroName(from, false);
  setHeroName(to, true);
}

function clearHeroState(
  sourceEl: HTMLElement | null,
  heroImg: HTMLImageElement | null,
  dialog: HTMLDialogElement | null,
): void {
  setHeroName(heroImg, false);
  setHeroName(sourceEl, false);
  if (dialog !== null) delete dialog.dataset["vtHero"];
}

function isElementVisibleInViewport(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const r = el.getBoundingClientRect();
  return (
    r.width > 0 &&
    r.height > 0 &&
    r.bottom > 0 &&
    r.top < globalThis.innerHeight &&
    r.right > 0 &&
    r.left < globalThis.innerWidth
  );
}

const isHeroImageReady = (img: HTMLImageElement): boolean =>
  img.isConnected && img.complete && img.naturalWidth > 0;

const canUseHeroVt = (): boolean =>
  supportsDocumentViewTransition() && !prefersReducedMotion();

async function decodeHeroImage(img: HTMLImageElement): Promise<void> {
  if (img.complete) return;
  try {
    await img.decode();
  } catch {
    /* Proceed cleanly if image decode fails or is aborted. */
  }
}

function prepareHeroTransition(
  dialog: HTMLDialogElement,
  activeEl: HTMLElement,
  inactiveEl: HTMLElement,
): void {
  delete dialog.dataset["closing"];
  dialog.dataset["vtHero"] = "true";
  swapHeroName(inactiveEl, activeEl);
}

function resolveTriggerFocusTarget(img: HTMLImageElement): HTMLElement | null {
  const btn = img.closest("button");
  if (btn instanceof HTMLElement && btn.isConnected) return btn;
  return img.isConnected ? img : null;
}

export function resolveHeroSource(
  triggerEl: HTMLElement | null | undefined,
  dialog: Pick<HTMLDialogElement, "contains">,
): HTMLImageElement | null {
  if (
    triggerEl === null ||
    triggerEl === undefined ||
    !triggerEl.isConnected ||
    dialog.contains(triggerEl)
  ) {
    return null;
  }
  const img =
    triggerEl instanceof HTMLImageElement
      ? triggerEl
      : triggerEl.querySelector("img");
  return img !== null &&
    !dialog.contains(img) &&
    isElementVisibleInViewport(img)
    ? img
    : null;
}

type HeroDialogParams = {
  readonly open: boolean;
  readonly triggerEl?: HTMLElement | null | undefined;
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly imgRef: RefObject<HTMLImageElement | null>;
  readonly onClose: () => void;
};

function useLightboxHeroDialog(params: HeroDialogParams) {
  const { open, triggerEl, dialogRef, imgRef, onClose } = params;
  const sourceRef = useRef<HTMLImageElement | null>(null);
  const closingWithVtRef = useRef(false);
  const vtTokenRef = useRef(0);
  const [closingWithVt, setClosingWithVt] = useState(false);

  const runCloseWithHero = useCallback(
    (dialog: HTMLDialogElement) => {
      if (closingWithVtRef.current) return;
      const heroImg = imgRef.current;
      const sourceEl = sourceRef.current;
      const liveSource =
        sourceEl !== null && isElementVisibleInViewport(sourceEl)
          ? sourceEl
          : null;
      if (
        liveSource === null ||
        heroImg === null ||
        !isHeroImageReady(heroImg) ||
        !canUseHeroVt()
      ) {
        vtTokenRef.current += 1;
        setClosingWithVt(false);
        clearHeroState(sourceEl, heroImg, dialog);
        sourceRef.current = null;
        closeAnimatedDialog(dialog);
        return;
      }
      const token = vtTokenRef.current + 1;
      vtTokenRef.current = token;
      closingWithVtRef.current = true;
      setClosingWithVt(true);
      prepareHeroTransition(dialog, heroImg, liveSource);
      runDocumentViewTransition(
        () => {
          swapHeroName(heroImg, liveSource);
          if (dialog.open) dialog.close();
        },
        {
          types: ["lightbox-close"],
          focusTarget: () =>
            vtTokenRef.current === token
              ? resolveTriggerFocusTarget(liveSource)
              : null,
          onFinished: () => {
            if (vtTokenRef.current !== token) return;
            closingWithVtRef.current = false;
            setClosingWithVt(false);
            clearHeroState(liveSource, heroImg, dialog);
            sourceRef.current = null;
          },
        },
      );
    },
    [imgRef],
  );

  const runOpenWithHero = useCallback(
    (dialog: HTMLDialogElement) => {
      const prevSource = sourceRef.current;
      const resolved = resolveHeroSource(triggerEl, dialog);
      if (prevSource !== null && prevSource !== resolved) {
        setHeroName(prevSource, false);
      }
      sourceRef.current = resolved;
      closingWithVtRef.current = false;
      const heroImg = imgRef.current;
      if (
        resolved === null ||
        heroImg === null ||
        !isHeroImageReady(resolved) ||
        !canUseHeroVt()
      ) {
        vtTokenRef.current += 1;
        clearHeroState(resolved, heroImg, dialog);
        delete dialog.dataset["closing"];
        dialog.showModal();
        focusDialogContainer(dialog);
        return;
      }
      const token = vtTokenRef.current + 1;
      vtTokenRef.current = token;
      prepareHeroTransition(dialog, resolved, heroImg);
      runDocumentViewTransition(
        async () => {
          swapHeroName(resolved, heroImg);
          if (!dialog.open) dialog.showModal();
          await decodeHeroImage(heroImg);
          if (vtTokenRef.current === token && dialog.open) {
            focusDialogContainer(dialog);
          }
        },
        {
          types: ["lightbox-open"],
          focusTarget: () =>
            vtTokenRef.current === token && dialog.open
              ? (dialog.querySelector<HTMLElement>("[data-dialog-focus]") ??
                dialog)
              : null,
          onFinished: () => {
            if (vtTokenRef.current !== token) return;
            clearHeroState(resolved, heroImg, dialog);
          },
        },
      );
    },
    [imgRef, triggerEl],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (open && !dialog.open) runOpenWithHero(dialog);
    else if (!open && dialog.open) runCloseWithHero(dialog);
  }, [open, dialogRef, runOpenWithHero, runCloseWithHero]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const heroImg = imgRef.current;
    return () => {
      if (!closingWithVtRef.current)
        clearHeroState(sourceRef.current, heroImg, dialog);
    };
  }, [dialogRef, imgRef, open]);

  const closeAnimated = useCallback(() => {
    const el = dialogRef.current;
    if (el?.open === true) runCloseWithHero(el);
    else onClose();
  }, [dialogRef, onClose, runCloseWithHero]);

  const closeImmediate = useCallback(() => {
    const el = dialogRef.current;
    vtTokenRef.current += 1;
    closingWithVtRef.current = false;
    setClosingWithVt(false);
    clearHeroState(sourceRef.current, imgRef.current, el);
    sourceRef.current = null;
    if (el?.open === true) el.close();
    else onClose();
  }, [dialogRef, imgRef, onClose]);

  return { closeAnimated, closeImmediate, closingWithVt };
}

type ImageLightboxProps = {
  readonly open: boolean;
  readonly src: string;
  readonly downloadUrl: string;
  readonly name: string;
  readonly caption: string;
  readonly sizeLabel: string;
  readonly triggerEl?: HTMLElement | null | undefined;
  readonly onClose: () => void;
};

export function ImageLightbox(props: ImageLightboxProps) {
  const { open, src, downloadUrl, name, caption, sizeLabel, triggerEl } = props;
  const { onClose } = props;
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const { closeAnimated, closeImmediate, closingWithVt } =
    useLightboxHeroDialog({ open, triggerEl, dialogRef, imgRef, onClose });
  useDialogLightDismiss(dialogRef, open, closeAnimated);

  const { scale, tx, ty, interacting, toggleZoom, stagePointerProps } =
    useLightboxGestures({
      open,
      src,
      dialogRef,
      stageRef,
      onClose: closeImmediate,
    });

  const handleClose = () => {
    if (dialogRef.current !== null) dialogRef.current.returnValue = "";
    onClose();
  };

  const zoomed = scale > ZOOMED_THRESHOLD;
  const zoomLabel = zoomed ? "Reset zoom" : "Zoom image";
  const ZoomIcon = zoomed ? ZoomOut : ZoomIn;
  const imgTransform = `translate3d(${String(Math.round(tx))}px, ${String(Math.round(ty))}px, 0) scale(${String(Number(scale.toFixed(3)))})`;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="iris-lightbox-dialog"
      onClose={handleClose}
      {...DIALOG_LIGHT_DISMISS_ATTRS}
    >
      <div className="iris-lightbox-inner" tabIndex={-1} data-dialog-focus="">
        <div className="iris-sheet-grabber-bar" {...stagePointerProps}>
          <span className="iris-sheet-grabber" aria-hidden="true" />
        </div>
        <header
          className="iris-lightbox-header iris-lightbox-bar"
          {...stagePointerProps}
        >
          <div className="iris-lightbox-meta">
            <h1 id={titleId} className="iris-lightbox-title">
              {caption}
            </h1>
            <span className="iris-lightbox-size">{sizeLabel}</span>
          </div>
          <div className="iris-lightbox-actions">
            <a
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              className="iris-icon-btn"
              aria-label="Open image in new tab"
              data-iris-tooltip="Open in new tab"
            >
              <ExternalLink size={16} aria-hidden="true" />
            </a>
            <a
              href={downloadUrl}
              download={name}
              className="iris-icon-btn"
              aria-label={`Download ${name}`}
              data-iris-tooltip={`Download ${name}`}
            >
              <Download size={16} aria-hidden="true" />
            </a>
            <button
              type="button"
              className="iris-icon-btn"
              aria-label={zoomLabel}
              aria-pressed={zoomed}
              data-iris-tooltip={zoomLabel}
              onClick={toggleZoom}
            >
              <ZoomIcon size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="iris-icon-btn"
              aria-label="Close image preview"
              data-iris-tooltip="Close"
              onClick={closeAnimated}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div
          ref={stageRef}
          className="iris-lightbox-stage"
          {...stagePointerProps}
        >
          {open || closingWithVt ? (
            <img
              ref={imgRef}
              src={src}
              alt={caption}
              draggable={false}
              decoding="sync"
              className="iris-lightbox-img"
              data-zoomed={zoomed ? "true" : "false"}
              data-interacting={interacting ? "true" : "false"}
              style={{ transform: imgTransform }}
            />
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
