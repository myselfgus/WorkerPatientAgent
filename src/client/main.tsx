import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./app";
// O WhiteSpace (WDS) vem de https://wds.exemplo.dev/wds.css, carregado no index.html (como no i-agent).
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
