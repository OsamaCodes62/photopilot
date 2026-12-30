import { sharedSession, sharedSessionApiUrl } from '../ai/sessionInstance';

export type GeneratedContentReportCategory = 'offensive' | 'deceptive' | 'other';

/** Submit an AI-result report to PhotoPilot without exposing the user's prompt
 * or image in a client-side support channel. Uses the single shared
 * `SessionManager` (ai/sessionInstance.ts) rather than constructing its own —
 * a report submitted right after sign-in must carry the new user's token,
 * not a separately-cached anonymous one. */
export async function reportGeneratedContent(
  versionId: string,
  category: GeneratedContentReportCategory,
): Promise<void> {
  const baseUrl = sharedSessionApiUrl;
  const session = sharedSession;
  if (!baseUrl || !session) throw new Error('PhotoPilot reporting is not configured.');
  const response = await session.authenticatedFetch(`${baseUrl}/v1/reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version_id: versionId, category }),
  });
  if (!response.ok) throw new Error('PhotoPilot could not send the report.');
}
