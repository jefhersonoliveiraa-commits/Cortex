import { create } from "zustand";

export interface UploadProgress {
  projectId: string;
  name: string;
  index: number;
  count: number;
  sent: number;
  total: number;
}

export type SyncProblem =
  | { kind: "needs-google"; projectId: string; pending: number }
  | { kind: "upload-failed"; projectId: string; message: string }
  | { kind: "conflict"; projectId: string; name: string };

interface CloudSyncState {
  upload: UploadProgress | null;
  problem: SyncProblem | null;
  /** Projects whose edit reached the cloud, and when (local clock). */
  syncedAt: Record<string, number>;
  setUpload: (upload: UploadProgress | null) => void;
  setProblem: (problem: SyncProblem | null) => void;
  markSynced: (projectId: string) => void;
}

export const useCloudSyncStore = create<CloudSyncState>((set) => ({
  upload: null,
  problem: null,
  syncedAt: {},
  setUpload: (upload) => set({ upload }),
  setProblem: (problem) => set({ problem }),
  markSynced: (projectId) => set((state) => ({ syncedAt: { ...state.syncedAt, [projectId]: Date.now() } })),
}));
