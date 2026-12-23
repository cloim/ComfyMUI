import { Component, type ReactNode } from 'react';

// Keeps a failure in one screen from blanking the whole app. `resetKey` clears the message
// when the user moves to another screen.
export class ErrorBoundary extends Component<
  { children: ReactNode; resetKey?: string },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidUpdate(previous: { resetKey?: string }) {
    if (this.state.error && previous.resetKey !== this.props.resetKey)
      this.setState({ error: null });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div
        role="alert"
        className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-16 text-center"
      >
        <p className="text-sm font-semibold text-ink">화면을 표시하지 못했어요</p>
        <p className="text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">
          저장된 설정과 기록은 그대로 있어요. 새로고침하면 다시 열 수 있어요
        </p>
        <button type="button" className="btn-primary" onClick={() => location.reload()}>
          새로고침
        </button>
      </div>
    );
  }
}
