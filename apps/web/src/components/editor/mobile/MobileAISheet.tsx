import { useEffect, useId, useRef, useState, type CSSProperties, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { Button, Dialog, DialogContent, DialogTitle, ScrollArea, Textarea } from "@openreel/ui";
import { Square, ArrowUp } from "lucide-react";
import { useProjectStore } from "../../../stores/project-store";
import { useChatStore } from "../../../stores/chat-store";
import { useVoiceEdit } from "../../../hooks/useVoiceEdit";
import { MobileEditorIcon } from "./MobileEditorIcon";
import "./mobile-tools.css";
import "./mobile-ai.css";

export function MobileAISheet({ open, onOpenChange, provider, auxiliary, children, draft, onDraftChange, activity, error, pendingConfirm }: {
  open: boolean; onOpenChange: (open: boolean) => void; provider: ReactNode; auxiliary: ReactNode; children: ReactNode;
  draft: string; onDraftChange: Dispatch<SetStateAction<string>>; activity: unknown; error: unknown; pendingConfirm: unknown;
}) {
  const contentRef = useRef<HTMLDivElement>(null), scrollRef = useRef<HTMLDivElement>(null);
  const [sheetTop, setSheetTop] = useState(() => 58 + Math.round(window.innerWidth * 9 / 16));
  useEffect(() => {
    const resize = () => setSheetTop(58 + Math.round(window.innerWidth * 9 / 16));
    window.addEventListener("resize", resize); return () => window.removeEventListener("resize", resize);
  }, []);
  useEffect(() => {
    const viewport = scrollRef.current?.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]");
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [open, activity, error, pendingConfirm]);
  const android = /Android/i.test(navigator.userAgent);
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent ref={contentRef} hideCloseButton aria-describedby={undefined} className="mobile-editor-sheet mobile-ai-sheet"
      overlayClassName="mobile-ai-scrim" data-platform={android ? "android" : "ios"}
      style={{ "--mobile-sheet-top": `min(${sheetTop}px, calc(100dvh - 320px))` } as CSSProperties}
      onOpenAutoFocus={event => { event.preventDefault(); contentRef.current?.focus({ preventScroll: true }); }}>
      <div className="mobile-sheet-grabber" aria-hidden><span/></div>
      <div className="mobile-sheet-heading"><DialogTitle>Córtex IA</DialogTitle><Button variant="ghost" aria-label="Fechar Córtex IA" onClick={() => onOpenChange(false)}>{android ? <MobileEditorIcon name="close" size={20}/> : "Fechar"}</Button></div>
      <ScrollArea ref={scrollRef} className="mobile-sheet-scroll"><div className="mobile-ai-content">
        {provider}{auxiliary}<div role="log" aria-label="Conversa com a IA e resultados das edições" aria-live="polite" className="mobile-ai-conversation">{children}</div>
        <MobileAIComposer draft={draft} onDraftChange={onDraftChange} open={open}/>
      </div></ScrollArea>
    </DialogContent>
  </Dialog>;
}

function MobileAIComposer({ draft, onDraftChange, open }: { draft: string; onDraftChange: Dispatch<SetStateAction<string>>; open: boolean }) {
  const status = useChatStore(s => s.status), send = useChatStore(s => s.send), stop = useChatStore(s => s.stop);
  const busy = status === "running" || status === "awaiting_confirm";
  // Starters help an empty chat; once she is talking to the AI they just push the reply up.
  const hasConversation = useChatStore(s => s.messages.length > 0);
  const vertical = useProjectStore(s => s.project.settings.height > s.project.settings.width);
  const suggestions = [vertical ? "Coloca legenda no vídeo todo" : "Deixa o vídeo vertical", "Aumenta o volume da voz", "Coloca um título no começo", "Corta os 3 primeiros segundos"];
  const voice = useVoiceEdit(open && !busy, text => onDraftChange(current => `${current.trimEnd()} ${text}`.trimStart()));
  const voiceHint = useId();
  const submit = () => {
    const text = draft.trim();
    if (!text || busy) return;
    const before = useChatStore.getState().messages.length;
    onDraftChange("");
    // send() awaits its runtime before adding the message, so only judge it once it settles:
    // a guard that refused the request (no project, busy) gives the text back to edit.
    void send(text).finally(() => {
      if (useChatStore.getState().messages.length === before) onDraftChange(current => current || text);
    });
  };
  return <div className="mobile-ai-composer">
    {!hasConversation && <div className="mobile-ai-suggestions">{suggestions.map(text => <Button key={text} variant="secondary" disabled={busy} onClick={() => onDraftChange(text)}>{text}</Button>)}</div>}
    <div className="mobile-ai-input">
      <Textarea aria-label="Peça uma edição" placeholder="Peça uma edição…" value={draft} rows={1} onChange={event => onDraftChange(event.currentTarget.value)}
        onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } }}/>
      <Button variant="ghost" className="mobile-ai-mic" aria-label={voice.listening ? "Parar de ouvir" : "Falar o pedido"} aria-pressed={voice.listening}
        aria-describedby={voiceHint} disabled={busy || !voice.supported} onClick={voice.toggle}><MobileEditorIcon name="mic" size={17}/></Button>
      <Button className="mobile-ai-send" aria-label={busy ? "Parar a edição da IA" : "Enviar"} disabled={!busy && !draft.trim()} onClick={busy ? stop : submit}>{busy ? <Square size={14} className="fill-current"/> : <ArrowUp size={17} strokeWidth={2.2}/>}</Button>
    </div>
    <span id={voiceHint} className="sr-only">{voice.supported ? "Usa o reconhecimento de voz do navegador. Confira o texto antes de enviar." : "Este navegador não aceita ditado. Digite o pedido."}</span>
    {(voice.listening || voice.error) && <p role={voice.error ? "alert" : "status"} className="mobile-ai-voice-status">{voice.error || "Ouvindo…"}</p>}
  </div>;
}
