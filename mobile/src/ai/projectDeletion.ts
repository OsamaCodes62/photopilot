// mobile/src/ai/projectDeletion.ts
//
// DELETE /v1/projects/:id and DELETE /v1/projects/:id/versions/:id — the
// server half of removing a project or a single edit. Same shape as
// commerce/account.ts: the single shared SessionManager (sessionInstance.ts,
// see its module comment), a no-op when the app has no API configured or the
// thing being deleted was never synced (no remoteId — nothing local
// prototype mode can reach), and a 404 treated as "already gone" rather than
// a failure.
import { sharedSession } from './sessionInstance';

const session = sharedSession;

/** Throws only when the server call itself failed. Callers delete local
 *  files after this resolves, never before — the reverse would risk freeing
 *  device storage while the server copy, and the bytes it counts against
 *  retention, survives. */
export async function deleteRemoteProject(projectRemoteId: string | null): Promise<void> {
  if (!session || !projectRemoteId) return;
  const response = await session.authenticatedFetch(
    `/v1/projects/${encodeURIComponent(projectRemoteId)}`,
    { method: 'DELETE' }
  );
  if (response.status !== 204 && response.status !== 404) {
    throw new Error('This project could not be deleted from your account right now.');
  }
}

export async function deleteRemoteVersion(
  projectRemoteId: string | null,
  versionRemoteId: string | null
): Promise<void> {
  if (!session || !projectRemoteId || !versionRemoteId) return;
  const response = await session.authenticatedFetch(
    `/v1/projects/${encodeURIComponent(projectRemoteId)}/versions/${encodeURIComponent(versionRemoteId)}`,
    { method: 'DELETE' }
  );
  if (!response.ok && response.status !== 404) {
    throw new Error('This version could not be deleted from your account right now.');
  }
}
