import { Component, type ReactNode } from "react";
export class ErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="connection-dialog crash-fallback">
        <h1>101 hit a problem.</h1>
        <p>Reload the app to reconnect. The host keeps the session.</p>
        <button className="primary" onClick={() => window.location.reload()}>
          Reload 101
        </button>
      </main>
    );
  }
}
