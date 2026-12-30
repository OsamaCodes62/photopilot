// mobile/src/persistence/projectFiles.ts
//
// One module owns every write. See plan/04-data-model.md §5 for the on-disk
// layout this implements, and §5.3 for why originals are guaranteed
// immutable — five independent layers; this file is layer 4 (API level).
//
// <Paths.document>/photopilot/
// ├── index.json                          mirror of the AsyncStorage index
// └── projects/<Project.id>/
//     ├── project.json                    the whole Project document
//     ├── project.json.tmp                write target; renamed on success only
//     ├── original.<ext>                  versions[0] — write-once, outside versions/
//     ├── versions/<versionId>.<ext>      immutable, create-only
//     ├── derived/<id>.thumb.jpg          192px, <id>.card.jpg 640px
//     └── exports/                        transient — safe to delete at any time
//
// Copies the expo-file-system v19 idioms verbatim from
// src/storage/imageStorage.ts (new Directory/File, .exists/.create()/.copy()/
// .write()/.text()) — that shape is correct and SDK-current. Deliberately does
// NOT import src/processing/skiaResize — that import makes the storage layer
// un-loadable without a Skia runtime, which blocks unit-testing persistence in
// the one place bugs are unrecoverable. Dimensions are passed in by the
// caller, which already has them from the version it just created.
import { Directory, File, Paths } from 'expo-file-system';
import type { Project } from '../domain/types';

const ROOT_DIR_NAME = 'photopilot';
const PROJECTS_DIR_NAME = 'projects';

export function photopilotRoot(): Directory {
  return new Directory(Paths.document, ROOT_DIR_NAME);
}

export function projectsDir(): Directory {
  return new Directory(photopilotRoot(), PROJECTS_DIR_NAME);
}

export function projectDir(projectId: string): Directory {
  return new Directory(projectsDir(), projectId);
}

function ensureDir(dir: Directory): void {
  if (!dir.exists) dir.create({ intermediates: true });
}

export function ensureProjectDirs(projectId: string): {
  root: Directory;
  versions: Directory;
  derived: Directory;
  exports: Directory;
} {
  ensureDir(photopilotRoot());
  ensureDir(projectsDir());
  const root = projectDir(projectId);
  ensureDir(root);
  const versions = new Directory(root, 'versions');
  const derived = new Directory(root, 'derived');
  const exportsDir = new Directory(root, 'exports');
  ensureDir(versions);
  ensureDir(derived);
  ensureDir(exportsDir);
  return { root, versions, derived, exports: exportsDir };
}

/** Paths in project.json are RELATIVE to the project directory. Never
 *  absolute — iOS rewrites the app container UUID on update and restore, so a
 *  stored file:///var/mobile/... is dead after the next App Store update. */
export function resolveProjectPath(projectId: string, relativePath: string): string {
  return new File(projectDir(projectId), relativePath).uri;
}

/** Copies the picker's source file into the project root as the immutable
 *  original — outside versions/, so no loop that enumerates versions/
 *  (including GC) can ever reach it. Returns the RELATIVE path to store on
 *  ImageVersion.path. */
export function writeOriginal(projectId: string, sourceUri: string, ext: string): string {
  const { root } = ensureProjectDirs(projectId);
  const relativePath = `original.${ext}`;
  const dest = new File(root, relativePath);
  if (dest.exists) {
    throw new Error(`project ${projectId} already has an original — the original is write-once`);
  }
  const source = new File(sourceUri);
  source.copy(dest);
  return relativePath;
}

/** Create-only. There is deliberately no overwriteVersion, no
 *  updateVersionBytes, and no function that takes a version id and a new
 *  buffer — versions are immutable by construction, not by convention. */
export function writeVersionBytes(projectId: string, versionId: string, bytes: Uint8Array, ext: string): string {
  const { versions } = ensureProjectDirs(projectId);
  const relativePath = `versions/${versionId}.${ext}`;
  const file = new File(versions, `${versionId}.${ext}`);
  if (file.exists) {
    throw new Error(`version ${versionId} already exists — versions are immutable`);
  }
  file.create();
  file.write(bytes);
  return relativePath;
}

/** Copies an already-materialised local file (e.g. the mock provider's Skia
 *  output) into versions/ under the create-only guard above. */
export function writeVersionFile(projectId: string, versionId: string, sourceUri: string, ext: string): string {
  const { versions } = ensureProjectDirs(projectId);
  const relativePath = `versions/${versionId}.${ext}`;
  const dest = new File(versions, `${versionId}.${ext}`);
  if (dest.exists) {
    throw new Error(`version ${versionId} already exists — versions are immutable`);
  }
  const source = new File(sourceUri);
  source.copy(dest);
  return relativePath;
}

export function writeDerivative(projectId: string, versionId: string, kind: 'thumb' | 'card' | 'stage', sourceUri: string): string {
  const { derived } = ensureProjectDirs(projectId);
  const relativePath = `derived/${versionId}.${kind}.jpg`;
  const dest = new File(derived, `${versionId}.${kind}.jpg`);
  if (dest.exists) dest.delete(); // derivatives are regenerable, not immutable
  const source = new File(sourceUri);
  source.copy(dest);
  return relativePath;
}

/** Write project.json.tmp, then move over project.json. Never partial-write
 *  the live file. */
export function writeProjectDocument(project: Project): void {
  const { root } = ensureProjectDirs(project.id);
  const tmp = new File(root, 'project.json.tmp');
  const live = new File(root, 'project.json');
  if (tmp.exists) tmp.delete();
  tmp.create();
  tmp.write(JSON.stringify(project));
  if (live.exists) live.delete();
  tmp.move(live);
}

export async function readProjectDocument(projectId: string): Promise<Project | null> {
  const live = new File(projectDir(projectId), 'project.json');
  if (!live.exists) return null;
  try {
    return JSON.parse(await live.text()) as Project;
  } catch {
    return null;
  }
}

/** Deletes the whole project directory. Irreversible and destroys user
 *  photographs — reachable only from an explicit, confirmed user action. */
export function deleteProjectFiles(projectId: string): void {
  const dir = projectDir(projectId);
  if (dir.exists) dir.delete();
}

/** Every version file with prunedAt set, plus its derivatives. Index 0 (the
 *  original) can never be pruned — see Step 13 — so this never touches
 *  original.<ext>. */
export function gcPrunedVersionFiles(project: Project): void {
  const { versions, derived } = ensureProjectDirs(project.id);
  for (const v of project.versions) {
    if (v.prunedAt === null || v.kind === 'original') continue;
    const versionFile = new File(versions, v.path.replace(/^versions\//, ''));
    if (versionFile.exists) versionFile.delete();
    const thumbFile = new File(derived, v.thumbPath.replace(/^derived\//, ''));
    if (thumbFile.exists) thumbFile.delete();
    const cardFile = new File(derived, v.cardPath.replace(/^derived\//, ''));
    if (cardFile.exists) cardFile.delete();
    if (v.stagePath) {
      const stageFile = new File(derived, v.stagePath.replace(/^derived\//, ''));
      if (stageFile.exists) stageFile.delete();
    }
  }
}
