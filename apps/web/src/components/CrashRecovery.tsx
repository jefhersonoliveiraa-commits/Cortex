import React from "react";

/**
 * Córtex: a rendering error used to unmount the whole app and leave a black screen. The project lives
 * in the stores (and is autosaved), so the interface can simply be rebuilt: the first few errors
 * remount it silently; if it keeps failing, a Portuguese message offers a reload instead of black.
 */
interface State { generation: number; failed: boolean; crashed: boolean }

const WINDOW_MS = 20_000;
const MAX_SILENT = 3;

export class CrashRecovery extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { generation: 0, failed: false, crashed: false };
  private recent: number[] = [];

  static getDerivedStateFromError(): Partial<State> {
    return { crashed: true };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error("[Córtex] A tela travou e foi refeita:", error, info.componentStack);
    try {
      sessionStorage.setItem("cortex:last-crash", JSON.stringify({
        at: new Date().toISOString(),
        message: String((error as Error)?.message ?? error),
        stack: String(info.componentStack ?? "").slice(0, 2000),
      }));
    } catch { /* storage unavailable */ }
    const now = Date.now();
    this.recent = this.recent.filter((t) => now - t < WINDOW_MS).concat(now);
    if (this.recent.length > MAX_SILENT) {
      this.setState({ failed: true, crashed: false });
      return;
    }
    this.setState((state) => ({ generation: state.generation + 1, crashed: false }));
    void import("../stores/notification-store").then(({ toast }) =>
      toast.info("A tela travou e eu refiz", "Nada foi perdido: seu projeto continua do mesmo jeito."),
    ).catch(() => {});
  }

  render(): React.ReactNode {
    if (this.state.failed) {
      return (
        <div role="alert" style={{ minHeight: "100dvh", display: "grid", placeItems: "center", background: "#141519", color: "#f2f2f4", padding: 24, textAlign: "center", fontFamily: "system-ui, sans-serif" }}>
          <div style={{ maxWidth: 360 }}>
            <h1 style={{ fontSize: 20, marginBottom: 8 }}>A tela do Córtex travou</h1>
            <p style={{ fontSize: 14, lineHeight: 1.5, opacity: 0.8, marginBottom: 20 }}>
              Seu projeto fica salvo no aparelho. Recarregue a página para continuar de onde parou.
            </p>
            <button type="button" onClick={() => window.location.reload()}
              style={{ minHeight: 44, padding: "0 20px", borderRadius: 999, border: 0, background: "#7457f2", color: "#fff", fontWeight: 600, fontSize: 15 }}>
              Recarregar
            </button>
          </div>
        </div>
      );
    }
    if (this.state.crashed) return null;
    return <React.Fragment key={this.state.generation}>{this.props.children}</React.Fragment>;
  }
}
