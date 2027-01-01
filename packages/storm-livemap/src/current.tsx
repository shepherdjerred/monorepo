import { App } from "#src/app.tsx";
import { mountApp } from "#src/mount-app.tsx";
import "#src/styles/tokens.css";
import "#src/styles/livemap-markers.css";
import "#src/styles/concept-c.css";

mountApp((map) => <App {...map} />);
