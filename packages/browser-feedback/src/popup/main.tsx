import { createRoot } from "react-dom/client";
import { fetchExtensionState, PopupApp } from "./popup-app.tsx";
import "./popup.css";

async function mountPopup(): Promise<void> {
  const rootEl = document.querySelector("#root");
  if (rootEl === null) return;
  try {
    const initialState = await fetchExtensionState();
    createRoot(rootEl).render(<PopupApp initialState={initialState} />);
  } catch (error: unknown) {
    createRoot(rootEl).render(
      <PopupApp
        initialState={null}
        initialError={
          error instanceof Error
            ? error.message
            : "Unable to communicate with background service."
        }
      />,
    );
  }
}

void mountPopup();
