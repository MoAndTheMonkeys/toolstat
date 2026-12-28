import { Component, type ReactNode } from "react";
import { api } from "./app-state";

/** Keeps a page that fails to draw from taking the whole window with it: it says so, and the other pages stay in reach. */
export class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  componentDidCatch(e: Error) { api.log("error", "page-failed", { message: String(e?.stack ?? e) }); }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="page" role="alert">
        <h1>This page couldn't be shown</h1>
        <p className="faint">Your history and settings are safe. If it happens again, open Settings, Privacy and logs, and press Copy diagnostics.</p>
        <button className="btn primary" onClick={() => location.reload()}>Try again</button>
      </div>
    );
  }
}
