/**
 * Córtex: "Continuar de outro aparelho" on the home screens (phone and computer).
 *
 * Lists the projects saved in the cloud that this device does not have yet, or that changed on the
 * other device since this one last synced, and brings them here with their videos. When Google Drive
 * is not connected yet, shows the one-time connect button instead.
 */
import { useEffect, useState } from "react";
import { Button } from "@openreel/ui";
import { CloudDownload, LoaderCircle } from "lucide-react";
import { checkForRecovery } from "../../services/auto-save";
import { connectGoogleDrive, driveStatus, type DriveStatus } from "../../services/cortex/sync/drive";
import {
  listCloudProjects,
  pullProject,
  syncedVersion,
  type CloudProject,
  type PullProgress,
} from "../../services/cortex/sync/cloud-sync";
import { saveCurrentProjectForReplacement } from "../../services/project-replacement";
import { useProjectStore } from "../../stores/project-store";
import { useUIStore } from "../../stores/ui-store";
import { toast } from "../../stores/notification-store";
import { useRouter } from "../../hooks/use-router";

const gb = (bytes: number) =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1).replace(".", ",")} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;

function when(timestamp: number): string {
  const elapsed = Math.max(0, Date.now() - timestamp);
  if (elapsed < 60_000) return "agora";
  if (elapsed < 3_600_000) return `há ${Math.floor(elapsed / 60_000)} min`;
  if (elapsed < 86_400_000) return `há ${Math.floor(elapsed / 3_600_000)} h`;
  return new Date(timestamp).toLocaleDateString("pt-BR", { day: "numeric", month: "short" });
}

function progressLabel(progress: PullProgress | null): string {
  if (!progress || progress.phase === "edit") return "Baixando a edição…";
  const percent = progress.total ? Math.floor((progress.received / progress.total) * 100) : 0;
  return `Baixando vídeo ${progress.index} de ${progress.count} · ${percent}%`;
}

export function CloudProjects({ variant = "mobile" }: { variant?: "mobile" | "desktop" }) {
  const [projects, setProjects] = useState<CloudProject[] | null>(null);
  const [drive, setDrive] = useState<DriveStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<PullProgress | null>(null);
  const { navigate } = useRouter();

  useEffect(() => {
    let active = true;
    void (async () => {
      const [cloud, status, saves] = await Promise.all([listCloudProjects(), driveStatus(), checkForRecovery().catch(() => [])]);
      if (!active) return;
      setDrive(status);
      if (!cloud) return setProjects(null);
      const local = new Set(saves.map((save) => save.projectId));
      // Here already and unchanged elsewhere: it shows in Rascunhos as usual.
      setProjects(cloud.filter((project) => !local.has(project.id) || project.updatedAt > syncedVersion(project.id)));
    })();
    return () => {
      active = false;
    };
  }, []);

  const open = async (project: CloudProject) => {
    if (busy) return;
    setBusy(project.id);
    setProgress(null);
    try {
      if (useProjectStore.getState().hasOpenProject) await saveCurrentProjectForReplacement(useProjectStore.getState().project.id);
      const saveId = await pullProject(project.id, setProgress);
      if (await useProjectStore.getState().recoverFromAutoSave(saveId)) {
        useUIStore.getState().setPanelVisible("agentChat", false);
        navigate("editor");
      } else {
        toast.error("Não deu para abrir o projeto", "Ele foi baixado e aparece em Rascunhos. Tente abrir por lá.");
      }
    } catch (error) {
      toast.error("Não deu para trazer o projeto", error instanceof Error ? error.message : "Tente de novo.");
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  // Sync is not set up on this site (or offline): nothing to show.
  if (!drive?.configured && !projects?.length) return null;

  const card =
    variant === "mobile"
      ? "rounded-2xl border border-white/10 bg-white/5 p-4"
      : "rounded-xl border border-border bg-background-secondary p-4";

  return (
    <section className={`${card} flex flex-col gap-3`} aria-label="Continuar de outro aparelho">
      <div className="flex items-center gap-2">
        <CloudDownload size={18} aria-hidden />
        <h2 className="text-sm font-semibold">Continuar de outro aparelho</h2>
      </div>

      {drive?.configured && !drive.connected && (
        <div className="flex flex-col gap-2 text-sm">
          <p className="opacity-80">
            Conecte o Google Drive uma vez para os vídeos irem junto com a edição. Eles ficam numa pasta "Córtex" no seu Drive.
          </p>
          <Button onClick={connectGoogleDrive}>Conectar Google Drive</Button>
        </div>
      )}

      {projects && projects.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {projects.slice(0, 6).map((project) => (
            <li key={project.id} className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <strong className="block truncate text-sm">{project.name}</strong>
                <small className="block text-xs opacity-70">
                  {busy === project.id
                    ? progressLabel(progress)
                    : `Editado no ${project.device ?? "outro aparelho"} ${when(project.updatedAt)}${project.videos ? ` · ${project.videos} ${project.videos === 1 ? "vídeo" : "vídeos"}, ${gb(project.videoBytes)}` : ""}${project.pendingVideos ? " · enviando vídeos…" : ""}`}
                </small>
                {busy === project.id && progress?.phase === "video" && progress.total > 0 && (
                  <div className="mt-1 h-1 overflow-hidden rounded bg-white/10" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor((progress.received / progress.total) * 100)}>
                    <div className="h-full bg-primary" style={{ width: `${(progress.received / progress.total) * 100}%` }} />
                  </div>
                )}
              </div>
              <Button size="sm" disabled={busy !== null} onClick={() => void open(project)}>
                {busy === project.id ? <LoaderCircle className="animate-spin" size={16} aria-label="Baixando" /> : "Continuar aqui"}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        drive?.connected && <p className="text-xs opacity-70">Tudo em dia. Os projetos editados em outro aparelho aparecem aqui.</p>
      )}
    </section>
  );
}
