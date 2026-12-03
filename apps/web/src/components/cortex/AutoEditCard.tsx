/**
 * Córtex: the "Editar vídeo completo" card at the top of the AI assistant (phone sheet and
 * desktop panel). One button runs the whole automatic edit; "Meu estilo" sets how it edits.
 */
import { useId, useState, type ReactNode } from "react";
import { Button, Progress, Switch, Textarea, ToggleGroup, ToggleGroupItem } from "@openreel/ui";
import { AudioLines, Check, ChevronDown, Loader2, Scissors, SlidersHorizontal, Undo2 } from "lucide-react";
import { useAutoEditStore } from "../../stores/auto-edit-store";
import { useDryCutsStore } from "../../stores/dry-cuts-store";
import { useProjectStore } from "../../stores/project-store";
import type { AutoEditStage } from "../../services/cortex/auto-edit";
import type { CortexCaptionLook, CortexPace, CortexPhraseAmount, CortexStyle } from "../../services/cortex/style";
import "./auto-edit.css";

const STAGES: ReadonlyArray<{ id: AutoEditStage; label: string }> = [
  { id: "audio", label: "Lendo o áudio" },
  { id: "transcricao", label: "Transcrevendo a fala" },
  { id: "ia", label: "Escolhendo os melhores takes" },
  { id: "montagem", label: "Cortando, legendando e colocando as frases" },
];

/** Accent of the animated phrases: handwritten line, underline and sparkles. */
const PHRASE_ACCENTS = [
  { color: "#ff9cc2", name: "Rosa" },
  { color: "#c9a7ff", name: "Lilás" },
  { color: "#f2c77b", name: "Dourado" },
  { color: "#9fe3cf", name: "Menta" },
  { color: "#ffffff", name: "Branco" },
];

const HIGHLIGHTS = [
  { color: "#ffd60a", name: "Amarelo" },
  { color: "#2bd49a", name: "Verde" },
  { color: "#ff6b9a", name: "Rosa" },
  { color: "#8c6eff", name: "Roxo" },
  { color: "#ffffff", name: "Branco" },
];

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (!m) return `${s} s`;
  return s ? `${m} min ${s} s` : `${m} min`;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("pt-BR")} ${n === 1 ? one : many}`;

export function AutoEditCard({ onReview }: { onReview?: () => void }) {
  const status = useAutoEditStore((s) => s.status);
  const lastCuts = useAutoEditStore((s) => s.report?.aiCuts.length ?? null);
  const hasOpenProject = useProjectStore((s) => s.hasOpenProject);
  const [styleOpen, setStyleOpen] = useState(false);
  const styleId = useId();

  return (
    <section className="cortex-auto" aria-label="Edição automática" data-status={status}>
      {status === "running" ? (
        <RunningView />
      ) : status === "done" ? (
        <DoneView onReview={onReview} />
      ) : (
        <>
          {/* Córtex: compact by default so the chat keeps the room. The explanations live in the
              buttons' tooltips and screen-reader descriptions instead of two paragraphs. */}
          <Button
            className="cortex-auto-primary"
            disabled={!hasOpenProject}
            aria-describedby={`${styleId}-auto`}
            title="Corta pausas, “éé” e takes repetidos, coloca legenda, zoom e frases animadas. Dá para desfazer com um toque."
            onClick={() => void useAutoEditStore.getState().start()}
          >
            <Scissors size={17} strokeWidth={2.2} aria-hidden />
            Editar vídeo completo
          </Button>
          <span id={`${styleId}-auto`} className="sr-only">Corta pausas, “éé” e takes repetidos, coloca legenda, zoom e frases animadas nos momentos fortes. Dá para desfazer com um toque.</span>
          {status === "error" && <ErrorView />}
          <div className="cortex-auto-row">
            <DryCutsButton disabled={!hasOpenProject} />
            <Button
              variant="ghost"
              className="cortex-auto-chip"
              aria-expanded={styleOpen}
              aria-controls={styleId}
              onClick={() => setStyleOpen((open) => !open)}
            >
              <SlidersHorizontal size={15} aria-hidden />
              Meu estilo
              <ChevronDown size={15} aria-hidden className="cortex-auto-chevron" />
            </Button>
          </div>
          <DryCutsTool />
          {status === "idle" && lastCuts !== null && (
            <Button variant="ghost" className="cortex-auto-link" onClick={() => useAutoEditStore.getState().showReport()}>
              Ver o resumo da última edição{lastCuts > 0 ? ` (${lastCuts} cortes da IA)` : ""}
            </Button>
          )}
          <div id={styleId} hidden={!styleOpen}>
            <StyleEditor />
          </div>
        </>
      )}
    </section>
  );
}

/** "Consertar cortes secos": gives back the bit of voice a cut chopped, as one undoable step. */
function DryCutsButton({ disabled }: { disabled: boolean }) {
  const status = useDryCutsStore((s) => s.status);
  const id = useId();
  return (
    <>
      <Button
        variant="ghost"
        className="cortex-auto-chip"
        disabled={disabled || status === "running"}
        aria-describedby={id}
        title="Ouve cada corte e devolve o pedacinho da fala que ficou cortado no meio. Dá para desfazer."
        onClick={() => void useDryCutsStore.getState().start()}
      >
        <AudioLines size={15} aria-hidden />
        Consertar cortes secos
      </Button>
      <span id={id} className="sr-only">Ouve cada corte e devolve o pedacinho da fala que ficou cortado no meio. Dá para desfazer.</span>
    </>
  );
}

/** Progress, result or error of "Consertar cortes secos"; nothing while idle. */
function DryCutsTool() {
  const status = useDryCutsStore((s) => s.status);
  const progress = useDryCutsStore((s) => s.progress);
  const report = useDryCutsStore((s) => s.report);
  const error = useDryCutsStore((s) => s.error);
  if (status === "running") {
    return (
      <div className="cortex-dry">
        <p className="cortex-auto-hint" role="status" aria-live="polite">{progress?.message ?? "Ouvindo os cortes…"}</p>
        <Progress aria-label="Progresso da conferência dos cortes" value={Math.round((progress?.fraction ?? 0) * 100)} className="cortex-auto-progress" />
        <Button variant="secondary" className="cortex-auto-secondary" onClick={() => useDryCutsStore.getState().cancel()}>
          Cancelar
        </Button>
      </div>
    );
  }
  if (status === "done" && report) {
    const fixed = report.fixes.length;
    return (
      <div className="cortex-dry" role="status">
        <p className="cortex-auto-title">
          {fixed
            ? `${plural(fixed, "corte seco consertado", "cortes secos consertados")}. O vídeo ficou ${report.addedSeconds.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s mais longo.`
            : "Nenhum corte seco encontrado. A fala não é cortada no meio em nenhum ponto."}
        </p>
        {report.skipped.length > 0 && (
          <p className="cortex-auto-note">Não consegui ouvir: {report.skipped.join(", ")}. Reconecte esses arquivos e confira de novo.</p>
        )}
        <div className="cortex-auto-actions">
          {fixed > 0 && (
            <Button variant="secondary" className="cortex-auto-secondary" onClick={() => void useDryCutsStore.getState().undo()}>
              <Undo2 size={16} aria-hidden />
              Desfazer
            </Button>
          )}
          <Button variant="ghost" className="cortex-auto-secondary" onClick={() => useDryCutsStore.getState().dismiss()}>
            Ok
          </Button>
        </div>
      </div>
    );
  }
  if (status === "error" && error) return <p className="cortex-auto-error" role="alert">{error}</p>;
  return null;
}

function RunningView() {
  const progress = useAutoEditStore((s) => s.progress);
  const current = STAGES.findIndex((stage) => stage.id === progress?.stage);
  return (
    <div className="cortex-auto-running">
      <p className="cortex-auto-title" role="status" aria-live="polite">
        {progress?.message ?? "Preparando…"}
      </p>
      <ol className="cortex-auto-stages">
        {STAGES.map((stage, index) => {
          const state = index < current ? "done" : index === current ? "active" : "pending";
          return (
            <li key={stage.id} data-state={state}>
              <span className="cortex-auto-stage-mark" aria-hidden>
                {state === "done" ? <Check size={13} strokeWidth={3} /> : state === "active" ? <Loader2 size={13} className="cortex-spin" /> : null}
              </span>
              <span>{stage.label}</span>
              <span className="sr-only">{state === "done" ? "(feito)" : state === "active" ? "(agora)" : ""}</span>
            </li>
          );
        })}
      </ol>
      <Progress
        aria-label="Progresso da etapa atual"
        value={Math.round((progress?.fraction ?? 0) * 100)}
        className="cortex-auto-progress"
      />
      <p className="cortex-auto-hint">Deixe esta tela aberta até terminar. Vídeos de 20 minutos levam alguns minutos.</p>
      <Button variant="secondary" className="cortex-auto-secondary" onClick={() => useAutoEditStore.getState().cancel()}>
        Cancelar
      </Button>
    </div>
  );
}

function DoneView({ onReview }: { onReview?: () => void }) {
  const report = useAutoEditStore((s) => s.report);
  if (!report) return null;
  const lines: ReactNode[] = [
    report.pauses > 0 && plural(report.pauses, "pausa cortada", "pausas cortadas"),
    report.fillers > 0 && plural(report.fillers, "“éé” removido", "“éé” removidos"),
    report.badTakes > 0 && plural(report.badTakes, "take ruim tirado", "takes ruins tirados"),
    report.captions > 0 && plural(report.captions, "legenda", "legendas"),
    report.zooms > 0 && plural(report.zooms, "zoom", "zooms"),
    report.phrases > 0 && plural(report.phrases, "frase animada", "frases animadas"),
  ].filter(Boolean);
  return (
    <div className="cortex-auto-done">
      <p className="cortex-auto-title">
        Pronto: {formatDuration(report.durationBefore)} → {formatDuration(report.durationAfter)}
      </p>
      <ul className="cortex-auto-results">
        {lines.map((line, i) => (
          <li key={i}>
            <Check size={14} strokeWidth={3} aria-hidden />
            {line}
          </li>
        ))}
      </ul>
      {report.title && (
        <p className="cortex-auto-suggestion">
          Sugestão de título: <strong>{report.title}</strong>
        </p>
      )}
      {report.aiNote && <p className="cortex-auto-note">{report.aiNote}</p>}
      {report.aiCuts.length > 0 && <AiCutsReview cuts={report.aiCuts} />}
      <div className="cortex-auto-actions">
        <Button variant="secondary" className="cortex-auto-secondary" onClick={() => void useAutoEditStore.getState().undo()}>
          <Undo2 size={16} aria-hidden />
          Desfazer
        </Button>
        <Button
          className="cortex-auto-primary"
          onClick={() => {
            useAutoEditStore.getState().hideReport();
            onReview?.();
          }}
        >
          Ver na timeline
        </Button>
      </div>
    </div>
  );
}

/** What the AI took out, in her words, with a one-tap way back for each. */
function AiCutsReview({ cuts }: { cuts: NonNullable<ReturnType<typeof useAutoEditStore.getState>["report"]>["aiCuts"] }) {
  const restoring = useAutoEditStore((s) => s.restoring);
  return (
    <details className="cortex-auto-cuts">
      <summary>O que a IA tirou ({cuts.length})</summary>
      <p className="cortex-auto-hint">Se algum corte levou fala boa, toque em “Trazer de volta”.</p>
      <ul>
        {cuts.map((cut) => (
          <li key={cut.index}>
            <div>
              <span className="cortex-auto-cut-time">{clock(cut.at)} · {cut.seconds.toFixed(1)} s</span>
              <q>{cut.text}</q>
              {cut.reason && <small>{cut.reason}</small>}
            </div>
            <Button variant="secondary" disabled={restoring !== null} aria-busy={restoring === cut.index}
              onClick={() => void useAutoEditStore.getState().restoreCut(cut.index)}>
              {restoring === cut.index ? "Refazendo…" : "Trazer de volta"}
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

function ErrorView() {
  const error = useAutoEditStore((s) => s.error);
  return (
    <p className="cortex-auto-error" role="alert">
      {error}
    </p>
  );
}

function StyleEditor() {
  const style = useAutoEditStore((s) => s.style);
  const update = (patch: Partial<CortexStyle>) => useAutoEditStore.getState().setStyle({ ...style, ...patch });
  const notesId = useId();
  return (
    <div className="cortex-style">
      <fieldset>
        <legend>Ritmo dos cortes</legend>
        <ToggleGroup
          type="single"
          value={style.pace}
          onValueChange={(value) => value && update({ pace: value as CortexPace })}
          className="cortex-segment"
          aria-label="Ritmo dos cortes"
        >
          <ToggleGroupItem value="calmo">Calmo</ToggleGroupItem>
          <ToggleGroupItem value="normal">Normal</ToggleGroupItem>
          <ToggleGroupItem value="rapido">Rápido</ToggleGroupItem>
        </ToggleGroup>
      </fieldset>

      <ToggleRow label="Tirar “éé”, “ahn” e “hum”" checked={style.removeFillers} onChange={(v) => update({ removeFillers: v })} />
      <ToggleRow label="Tirar takes repetidos e erros" checked={style.removeBadTakes} onChange={(v) => update({ removeBadTakes: v })} />
      <ToggleRow label="Zoom nas partes fortes" checked={style.zooms} onChange={(v) => update({ zooms: v })} />
      <ToggleRow label="Frases animadas nos momentos fortes" checked={style.phrases} onChange={(v) => update({ phrases: v })} />

      {style.phrases && (
        <>
          <fieldset>
            <legend>Quantas frases</legend>
            <ToggleGroup
              type="single"
              value={style.phraseAmount}
              onValueChange={(value) => value && update({ phraseAmount: value as CortexPhraseAmount })}
              className="cortex-segment"
              aria-label="Quantas frases animadas"
            >
              <ToggleGroupItem value="poucas">Poucas</ToggleGroupItem>
              <ToggleGroupItem value="algumas">Algumas</ToggleGroupItem>
              <ToggleGroupItem value="muitas">Muitas</ToggleGroupItem>
            </ToggleGroup>
          </fieldset>
          <fieldset>
            <legend>Cor da letra cursiva e dos brilhos</legend>
            <div className="cortex-swatches">
              {PHRASE_ACCENTS.map(({ color, name }) => (
                <button
                  key={color}
                  type="button"
                  className="cortex-swatch"
                  style={{ background: color }}
                  aria-label={name}
                  aria-pressed={style.phraseAccent === color}
                  onClick={() => update({ phraseAccent: color })}
                />
              ))}
            </div>
          </fieldset>
        </>
      )}
      <ToggleRow label="Legendas" checked={style.captions} onChange={(v) => update({ captions: v })} />

      {style.captions && (
        <>
          <fieldset>
            <legend>Visual da legenda</legend>
            <ToggleGroup
              type="single"
              value={style.captionLook}
              onValueChange={(value) => value && update({ captionLook: value as CortexCaptionLook })}
              className="cortex-segment"
              aria-label="Visual da legenda"
            >
              <ToggleGroupItem value="destaque">Destaque</ToggleGroupItem>
              <ToggleGroupItem value="limpa">Limpa</ToggleGroupItem>
              <ToggleGroupItem value="caixa">Caixa</ToggleGroupItem>
            </ToggleGroup>
          </fieldset>
          <fieldset>
            <legend>Palavras por vez</legend>
            <ToggleGroup
              type="single"
              value={String(style.wordsPerCaption)}
              onValueChange={(value) => value && update({ wordsPerCaption: Number(value) })}
              className="cortex-segment"
              aria-label="Palavras na tela por vez"
            >
              {[2, 3, 4, 5].map((n) => (
                <ToggleGroupItem key={n} value={String(n)}>
                  {n}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </fieldset>
          <fieldset>
            <legend>Cor da palavra falada</legend>
            <div className="cortex-swatches">
              {HIGHLIGHTS.map(({ color, name }) => (
                <button
                  key={color}
                  type="button"
                  className="cortex-swatch"
                  style={{ background: color }}
                  aria-label={name}
                  aria-pressed={style.highlightColor === color}
                  onClick={() => update({ highlightColor: color })}
                />
              ))}
            </div>
          </fieldset>
          <ToggleRow label="Legenda em MAIÚSCULAS" checked={style.uppercase} onChange={(v) => update({ uppercase: v })} />
        </>
      )}

      <label className="cortex-notes" htmlFor={notesId}>
        Como você gosta dos seus vídeos
        <Textarea
          id={notesId}
          rows={3}
          value={style.notes}
          placeholder="Ex.: corto as piadas que não funcionaram, mantenho as risadas, zoom quando falo o preço."
          onChange={(event) => update({ notes: event.currentTarget.value })}
        />
      </label>
    </div>
  );
}

function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  const id = useId();
  return (
    <div className="cortex-toggle-row">
      <label htmlFor={id}>{label}</label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
