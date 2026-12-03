import type { JSX } from "react";
import { Button, Collapsible, CollapsibleTrigger, CollapsibleContent } from "@openreel/ui";
import { ChevronRight } from "lucide-react";
import { CircleAlert, X } from "@/icons/lucide-compat";

type ChatErrorAction = "ai-editor" | "new-chat" | null;

interface ChatErrorPresentation {
  readonly title: string;
  readonly message: string;
  readonly action: ChatErrorAction;
  readonly actionLabel?: string;
  readonly details?: string;
}

function messageFromPayload(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value !== "object" || value === null) return null;
  const payload = value as Record<string, unknown>;
  return (
    messageFromPayload(payload.message) ??
    messageFromPayload(payload.detail) ??
    messageFromPayload(payload.error)
  );
}

function extractUpstreamMessage(raw: string): string | null {
  const jsonStart = raw.indexOf("{");
  if (jsonStart < 0) return null;
  try {
    return messageFromPayload(JSON.parse(raw.slice(jsonStart)));
  } catch {
    return null;
  }
}

function formatChatError(rawError: string): ChatErrorPresentation {
  const raw = rawError.trim() || "O pedido para a IA falhou.";
  const upstream = extractUpstreamMessage(raw);
  const status = Number(raw.match(/\b([45]\d{2})\b/)?.[1] ?? 0);
  const searchable = `${raw} ${upstream ?? ""}`.toLowerCase();
  const details = upstream && upstream !== raw ? raw : undefined;

  if (
    status === 401 ||
    status === 403 ||
    /unauthori[sz]ed|forbidden|invalid api key|authentication|incorrect api key/.test(
      searchable,
    )
  ) {
    return {
      title: "A IA recusou o acesso",
      message:
        upstream ??
        "A IA recusou a chave de acesso. Feche e abra o site de novo; se continuar, a chave do Gemini no Cloudflare precisa ser conferida.",
      action: "ai-editor",
      actionLabel: "Configurações da IA",
      details,
    };
  }

  if (status === 429 || /rate limit|too many requests|quota/.test(searchable)) {
    return {
      title: "A IA está ocupada",
      message:
        upstream ??
        "Muitos pedidos seguidos ou a cota grátis acabou por agora. Espere um minuto e tente de novo.",
      action: null,
      details,
    };
  }

  if (
    /cors|failed to fetch|network error|could not reach|could not be reached|connection refused|load failed|conexão|demorou/.test(
      searchable,
    )
  ) {
    return {
      title: "A conexão com a IA caiu",
      message:
        "Isso costuma acontecer com internet instável ou quando o pedido é grande. Tente de novo; se repetir, peça uma coisa de cada vez.",
      action: null,
      details: raw,
    };
  }

  if (
    /context length|context window|maximum context|prompt is too long|token limit/.test(
      searchable,
    )
  ) {
    return {
      title: "A conversa ficou longa demais",
      message:
        upstream ??
        "A IA não consegue ler a conversa inteira. Comece uma conversa nova e continue por lá.",
      action: "new-chat",
      actionLabel: "Nova conversa",
      details,
    };
  }

  if (
    status === 404 ||
    /model.+not found|unknown model|does not exist/.test(searchable)
  ) {
    return {
      title: "Serviço da IA não encontrado",
      message:
        upstream ??
        "O serviço da IA não respondeu nesse endereço. Atualize a página e tente de novo.",
      action: "ai-editor",
      actionLabel: "Configurações da IA",
      details,
    };
  }

  if (
    /api format|model id|base url|api key|compatible api|endpoint url|secure storage|unlock/.test(
      searchable,
    )
  ) {
    return {
      title: "A IA precisa ser configurada",
      message: upstream ?? raw,
      action: "ai-editor",
      actionLabel: "Configurações da IA",
      details,
    };
  }

  // Córtex: the agent loop's own failures are in English; she only reads Portuguese.
  if (/response was truncated|token budget reached/.test(searchable)) {
    return {
      title: "A resposta da IA ficou longa demais",
      message:
        "A IA tentou responder tudo de uma vez e foi cortada no meio, então nada foi alterado. Peça uma parte do vídeo por vez (ex.: \"confere os cortes dos primeiros 5 minutos\").",
      action: null,
      details: raw,
    };
  }
  if (/pending changes were discarded/.test(searchable)) {
    return {
      title: "A IA não conseguiu terminar",
      message: "Uma das edições da IA deu erro e ela não conseguiu corrigir, então nada foi alterado no vídeo. Tente de novo, pedindo uma coisa de cada vez.",
      action: null,
      details: raw,
    };
  }

  return {
    title: "A IA não conseguiu terminar",
    message: upstream ?? raw,
    action: null,
    details,
  };
}

export function ChatErrorCard({
  error,
  onDismiss,
  onOpenSettings,
  onNewChat,
}: {
  readonly error: string;
  readonly onDismiss: () => void;
  readonly onOpenSettings: (tab: "ai-editor") => void;
  readonly onNewChat: () => void;
}): JSX.Element {
  const presentation = formatChatError(error);

  return (
    <div
      role="alert"
      className="workspace-chat-error rounded-xl border border-status-error/35 bg-bg-1 p-3 shadow-sm"
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-status-error/10 text-status-error">
          <CircleAlert size={15} aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-semibold text-fg">
            {presentation.title}
          </div>
          <div className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-fg-2">
            {presentation.message}
          </div>
        </div>
        <Button
          type="button"
          aria-label="Fechar aviso"
          title="Fechar aviso"
          size="icon-sm"
          variant="ghost"
          onClick={onDismiss}
          className="-mr-1 -mt-1 h-7 w-7 shrink-0 p-0 text-fg-muted transition-colors hover:text-fg"
        ><X size={13} aria-hidden /></Button>
      </div>

      {presentation.details && (
        <Collapsible className="mt-2 rounded-lg bg-bg-2/70 px-2.5 py-2">
          <CollapsibleTrigger asChild><Button type="button" variant="ghost" size="sm" className="group flex h-auto w-full select-none items-center justify-between gap-2 whitespace-normal p-0 text-left text-[10px] font-medium leading-[inherit] text-fg-muted hover:bg-transparent hover:text-fg-2 [&_svg]:size-3">
            <span className="min-w-0">Technical details</span><ChevronRight size={12} aria-hidden className="shrink-0 transition-transform group-data-[state=open]:rotate-90" />
          </Button></CollapsibleTrigger>
          <CollapsibleContent><pre className="mt-2 max-h-28 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-fg-muted">
            {presentation.details}
          </pre></CollapsibleContent>
        </Collapsible>
      )}

      {presentation.action && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => {
            const action = presentation.action;
            if (action === "new-chat") onNewChat();
            else if (action) onOpenSettings(action);
          }}
          className="mt-2.5 h-7 w-full rounded-[7px] border border-border bg-bg-2 px-2.5 text-[12px] font-semibold text-fg-2 hover:bg-bg-3 hover:text-fg"
        >{presentation.actionLabel ?? "Fix issue"}</Button>
      )}
    </div>
  );
}
