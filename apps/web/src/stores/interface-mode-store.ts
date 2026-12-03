import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * Córtex: "enxuta" keeps the desktop editor to what a talking-head edit needs (cut, captions, audio,
 * export). The pro controls (trim modes, masks, proxies, render cache, track toggles…) stay one click
 * away: the "Mais" buttons, the menus and "Exibir → Mostrar todas as ferramentas" bring them back.
 * Nothing is removed; elements tagged `ui-pro` are only hidden while the mode is "enxuta".
 */
export type InterfaceMode = "enxuta" | "completa";

interface InterfaceModeState {
  mode: InterfaceMode;
  setMode: (mode: InterfaceMode) => void;
  toggle: () => void;
}

const defaultMode = (): InterfaceMode =>
  // The end-to-end suite drives the pro tools directly.
  import.meta.env.VITE_OPENREEL_E2E === "1" ? "completa" : "enxuta";

const applyToDocument = (mode: InterfaceMode) => {
  if (typeof document !== "undefined") document.documentElement.dataset.cortexUi = mode;
};

export const useInterfaceModeStore = create<InterfaceModeState>()(
  persist(
    (set, get) => ({
      mode: defaultMode(),
      setMode: (mode) => { applyToDocument(mode); set({ mode }); },
      toggle: () => get().setMode(get().mode === "enxuta" ? "completa" : "enxuta"),
    }),
    {
      name: "cortex-interface-mode",
      partialize: (state) => ({ mode: state.mode }),
      onRehydrateStorage: () => (state) => applyToDocument(state?.mode ?? defaultMode()),
    },
  ),
);

applyToDocument(useInterfaceModeStore.getState().mode);
