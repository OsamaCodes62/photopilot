// mobile/src/app/projectActions.ts
//
// What a project's options sheet (screens/ProjectOptionsSheet.tsx) can do to
// a whole project, in one place: rename it, and delete it. Both keep the
// three copies of a project in step — its project.json, its row in the
// Projects index, and, if it happens to be open, the editor's in-memory copy.
import { deleteRemoteProject } from '../ai/projectDeletion';
import { deleteProjectFiles, readProjectDocument, writeProjectDocument } from '../persistence/projectFiles';
import { removeSummary, upsertSummary } from '../persistence/projectIndex';
import { useProjectStore } from '../state/projectStore';

export const UNTITLED = 'Untitled';
export const TITLE_MAX = 60;

export function cleanTitle(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX).trim() || UNTITLED;
}

export async function renameProject(projectId: string, rawTitle: string): Promise<void> {
  const project = await readProjectDocument(projectId);
  if (!project) throw new Error('This project could not be found.');
  const title = cleanTitle(rawTitle);
  if (title === project.title) return;
  const renamed = { ...project, title };
  writeProjectDocument(renamed);
  await upsertSummary(renamed);
  const open = useProjectStore.getState().current;
  if (open?.id === projectId) useProjectStore.setState({ current: { ...open, title } });
}

/** Server first, then the device — so a failed server delete leaves
 *  everything in place for a retry, rather than freeing the phone's copy
 *  while the account's survives. Throws only for that server failure. */
export async function deleteProject(projectId: string): Promise<void> {
  const project = await readProjectDocument(projectId);
  await deleteRemoteProject(project?.remoteId ?? null);
  // The editor must not keep a project whose files are gone open in memory,
  // ready to be written back by its next save.
  if (useProjectStore.getState().current?.id === projectId) useProjectStore.getState().closeProject();
  deleteProjectFiles(projectId);
  await removeSummary(projectId);
}
