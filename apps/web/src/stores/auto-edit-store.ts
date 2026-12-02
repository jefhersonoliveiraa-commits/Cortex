/**
 * Córtex: state of the automatic edit, outside React so it keeps running when she closes the
 * AI sheet or rotates the phone. Holds a screen wake lock while it works, because Android may
 * pause a backgrounded tab in the middle of a 20-minute transcription.
 */
import { toast } from "./notification-store";
import { create } from "zustand";
import { restoreAiCut, runAutoEdit, type AutoEditProgress, type AutoEditReport } from "../services/cortex/auto-edit";
import { loadStyle, saveStyle, type CortexStyle } from "../services/cortex/style";
import { useProjectStore } from "./project-store";

type Status = "idle" | "running" | "done" | "error";

interface AutoEditState {
  status: Status;
  progress: AutoEditProgress | null;
  report: AutoEditReport | null;
  error: string | null;
  style: CortexStyle;
  setStyle: (style: CortexStyle) => void;
  start: () => Promise<void>;
  cancel: () => void;
  undo: () => Promise<void>;
  /** Bring one AI cut back (rebuilds the edit without it). */
  restoreCut: (index: number) => Promise<void>;
  restoring: number | null;
  reset: () => void;
  /** Back to the start button, keeping the last report so its cuts can still be reviewed. */
  hideReport: () => void;
  showReport: () => void;
}

let controller: AbortController | null = null;

interface WakeLockSentinelLike {
  release(): Promise<void>;
}

async function keepScreenOn(): Promise<WakeLockSentinelLike | null> {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<WakeLockSentinelLike> } };
    return (await nav.wakeLock?.request("screen")) ?? null;
  } catch {
    return null; // Not supported or refused: the edit still runs.
  }
}

export const useAutoEditStore = create<AutoEditState>((set, get) => ({
  status: "idle",
  progress: null,
  report: null,
  error: null,
  style: loadStyle(),
  setStyle: (style) => {
    saveStyle(style);
    set({ style });
  },
  start: async () => {
    if (get().status === "running") return;
    controller?.abort();
    controller = new AbortController();
    const own = controller;
    set({ status: "running", progress: null, report: null, error: null });
    const lock = await keepScreenOn();
    try {
      const report = await runAutoEdit({
        style: get().style,
        signal: own.signal,
        onProgress: (progress) => {
          if (controller === own) set({ progress });
        },
      });
      if (controller === own) set({ status: "done", report, progress: null });
    } catch (error) {
      if (controller !== own) return;
      const cancelled = own.signal.aborted || (error instanceof DOMException && error.name === "AbortError");
      set(
        cancelled
          ? { status: "idle", progress: null }
          : { status: "error", progress: null, error: error instanceof Error ? error.message : "A edição automática falhou." },
      );
    } finally {
      if (controller === own) controller = null;
      void lock?.release().catch(() => undefined);
    }
  },
  cancel: () => {
    controller?.abort();
    controller = null;
    set({ status: "idle", progress: null });
  },
  undo: async () => {
    await useProjectStore.getState().undo();
    set({ status: "idle", report: null });
  },
  reset: () => set({ status: "idle", report: null, error: null, progress: null }),
  hideReport: () => set({ status: "idle", error: null, progress: null }),
  showReport: () => { if (get().report) set({ status: "done" }); },
  restoring: null,
  restoreCut: async (index) => {
    if (get().restoring !== null || get().status !== "done") return;
    set({ restoring: index });
    try {
      const report = await restoreAiCut(index);
      set({ report, restoring: null });
      toast.success("Trecho de volta", "Refiz a edição sem esse corte.");
    } catch (error) {
      set({ restoring: null });
      toast.error("Não deu para restaurar", error instanceof Error ? error.message : "Tente de novo.");
    }
  },
}));

// Córtex: the report (and its "Desfazer") belongs to the project it edited. Opening another
// project must not show it, or "Desfazer" would undo something else in the new project.
let reportProject: string | null | undefined;
if (typeof useProjectStore.subscribe === "function") {
  useProjectStore.subscribe((state) => {
    const projectId = state.hasOpenProject ? state.project.id : null;
    if (projectId === reportProject) return;
    const first = reportProject === undefined;
    reportProject = projectId;
    if (first) return;
    const autoEdit = useAutoEditStore.getState();
    if (autoEdit.status === "running") autoEdit.cancel();
    autoEdit.reset();
  });
}
