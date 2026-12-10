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
      <div className="flex h-full items-center justify-center bg-[#090A0D] p-6">
        <div className="w-full max-w-md rounded-2xl border border-[#EF4444]/25 bg-[#13161D] p-6 text-center shadow-[0_24px_80px_rgba(0,0,0,0.55)]">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[#EF4444]/10 text-[#FCA5A5]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h2 className="mt-4 text-sm font-semibold text-[#F3F4F6]">
            当前视图未能完成渲染
          </h2>
          <p className="mt-1 break-words text-xs leading-relaxed text-[#8B92A1]">
            {this.state.error.message || '发生了未预期的界面错误。'}
          </p>
          <div className="mt-5 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                this.setState({ error: null });
                this.props.onReturnHome();
              }}
              className="rounded-lg border border-white/[0.1] bg-[#191C26] px-3.5 py-2 text-xs text-[#D1D5DB] hover:text-white"
            >
              返回批量矩阵
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#E5A93C] px-3.5 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#EEB854]"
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
