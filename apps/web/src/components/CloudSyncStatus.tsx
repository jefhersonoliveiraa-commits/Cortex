/**
 * Córtex: a small pill at the bottom of the screen while videos go to Google Drive, and when the
 * sync needs her (connect Drive, retry a failed upload, a project edited on the other device).
 */
import { useEffect, type ReactNode } from "react";
import { Cloud, CloudOff, LoaderCircle, X } from "lucide-react";
import { connectGoogleDrive } from "../services/cortex/sync/drive";
import { retryUploads, startCloudSync } from "../services/cortex/sync/cloud-sync";
import { useCloudSyncStore } from "../services/cortex/sync/sync-store";
import { toast } from "../stores/notification-store";

const pill =
  "pointer-events-auto flex max-w-[calc(100vw-32px)] items-center gap-2 rounded-full border border-white/10 bg-black/80 px-3 py-2 text-xs text-white shadow-lg backdrop-blur";

export function CloudSyncStatus() {
  const upload = useCloudSyncStore((state) => state.upload);
  const problem = useCloudSyncStore((state) => state.problem);
  const setProblem = useCloudSyncStore((state) => state.setProblem);

  useEffect(() => {
    startCloudSync();
    // Back from Google's consent screen.
    const url = new URL(window.location.href);
    const result = url.searchParams.get("google");
    if (!result) return;
    url.searchParams.delete("google");
    window.history.replaceState(null, "", url.toString());
    if (result === "ok") {
      toast.success("Google Drive conectado", "Os vídeos dos seus projetos vão para a pasta Córtex do seu Drive.");
      retryUploads();
    } else if (result !== "cancelado") {
      toast.error("Não deu para conectar o Google Drive", "Tente de novo. Se continuar, confira a configuração do Google.");
    }
  }, []);

  let content: ReactNode = null;
  if (upload) {
    const percent = upload.total ? Math.floor((upload.sent / upload.total) * 100) : 0;
    content = (
      <div className={pill} role="status">
        <LoaderCircle className="animate-spin" size={14} aria-hidden />
        <span className="truncate">
          Enviando {upload.count > 1 ? `vídeo ${upload.index} de ${upload.count}` : "vídeo"} para o Drive · {percent}%
        </span>
      </div>
    );
  } else if (problem?.kind === "needs-google") {
    content = (
      <div className={pill} role="status">
        <Cloud size={14} aria-hidden />
        <span className="truncate">Conecte o Google Drive para continuar este projeto em outro aparelho</span>
        <button type="button" className="font-semibold underline" onClick={connectGoogleDrive}>Conectar</button>
        <button type="button" aria-label="Fechar" onClick={() => setProblem(null)}><X size={14} /></button>
      </div>
    );
  } else if (problem?.kind === "upload-failed") {
    content = (
      <div className={pill} role="alert">
        <CloudOff size={14} aria-hidden />
        <span className="truncate">{problem.message}</span>
        <button type="button" className="font-semibold underline" onClick={() => retryUploads(problem.projectId)}>Tentar de novo</button>
        <button type="button" aria-label="Fechar" onClick={() => setProblem(null)}><X size={14} /></button>
      </div>
    );
  }
  if (!content) return null;
  return <div className="pointer-events-none fixed inset-x-0 bottom-20 z-[60] flex justify-center px-4">{content}</div>;
}
