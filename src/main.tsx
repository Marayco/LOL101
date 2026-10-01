import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource/dm-sans/latin-400.css";
import "@fontsource/dm-sans/latin-500.css";
import "@fontsource/dm-sans/latin-600.css";
import "@fontsource/dm-sans/latin-700.css";
import "@fontsource/barlow-condensed/latin-600.css";
import "@fontsource/barlow-condensed/latin-700.css";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { diagnosticError } from "../shared/diagnostics";
import "./styles.css";
window.addEventListener("error", (event) =>
  window.desktop101?.diagnostics.report({
    event: "renderer_error",
    ...diagnosticError(event.error),
  }),
);
window.addEventListener("unhandledrejection", (event) =>
  window.desktop101?.diagnostics.report({
    event: "renderer_error",
    ...diagnosticError(event.reason),
  }),
);
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
