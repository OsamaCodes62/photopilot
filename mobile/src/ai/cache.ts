// mobile/src/ai/cache.ts
//
// Fetch-and-cache flow for AI edit results.
// See plan/06-milestone-2-backend.md §8.5 and §10.2.
// 1. Check if version is already cached (keyed by immutable version_id).
// 2. Download to a temporary path in cache directory.
// 3. Validate size and move to <Paths.document>/photopilot/projects/<projectId>/versions/<versionId>.jpg.
// 4. Download thumbUrl to derived/<versionId>.thumb.jpg similarly.
// Move-on-complete makes the cache self-healing against app termination mid-download.
import { File, Directory, Paths } from 'expo-file-system';
import { ensureProjectDirs, resolveProjectPath, writeDerivative } from '../persistence/projectFiles';
import { AiServiceError, mapNetworkError } from './errors';

export interface CacheOptions {
  projectId: string;
  versionId: string;
  imageUrl: string;
  thumbUrl?: string;
  signal?: AbortSignal;
}

export interface CachedResult {
  localImageUri: string;
  localThumbUri?: string;
  bytes: number;
}

function getTempCacheDir(): Directory {
  const dir = new Directory(Paths.cache, 'photopilot_temp');
  if (!dir.exists) {
    dir.create({ intermediates: true });
  }
  return dir;
}

export class ResultImageCache {
  /**
   * Returns whether the version file is already cached locally on disk.
   */
  isCached(projectId: string, versionId: string): boolean {
    try {
      const { versions } = ensureProjectDirs(projectId);
      const target = new File(versions, `${versionId}.jpg`);
      return target.exists;
    } catch {
      return false;
    }
  }

  /**
   * Retrieves the local URI of a cached version, or null if not yet cached.
   */
  getCachedUri(projectId: string, versionId: string): string | null {
    try {
      const { versions } = ensureProjectDirs(projectId);
      const target = new File(versions, `${versionId}.jpg`);
      return target.exists ? target.uri : null;
    } catch {
      return null;
    }
  }

  /**
   * The complete fetch-and-cache flow from plan §8.5:
   * Downloads to temp, validates size > 0, moves to final immutable location.
   */
  async fetchAndCache(options: CacheOptions): Promise<CachedResult> {
    const { projectId, versionId, imageUrl, thumbUrl, signal } = options;

    if (signal?.aborted) {
      throw new AiServiceError({
        kind: 'cancelled',
        message: 'Download cancelled.',
        retryable: false,
      });
    }

    const { versions } = ensureProjectDirs(projectId);
    const finalDestFile = new File(versions, `${versionId}.jpg`);

    // Cache hit: versions are immutable create-only, so an existing file is complete.
    if (finalDestFile.exists) {
      const existingUri = finalDestFile.uri;
      const thumbRelative = thumbUrl ? `derived/${versionId}.thumb.jpg` : undefined;
      const localThumbUri = thumbRelative ? resolveProjectPath(projectId, thumbRelative) : undefined;
      return {
        localImageUri: existingUri,
        localThumbUri,
        bytes: 0,
      };
    }

    // Step 2: Download master imageUrl to temp path
    const tempDir = getTempCacheDir();
    const tempFile = new File(tempDir, `download_${versionId}_${Date.now()}.tmp`);

    let imageBytes: Uint8Array;
    try {
      const response = await fetch(imageUrl, { signal });
      if (!response.ok) {
        throw new AiServiceError({
          kind: 'server',
          message: "We couldn't create that edit.",
          statusCode: response.status,
          retryable: true,
        });
      }

      const buffer = await response.arrayBuffer();
      imageBytes = new Uint8Array(buffer);

      if (imageBytes.byteLength === 0) {
        throw new AiServiceError({
          kind: 'server',
          message: "We couldn't create that edit.",
          retryable: true,
        });
      }

      // Write to temp file
      if (tempFile.exists) tempFile.delete();
      tempFile.create();
      tempFile.write(imageBytes);
    } catch (e) {
      if (tempFile.exists) tempFile.delete();
      if (e instanceof AiServiceError) throw e;
      throw mapNetworkError(e);
    }

    // Step 3: Move from temp to final destination: versions/<versionId>.jpg
    try {
      if (!finalDestFile.exists) {
        tempFile.copy(finalDestFile);
      }
      tempFile.delete();
    } catch (e) {
      if (tempFile.exists) tempFile.delete();
      throw new AiServiceError({
        kind: 'server',
        message: 'Failed to write cached version file.',
        retryable: true,
        cause: e,
      });
    }

    // Step 4: Optional download for thumbUrl
    let localThumbUri: string | undefined;
    if (thumbUrl) {
      const tempThumb = new File(tempDir, `thumb_${versionId}_${Date.now()}.tmp`);
      try {
        const thumbResp = await fetch(thumbUrl, { signal });
        if (thumbResp.ok) {
          const thumbBuf = await thumbResp.arrayBuffer();
          const thumbBytes = new Uint8Array(thumbBuf);
          if (thumbBytes.byteLength > 0) {
            tempThumb.create();
            tempThumb.write(thumbBytes);
            const thumbRelative = writeDerivative(projectId, versionId, 'thumb', tempThumb.uri);
            localThumbUri = resolveProjectPath(projectId, thumbRelative);
          }
        }
      } catch {
        // Thumbnail failure is non-fatal; the client can fall back to local generation
      } finally {
        if (tempThumb.exists) tempThumb.delete();
      }
    }

    return {
      localImageUri: finalDestFile.uri,
      localThumbUri,
      bytes: imageBytes.byteLength,
    };
  }
}

export const resultImageCache = new ResultImageCache();
