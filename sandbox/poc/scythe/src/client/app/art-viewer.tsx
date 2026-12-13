import { useId, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { GameDialog } from "#client/modals/game-dialog.tsx";

export function ArtViewer({
  title,
  face,
  onClose,
}: {
  title: string;
  face: ReactElement;
  onClose: () => void;
}): ReactElement {
  const id = useId();
  return createPortal(
    <GameDialog className="art-viewer" aria-labelledby={id} onDismiss={onClose}>
      <header className="dialog-header">
        <h1 id={id}>{title}</h1>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="art-viewer-face">{face}</div>
    </GameDialog>,
    document.body,
  );
}
