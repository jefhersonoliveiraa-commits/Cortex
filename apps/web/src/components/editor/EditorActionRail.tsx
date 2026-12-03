import {
  MessageSquare,
  Film,
  Music2,
  Type,
  Pencil,
  PanelsTopLeft,
  Shapes,
  BookText,
  SlidersHorizontal,
  Bookmark,
  MessageCircle,
  History,
  FolderSearch,
  Tags,
  MoreHorizontal,
} from "lucide-react";
import { useState } from "react";
import { useInterfaceModeStore } from "../../stores/interface-mode-store";
import {
  Button,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@openreel/ui";
import { useUIStore } from "../../stores/ui-store";
import {
  useEditorWorkspaceStore,
  type AssetSection,
} from "../../stores/editor-workspace-store";

// Córtex: [section, accessible name, short label under the icon, icon]. The first group is what a
// talking-head edit uses every day; the second hides behind "Mais" in the lean interface.
const tools = [
  ["media", "Media", "Mídia", Film],
  ["audio", "Audio", "Áudio", Music2],
  ["text", "Text & captions", "Texto", Type],
  ["effects", "Effects", "Efeitos", Pencil],
  ["transitions", "Transitions", "Transição", PanelsTopLeft],
  ["graphics", "Graphics", "Gráficos", Shapes],
] as const;
// Córtex: "AI Generate" needs a paid third-party (KieAI) key, so it is not offered here.
const moreTools = [
  ["recipes", "Recipes", "Receitas", BookText],
  ["markers", "Markers", "Marcas", Bookmark],
  ["browser", "Media Browser", "Arquivos", FolderSearch],
  ["metadata", "Metadata", "Dados", Tags],
  ["comments", "Comments", "Notas", MessageCircle],
  ["versions", "Versions", "Versões", History],
] as const;

export function EditorActionRail() {
  const section = useEditorWorkspaceStore((s) => s.section);
  const setSection = useEditorWorkspaceStore((s) => s.setSection);
  const chatVisible = useUIStore((s) => s.panels.agentChat?.visible ?? false);
  const lean = useInterfaceModeStore((s) => s.mode === "enxuta");
  const [moreOpen, setMoreOpen] = useState(false);
  const moreActive = moreTools.some(([value]) => !chatVisible && section === value);
  const showMore = !lean || moreOpen || moreActive;
  const choose = (value: AssetSection) => {
    setSection(value);
    useUIStore.getState().setPanelVisible("agentChat", false);
  };
  const railButton = (
    label: string,
    active: boolean,
    onClick: () => void,
    icon: React.ReactNode,
    caption?: string,
  ) => (
    <Tooltip key={label}>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          aria-pressed={active}
          className={`workspace-rail-button ${caption ? "has-caption" : ""} ${active ? "is-active" : ""}`}
          onClick={onClick}
        >
          {icon}
          {caption && <span className="workspace-rail-caption" aria-hidden="true">{caption}</span>}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
  return (
    <TooltipProvider delayDuration={350}>
      <nav
        data-tour="toolbar"
        aria-label="Editor tools"
        className="workspace-rail"
      >
        <div className="workspace-rail-scroll" data-testid="workspace-rail-scroll">
        {railButton(
          "AI Editor chat",
          chatVisible,
          () =>
            useUIStore.getState().setPanelVisible("agentChat", !chatVisible),
          <MessageSquare />,
          "IA",
        )}
        {tools.map(([value, label, caption, Icon]) =>
          railButton(
            label,
            !chatVisible && section === value,
            () => choose(value),
            <Icon />,
            caption,
          ),
        )}
        {lean && <span className="workspace-rail-divider" aria-hidden="true" />}
        {showMore && moreTools.map(([value, label, caption, Icon]) =>
          railButton(
            label,
            !chatVisible && section === value,
            () => choose(value),
            <Icon />,
            caption,
          ),
        )}
        {lean && !moreActive && railButton(
          moreOpen ? "Menos painéis" : "Mais painéis",
          false,
          () => setMoreOpen((open) => !open),
          <MoreHorizontal />,
          moreOpen ? "Menos" : "Mais",
        )}
        </div>
        {railButton(
          "Project settings",
          !chatVisible && section === "settings",
          () => choose("settings"),
          <SlidersHorizontal />,
          "Projeto",
        )}
      </nav>
    </TooltipProvider>
  );
}
