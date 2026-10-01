import { Component, type ReactNode } from "react";
import { diagnosticError } from "../../shared/diagnostics";
export class ErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    window.desktop101?.diagnostics.report({
      event: "ui_crashed",
      ...diagnosticError(error),
    });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="connection-dialog crash-fallback">
        <h1>101 hit a problem.</h1>
        <p>
          Reload the app to reconnect. Your League match continues
          independently.
        </p>
        <button className="primary" onClick={() => window.location.reload()}>
          Reload 101
        </button>
        {window.desktop101 && (
          <button
            className="secondary"
            onClick={() =>
              void window.desktop101!.diagnostics.copy().catch(() => {})
            }
          >
            Copy local report
          </button>
        )}
      </main>
    );
  }
}
