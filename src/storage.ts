// indexeddb storage (projects, files, snapshots), falling back to localStorage
// on managed profiles that block idb. the fallback keeps only the last 5 snapshots.

import { openDB, type IDBPDatabase } from "idb";
import type { Files } from "./checker";

export interface Project {
  id: string;
  name: string;
  created: number;
  updated: number;
  lastExport?: number;
  lastNudge?: number;
}

export interface Snapshot {
  id: string;
  projectId: string;
  at: number;
  reason: string;
  files: Files;
}

interface Backend {
  kind: "indexeddb" | "localstorage";
  listProjects(): Promise<Project[]>;
  putProject(p: Project): Promise<void>;
  deleteProject(id: string): Promise<void>;
  getFiles(projectId: string): Promise<Files>;
  putFile(projectId: string, path: string, text: string): Promise<void>;
  deleteFile(projectId: string, path: string): Promise<void>;
  listSnapshots(projectId: string): Promise<Snapshot[]>;
  putSnapshot(s: Snapshot): Promise<void>;
}

const MAX_SNAPSHOTS_IDB = 60;
const MAX_SNAPSHOTS_LS = 5;

async function idbBackend(): Promise<Backend> {
  const db: IDBPDatabase = await openDB("visor", 1, {
    upgrade(db) {
      db.createObjectStore("projects", { keyPath: "id" });
      const files = db.createObjectStore("files", { keyPath: ["projectId", "path"] });
      files.createIndex("project", "projectId");
      const snaps = db.createObjectStore("snapshots", { keyPath: "id" });
      snaps.createIndex("project", "projectId");
    },
  });
  // make sure writes actually work (some profiles open fine but throw on write)
  await db.put("projects", { id: "__probe", name: "", created: 0, updated: 0 });
  await db.delete("projects", "__probe");
  return {
    kind: "indexeddb",
    listProjects: () => db.getAll("projects"),
    putProject: async (p) => void (await db.put("projects", p)),
    async deleteProject(id) {
      const tx = db.transaction(["projects", "files", "snapshots"], "readwrite");
      await tx.objectStore("projects").delete(id);
      for (const k of await tx.objectStore("files").index("project").getAllKeys(id)) await tx.objectStore("files").delete(k);
      for (const k of await tx.objectStore("snapshots").index("project").getAllKeys(id)) await tx.objectStore("snapshots").delete(k);
      await tx.done;
    },
    async getFiles(projectId) {
      const rows = await db.getAllFromIndex("files", "project", projectId);
      return Object.fromEntries(rows.map((r) => [r.path, r.text]));
    },
    putFile: async (projectId, path, text) => void (await db.put("files", { projectId, path, text })),
    deleteFile: async (projectId, path) => void (await db.delete("files", [projectId, path])),
    async listSnapshots(projectId) {
      const all: Snapshot[] = await db.getAllFromIndex("snapshots", "project", projectId);
      return all.sort((a, b) => b.at - a.at);
    },
    async putSnapshot(s) {
      await db.put("snapshots", s);
      const all: Snapshot[] = await db.getAllFromIndex("snapshots", "project", s.projectId);
      all.sort((a, b) => b.at - a.at);
      for (const old of all.slice(MAX_SNAPSHOTS_IDB)) await db.delete("snapshots", old.id);
    },
  };
}

function lsBackend(ls: Pick<Storage, "getItem" | "setItem" | "removeItem"> = localStorage): Backend {
  const K = "visor:";
  const get = <T>(k: string, d: T): T => {
    try {
      const v = ls.getItem(K + k);
      return v ? JSON.parse(v) : d;
    } catch {
      return d;
    }
  };
  const set = (k: string, v: unknown) => ls.setItem(K + k, JSON.stringify(v));
  return {
    kind: "localstorage",
    listProjects: async () => get<Project[]>("projects", []),
    async putProject(p) {
      set("projects", [...get<Project[]>("projects", []).filter((x) => x.id !== p.id), p]);
    },
    async deleteProject(id) {
      set("projects", get<Project[]>("projects", []).filter((x) => x.id !== id));
      ls.removeItem(K + "files:" + id);
      ls.removeItem(K + "snaps:" + id);
    },
    getFiles: async (id) => get<Files>("files:" + id, {}),
    async putFile(id, path, text) {
      set("files:" + id, { ...get<Files>("files:" + id, {}), [path]: text });
    },
    async deleteFile(id, path) {
      const f = get<Files>("files:" + id, {});
      delete f[path];
      set("files:" + id, f);
    },
    listSnapshots: async (id) => get<Snapshot[]>("snaps:" + id, []).sort((a, b) => b.at - a.at),
    async putSnapshot(s) {
      const all = [s, ...get<Snapshot[]>("snaps:" + s.projectId, [])].sort((a, b) => b.at - a.at).slice(0, MAX_SNAPSHOTS_LS);
      try {
        set("snaps:" + s.projectId, all);
      } catch {
        set("snaps:" + s.projectId, all.slice(0, 1)); // quota: keep just the newest
      }
    },
  };
}

/** a storage that needs nothing at all, for when both are blocked. work is lost on refresh. */
function memoryBackend(): Backend {
  const mem = new Map<string, string>();
  return lsBackend({
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, v),
    removeItem: (k) => void mem.delete(k),
  });
}

export let store: Backend;
export let storageWarning: string | null = null;

export async function initStorage(): Promise<Backend> {
  try {
    if (!("indexedDB" in globalThis)) throw new Error("no idb");
    store = await idbBackend();
  } catch {
    try {
      localStorage.setItem("visor:probe", "1");
      localStorage.removeItem("visor:probe");
      store = lsBackend();
      storageWarning = "this browser blocks the big storage, so saving uses a smaller backup spot and only keeps 5 snapshots.";
    } catch {
      store = memoryBackend();
      storageWarning = "this browser won't let sites save anything! download your project before you close the tab.";
    }
  }
  return store;
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
