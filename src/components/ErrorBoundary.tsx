import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { forceCleanReload } from '../services/sessionRefresh';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let displayMessage = error?.message || 'An unexpected error occurred.';
    try {
      const parsed = JSON.parse(displayMessage) as { error?: string; operationType?: string };
      if (parsed && typeof parsed.error === 'string') {
        displayMessage = parsed.error.includes('Missing or insufficient permissions')
          ? 'Cloud sync permission error. Please sign in with a verified Google account and retry.'
          : parsed.error;
      }
    } catch {
      // Keep original message
    }
    return {
      hasError: true,
      errorMessage: displayMessage,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('Asset Track ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#F1F4F8] flex items-center justify-center p-6">
          <div className="w-full max-w-[400px] rounded-[16px] border border-[#E2E8F0] bg-white p-6 text-center space-y-4 elevation-tier-2">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#FEF2F2] text-[#DC2626]">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <div className="space-y-1">
              <h1 className="text-[18px] font-bold text-[#0F172A]">Something went wrong</h1>
              <p className="text-[13px] leading-5 text-[#475569]">
                {this.state.errorMessage}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                void forceCleanReload();
              }}
              className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-[10px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors"
            >
              <RotateCcw className="h-4 w-4" />
              <span>Clear Cache &amp; Reload</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
