export interface TourStep {
  id: string;
  target: string | null;
  title: string;
  description: string;
  tips?: string[];
  position: "center" | "top" | "bottom" | "left" | "right";
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: "welcome",
    target: null,
    title: "Welcome to OpenReel",
    description:
      "A quick map of the current editor layout: tools on the left, playback in the center, timeline below, and properties on the right.",
    position: "center",
  },
  {
    id: "assets",
    target: "[data-tour='assets']",
    title: "Media and Creative Tools",
    description:
      "This left panel changes with the tool rail: import media, add text, graphics, effects, and transitions from here.",
    tips: [
      "Media holds imported videos, audio, and images",
      "Use the left rail to switch to Text, Graphics, Effects, or Transitions",
      "Drag assets from this panel onto the timeline",
      "The import and record controls live at the top of this panel",
    ],
    position: "right",
  },
  {
    id: "timeline",
    target: "[data-tour='timeline']",
    title: "Timeline",
    description:
      "Arrange clips on tracks, trim edges, split selections, and use the zoom controls on the right side of the timeline bar.",
    tips: [
      "Press S to split the selected clip",
      "Drag clip edges to trim",
      "Use Add track when you need another video or audio lane",
    ],
    position: "top",
  },
  {
    id: "preview",
    target: "[data-tour='preview']",
    title: "Player",
    description:
      "The center player shows the current frame and playback controls. Crop, fit, and review changes here before export.",
    tips: [
      "Use playback controls under the canvas",
      "The green dot means live preview is active",
      "Fullscreen and fit tools are in the player controls",
    ],
    position: "left",
  },
  {
    id: "inspector",
    target: "[data-tour='inspector']",
    title: "Inspector",
    description:
      "Select a clip to edit its properties. Transform, color, effects, speed, and animation controls appear here.",
    tips: [
      "Use the top tabs to switch between property groups",
      "Color grading and effects are clip-specific",
      "Keyframe-capable controls show animation options when a clip is selected",
    ],
    position: "left",
  },
  {
    id: "complete",
    target: null,
    title: "You're Ready",
    description:
      "You now know where the main tools live. Use the action rail on the far left to reopen tours, settings, and project utilities.",
    position: "center",
  },
];

export const ONBOARDING_KEY = "openreel-onboarding-complete";

/** Córtex: the phone editor has its own layout (header, preview, timeline, bottom tools). */
export const PHONE_TOUR_STEPS: TourStep[] = [
  {
    id: "welcome",
    target: null,
    title: "Boas-vindas ao Córtex",
    description: "Um giro rápido de 30 segundos pelo editor: onde está a IA, o vídeo, a timeline e a exportação.",
    position: "center",
  },
  {
    id: "ai",
    target: ".mobile-editor-ai",
    title: "IA que edita por você",
    description: "Toque em IA e depois em “Editar vídeo completo”: ela corta pausas e erros, coloca legenda, zoom e frases animadas no seu estilo.",
    tips: ["Dá para pedir coisas por escrito ou por voz", "Tudo que a IA faz dá para desfazer"],
    position: "bottom",
  },
  {
    id: "preview",
    target: "[data-tour='preview']",
    title: "Prévia do vídeo",
    description: "Aqui você assiste ao resultado. O botão de play fica logo abaixo.",
    position: "bottom",
  },
  {
    id: "timeline",
    target: "[data-tour='timeline']",
    title: "Timeline",
    description: "Arraste para andar pelo vídeo e toque num clipe para cortar, dividir ou mudar a velocidade. Pince para dar zoom.",
    position: "top",
  },
  {
    id: "tools",
    target: ".mobile-tool-row",
    title: "Ferramentas",
    description: "Legendas, áudio, texto e efeitos ficam aqui embaixo.",
    position: "top",
  },
  {
    id: "export",
    target: ".mobile-editor-export",
    title: "Exportar",
    description: "Quando estiver pronto, toque em Exportar e escolha TikTok, Reels ou Shorts.",
    position: "bottom",
  },
];
