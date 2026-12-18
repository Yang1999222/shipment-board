import { Component, type ErrorInfo, type ReactNode } from "react";
import { copyText, PAGE_VERSION, reportClientError } from "../lib/aboutApi.ts";

type Props = {
  children: ReactNode;
  /** Changing it (e.g. switching page) clears the error. */
  resetKey?: string;
  /** Where it happened, for the log (e.g. 「清单」). */
  page?: string;
  /** Whole app: no sidebar left to escape through, so offer a reload. */
  fullPage?: boolean;
};

type State = { error: Error | null; copied: string; resetKey?: string };

/**
 * One page failing to render shows a message in its place instead of a blank
 * screen; the sidebar keeps working. The error goes to the server log file.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, copied: "", resetKey: this.props.resetKey };

  /** Switching page (a new resetKey) clears the error. */
  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey === state.resetKey) return null;
    return { resetKey: props.resetKey, error: null, copied: "" };
  }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)), copied: "" };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const err = error instanceof Error ? error : new Error(String(error));
    const stack = `${err.stack || ""}\n组件：${(info.componentStack || "").trim().split("\n").slice(0, 6).join(" ← ")}`;
    reportClientError(Object.assign(new Error(err.message), { stack }), this.props.page);
  }

  private copy = async () => {
    const e = this.state.error;
    if (!e) return;
    const text = `页面出错（${this.props.page || "看板"} · 页面版本 v${PAGE_VERSION}）\n${e.message}\n${(e.stack || "").split("\n").slice(0, 8).join("\n")}`;
    this.setState({ copied: (await copyText(text)) ? "已复制，可以发给维护的人。" : "复制失败，请手动截图。" });
  };

  render() {
    const { error, copied } = this.state;
    if (!error) return this.props.children;
    return (
      <section className={`error-panel${this.props.fullPage ? " error-panel-full" : ""}`} role="alert">
        <h2>{this.props.fullPage ? "看板出错了" : "这一页出错了"}</h2>
        <p>
          {this.props.fullPage
            ? "页面遇到意外错误。数据保存在服务端，不会因此丢失。"
            : "这一页遇到意外错误，其他页面不受影响，数据也不会因此丢失。"}
          错误已经记进日志文件。
        </p>
        <pre className="error-panel-msg">{error.message || String(error)}</pre>
        <div className="provider-actions">
          {this.props.fullPage ? null : (
            <button type="button" className="btn-secondary btn-sm" onClick={() => this.setState({ error: null, copied: "" })}>
              重试
            </button>
          )}
          <button type="button" className="btn-ghost btn-sm" onClick={() => window.location.reload()}>
            重新加载页面
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={() => void this.copy()}>
            复制错误信息
          </button>
        </div>
        {copied ? (
          <p className="form-msg" role="status">
            {copied}
          </p>
        ) : null}
      </section>
    );
  }
}
