import { useState } from "react";
import { Button } from "@openreel/ui";
import { Mic, Check } from "lucide-react";
import { useProjectStore } from "../../../stores/project-store";
import { editNoiseReduction } from "../../../services/noise-reduction-edit";
import { getNoiseReductionPreset } from "../inspector/noise-reduction-presets";
import { toast } from "../../../stores/notification-store";
import "./clean-voice.css";

/**
 * Um toque: tira o ruído de fundo e deixa a voz em foco em todos os clipes
 * com som da timeline. Os controles técnicos continuam em "Ajustes avançados".
 */
export function CleanVoiceCard({ clipIds }: { clipIds: string[] }) {
  const [done, setDone] = useState(false);
  const clean = () => {
    const state = useProjectStore.getState();
    const config = getNoiseReductionPreset("speech").config;
    let cleaned = 0;
    for (const clipId of clipIds) {
      const effect = editNoiseReduction(
        { projectId: state.project.id, executor: state.actionExecutor, clipId },
        { config, enabled: true, previewBypass: false },
      );
      if (effect) cleaned += 1;
    }
    if (cleaned === 0) {
      toast.warning(
        "Não deu para limpar agora",
        "Espere a exportação ou o efeito atual terminar e destrave o clipe.",
      );
      return;
    }
    setDone(true);
    toast.success(
      "Voz limpa",
      cleaned === 1
        ? "Tirei o ruído de fundo do clipe. Dê play para ouvir."
        : `Tirei o ruído de fundo de ${cleaned} clipes. Dê play para ouvir.`,
    );
  };
  return (
    <div className="cortex-clean-voice">
      <span className="cortex-clean-voice-icon" aria-hidden="true">
        {done ? <Check size={18} /> : <Mic size={18} />}
      </span>
      <div>
        <strong>Limpar a voz</strong>
        <p>
          Tira chiado, ventilador e barulho de fundo, deixando a sua voz em
          destaque. Dá para desfazer.
        </p>
      </div>
      <Button
        className="cortex-clean-voice-button"
        disabled={clipIds.length === 0}
        onClick={clean}
      >
        {done ? "Limpar de novo" : "Limpar a voz"}
      </Button>
    </div>
  );
}
