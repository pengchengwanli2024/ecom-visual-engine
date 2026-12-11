import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ViewErrorBoundaryProps {
  children: ReactNode;
  onReturnHome: () => void;
}

interface ViewErrorBoundaryState {
  error: Error | null;
}

export class ViewErrorBoundary extends Component<
  ViewErrorBoundaryProps,
  ViewErrorBoundaryState
> {
  state: ViewErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ViewErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('工作台视图渲染失败', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <div className="flex h-full items-center justify-center bg-[var(--ef-bg)] p-6">
        <div className="w-full max-w-md rounded-2xl border border-[var(--ef-border-strong)] bg-[var(--ef-surface)] p-6 text-center shadow-[var(--ef-shadow-float)]">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[var(--ef-blocked-bg)] text-[var(--ef-blocked)]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h2 className="mt-4 text-sm font-semibold text-[var(--ef-ink)]">
            当前视图未能完成渲染
          </h2>
          <p className="mt-1 break-words text-xs leading-relaxed text-[var(--ef-ink-muted)]">
            {this.state.error.message || '发生了未预期的界面错误。'}
          </p>
          <div className="mt-5 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                this.setState({ error: null });
                this.props.onReturnHome();
              }}
              className="rounded-full border border-[var(--ef-border)] bg-[var(--ef-surface-subtle)] px-4 py-2 text-xs text-[var(--ef-ink-secondary)] hover:text-[var(--ef-ink)]"
            >
              返回批量矩阵
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ef-primary)] px-4 py-2 text-xs font-semibold text-[var(--ef-primary-ink)] hover:bg-[var(--ef-primary-hover)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新加载
            </button>
          </div>
        </div>
      </div>
    );
  }
}
