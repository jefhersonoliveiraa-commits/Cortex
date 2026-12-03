/**
 * Córtex: state of "Consertar cortes secos", outside React so it keeps going when she closes the
 * AI sheet. The result belongs to the project it fixed (its Desfazer would undo something else
 * in another project).
 */
import { create } from "zustand";
import { useProjectStore } from "./project-store";
import type { DryCutsProgress, DryCutsReport } from "../services/cortex/dry-cuts-run";

type Status = "idle" | "running" | "done" | "error";

interface DryCutsState {
  status: Status;
  progress: DryCutsProgress | null;
  report: DryCutsReport | null;
  error: string | null;
  projectId: string | null;
  start: () => Promise<void>;
  cancel: () => void;
  undo: () => Promise<void>;
  dismiss: () => void;
}

let controller: AbortController | null = null;

export const useDryCutsStore = create<DryCutsState>((set, get) => ({
  status: "idle",
  progress: null,
  report: null,
  error: null,
  projectId: null,
  start: async () => {
    if (get().status === "running") return;
    controller?.abort();
    const own = new AbortController();
    controller = own;
    const projectId = useProjectStore.getState().project.id;
    set({ status: "running", progress: null, report: null, error: null, projectId });
    try {
      const { fixDryCuts } = await import("../services/cortex/dry-cuts-run");
      const report = await fixDryCuts({ signal: own.signal, onProgress: (progress) => { if (controller === own) set({ progress }); } });
      if (controller === own) set({ status: "done", report, progress: null });
    } catch (error) {
      if (controller !== own) return;
      const cancelled = own.signal.aborted || (error instanceof DOMException && error.name === "AbortError");
      set(cancelled ? { status: "idle", progress: null } : { status: "error", progress: null, error: error instanceof Error ? error.message : "Não consegui consertar os cortes." });
    } finally {
      if (controller === own) controller = null;
    }
  },
  cancel: () => {
    controller?.abort();
    controller = null;
    set({ status: "idle", progress: null });
  },
  undo: async () => {
    if (get().report?.fixes.length) await useProjectStore.getState().undo();
    set({ status: "idle", report: null });
  },
  dismiss: () => set({ status: "idle", report: null, error: null }),
}));

if (typeof useProjectStore.subscribe === "function") {
  useProjectStore.subscribe((state) => {
    const { projectId, status } = useDryCutsStore.getState();
    if (status !== "idle" && status !== "running" && projectId !== (state.hasOpenProject ? state.project.id : null)) {
      useDryCutsStore.setState({ status: "idle", report: null, error: null });
    }
  });
}
