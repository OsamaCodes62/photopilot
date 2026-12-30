// mobile/src/features/template-editor/templateProject.ts
//
// Shared by Template upload and the guided editor: turning the session's
// photo into a project (once — see state/templateSessionStore.ts), and
// picking the quality a template's quoted cost pays for.
import { EDIT_CREDIT_COST } from '../../commerce/pricing';
import { createProjectFromImport } from '../../domain/createProject';
import type { Project } from '../../domain/types';
import { readProjectDocument } from '../../persistence/projectFiles';
import { useProjectStore } from '../../state/projectStore';
import { useTemplateSessionStore } from '../../state/templateSessionStore';
import type { TemplatePhoto } from '../../state/templateSessionStore';
import type { GenerationQuality } from '../../app/routes';

/** The server prices an edit by its quality, not by the template, so the
 *  template's quoted cost is honoured by asking for the quality that costs
 *  that much. A 20-credit template is the 4K path; anything cheaper is
 *  standard. */
export function qualityForCost(creditCost: number): GenerationQuality {
  return creditCost >= EDIT_CREDIT_COST.high ? 'high' : 'standard';
}

/** Makes (or reuses) the project for the session's photo. Shared with the
 *  guided editor, which makes a new one when Photo 1 is replaced there. */
export async function ensureTemplateProject(photo: TemplatePhoto): Promise<Project> {
  const session = useTemplateSessionStore.getState();
  const store = useProjectStore.getState();
  if (session.project && session.project.uri === photo.uri) {
    // Back from the editor the store may hold a later copy of the same
    // project (new versions, adjustments) — that copy is the one to use.
    const current = store.current;
    if (current?.id === session.project.projectId) return current;
    const loaded = await readProjectDocument(session.project.projectId);
    if (loaded) {
      store.createProject(loaded);
      return loaded;
    }
  }
  // A "recent" pick is an earlier import's original, which came from the
  // library in the first place.
  const project = await createProjectFromImport({ ...photo, origin: photo.origin === 'camera' ? 'camera' : 'library' });
  store.createProject(project);
  useTemplateSessionStore.getState().setProject(photo.uri, project.id);
  return project;
}
