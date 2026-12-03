import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AutoEditCard } from "./AutoEditCard";
import { useAutoEditStore } from "../../stores/auto-edit-store";
import { useDryCutsStore } from "../../stores/dry-cuts-store";
import { useProjectStore } from "../../stores/project-store";
import { DEFAULT_CORTEX_STYLE } from "../../services/cortex/style";

beforeEach(() => {
  localStorage.clear();
  useProjectStore.getState().createNewProject("Teste");
  useAutoEditStore.setState({ status: "idle", progress: null, report: null, error: null, style: { ...DEFAULT_CORTEX_STYLE } });
  useDryCutsStore.setState({ status: "idle", progress: null, report: null, error: null, projectId: null });
});

describe("AutoEditCard", () => {
  it("starts the automatic edit from one button", () => {
    const start = vi.fn().mockResolvedValue(undefined);
    useAutoEditStore.setState({ start });
    render(<AutoEditCard />);
    fireEvent.click(screen.getByRole("button", { name: "Editar vídeo completo" }));
    expect(start).toHaveBeenCalledOnce();
  });

  it("saves her style choices", () => {
    render(<AutoEditCard />);
    fireEvent.click(screen.getByRole("button", { name: "Meu estilo" }));
    fireEvent.click(screen.getByRole("radio", { name: "Rápido" }));
    expect(useAutoEditStore.getState().style.pace).toBe("rapido");
    expect(JSON.parse(localStorage.getItem("cortex-style") ?? "{}").pace).toBe("rapido");
  });

  it("shows the stages while it works and the summary when done", () => {
    useAutoEditStore.setState({ status: "running", progress: { stage: "transcricao", fraction: 0.5, message: "Transcrevendo…" } });
    const { rerender } = render(<AutoEditCard />);
    expect(screen.getByRole("status")).toHaveTextContent("Transcrevendo…");
    expect(screen.getByText("Lendo o áudio").closest("li")).toHaveAttribute("data-state", "done");

    useAutoEditStore.setState({
      status: "done",
      report: { aiCuts: [], durationBefore: 1200, durationAfter: 790, removedSeconds: 410, pauses: 300, fillers: 41, badTakes: 6, captions: 820, zooms: 14, phrases: 5, title: "Café sem erro" },
    });
    const onReview = vi.fn();
    rerender(<AutoEditCard onReview={onReview} />);
    expect(screen.getByText(/20 min → 13 min 10 s/)).toBeInTheDocument();
    expect(screen.getByText("41 “éé” removidos")).toBeInTheDocument();
    expect(screen.getByText("Café sem erro")).toBeInTheDocument();
    expect(screen.getByText("5 frases animadas")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ver na timeline" }));
    expect(onReview).toHaveBeenCalledOnce();
  });

  it("explains errors in Portuguese", () => {
    useAutoEditStore.setState({ status: "error", error: "Importe o vídeo bruto primeiro (botão + ou Novo projeto)." });
    render(<AutoEditCard />);
    expect(screen.getByRole("alert")).toHaveTextContent("Importe o vídeo bruto");
  });
  it("fixes dry cuts from one button and offers Desfazer", () => {
    const start = vi.fn().mockResolvedValue(undefined);
    useDryCutsStore.setState({ start });
    const { rerender } = render(<AutoEditCard />);
    fireEvent.click(screen.getByRole("button", { name: "Consertar cortes secos" }));
    expect(start).toHaveBeenCalledOnce();

    useDryCutsStore.setState({ status: "done", report: { fixes: new Array(46).fill({}), addedSeconds: 7.15, skipped: [] } });
    rerender(<AutoEditCard />);
    expect(screen.getByText(/46 cortes secos consertados\. O vídeo ficou 7,2 s mais longo\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Desfazer" })).toBeInTheDocument();

    useDryCutsStore.setState({ report: { fixes: [], addedSeconds: 0, skipped: [] } });
    rerender(<AutoEditCard />);
    expect(screen.getByText(/Nenhum corte seco encontrado/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Desfazer" })).toBeNull();
  });
});
