// mobile/src/persistence/projectIndex.ts
//
// AsyncStorage holds only a small, bounded, frequently-read index — never the
// image bytes or the full Project document. See plan/04-data-model.md §6.
//
// This fixes three real PhotoLab problems: saveRecipe writes the same JSON
// twice (to a file AND AsyncStorage) with loadRecipe reading AsyncStorage
// first and returning early — a permanently shadowed second copy with a
// silent precedence rule; the whole gallery is one AsyncStorage value, which
// on Android is SQLite-backed with a ~2MB per-row ceiling; and deleteImage
// never looks at workingUri, so every processed intermediate leaks
// permanently. Here: one source of truth (the filesystem), the index is a
// cache, and it is rebuildable from project.json files at any time.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory } from 'expo-file-system';
import type { Project, ProjectIndex, ProjectSummary } from '../domain/types';
import { SCHEMA_VERSION } from '../domain/types';
import { editCount as computeEditCount } from '../domain/selectors';
import { projectsDir, readProjectDocument } from './projectFiles';

const INDEX_KEY = '@photopilot/index/v1';

/** An empty index is usually just "no projects yet", but it is also what a
 *  lost or truncated write looks like — so it is checked against the disk
 *  once per launch, not on every read. Every Projects focus, photo-picker
 *  open and summary upsert reads the index, and each used to rescan the
 *  project folders and rewrite it when there were none. */
let emptyVerified = false;

function emptyIndex(): ProjectIndex {
  return { schemaVersion: SCHEMA_VERSION, updatedAt: Date.now(), projects: [] };
}

export async function readIndex(): Promise<ProjectIndex> {
  try {
    const raw = await AsyncStorage.getItem(INDEX_KEY);
    if (!raw) return rebuildIndex();
    const parsed = JSON.parse(raw) as ProjectIndex;
    if (!parsed.projects) return rebuildIndex();
    if (parsed.projects.length === 0 && !emptyVerified) {
      emptyVerified = true;
      return rebuildIndex();
    }
    return parsed;
  } catch {
    return rebuildIndex();
  }
}

export async function writeIndex(index: ProjectIndex): Promise<void> {
  await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(index));
}

/** Every field in a ProjectSummary is derivable from that project's
 *  project.json. If they ever disagree, project.json wins. */
export function summarize(project: Project): ProjectSummary {
  const active = project.versions[project.activeVersionIndex] ?? project.versions[0];
  const bytesOnDisk = project.versions.reduce((sum, v) => sum + (v.prunedAt === null ? v.byteSize : 0), 0);
  return {
    id: project.id,
    title: project.title,
    dir: `projects/${project.id}`,
    coverVersionId: active.id,
    coverCardPath: active.cardPath,
    editCount: computeEditCount(project),
    bytesOnDisk,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

export async function upsertSummary(project: Project): Promise<void> {
  const index = await readIndex();
  const summary = summarize(project);
  const others = index.projects.filter((p) => p.id !== project.id);
  const projects = [summary, ...others].sort((a, b) => b.updatedAt - a.updatedAt);
  await writeIndex({ schemaVersion: SCHEMA_VERSION, updatedAt: Date.now(), projects });
}

export async function removeSummary(projectId: string): Promise<void> {
  const index = await readIndex();
  const projects = index.projects.filter((p) => p.id !== projectId);
  await writeIndex({ schemaVersion: SCHEMA_VERSION, updatedAt: Date.now(), projects });
}

/** The difference between a corrupt index being a nuisance and being data
 *  loss. Enumerates projects/*\/project.json directly — does not trust
 *  AsyncStorage at all. */
export async function rebuildIndex(): Promise<ProjectIndex> {
  const dir = projectsDir();
  const projects: ProjectSummary[] = [];
  if (dir.exists) {
    for (const entry of dir.list()) {
      if (!(entry instanceof Directory)) continue;
      const project = await readProjectDocument(entry.name);
      if (project) projects.push(summarize(project));
    }
  }
  projects.sort((a, b) => b.updatedAt - a.updatedAt);
  const index: ProjectIndex = { schemaVersion: SCHEMA_VERSION, updatedAt: Date.now(), projects };
  await writeIndex(index);
  return index;
}
