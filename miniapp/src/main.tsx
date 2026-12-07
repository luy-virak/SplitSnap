import { Component, StrictMode, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";

interface ErrorBoundaryState {
  hasError: boolean;
}

class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Prevent white-screen crash inside Telegram WebView
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-canvas text-tg-text flex items-center justify-center p-6">
          <div className="w-full max-w-[340px] bg-card rounded-card border border-divider p-5 text-center space-y-3">
            <h1 className="text-[18px] font-bold text-tg-text">Something went wrong</h1>
            <p className="text-[13px] text-tg-hint">
              JekLuy ran into an unexpected error. Reload to pick up where you left off.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full py-2.5 px-4 rounded-btn bg-primary text-primary-fg text-[14px] font-semibold active:opacity-85"
            >
              Reload App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
