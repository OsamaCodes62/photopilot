// mobile/src/ai/upload.ts
//
// Direct asset upload flow with progress tracking.
// See plan/06-milestone-2-backend.md §7.1, §8, §10.2.
// Flow: POST /v1/assets -> PUT direct to object storage -> POST /v1/assets/:id/commit
import { SessionManager } from './session';
import { parseApiError, mapNetworkError, AiServiceError } from './errors';
import { readableUri, withTimeout } from './localFile';

export interface UploadAssetOptions {
  uri: string;
  mimeType?: 'image/jpeg' | 'image/png' | 'image/heic';
  byteSize?: number;
  width?: number;
  height?: number;
  onProgress?: (ratio: number) => void;
  signal?: AbortSignal;
}

export interface CommittedAsset {
  assetId: string;
  width: number;
  height: number;
  mimeType: string;
}

export interface AssetUploadUrlResponse {
  asset_id?: string;
  assetId?: string;
  upload_url?: string;
  uploadUrl?: string;
  expires_in?: number;
}

export class AssetUploader {
  constructor(
    private session: SessionManager,
    private baseUrl: string
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async upload(options: UploadAssetOptions): Promise<CommittedAsset> {
    const { uri, onProgress, signal } = options;

    if (signal?.aborted) {
      throw new AiServiceError({
        kind: 'cancelled',
        message: 'Upload cancelled.',
        retryable: false,
      });
    }

    // 1. Resolve blob, mimeType, and size
    // Bounded, and a bundled Android resource is copied to a real file first:
    // see localFile.ts for why a bare `fetch` of one never returned.
    let blob: Blob;
    try {
      blob = await withTimeout(
        (async () => {
          const fileResp = await fetch(await readableUri(uri));
          return fileResp.blob();
        })()
      );
    } catch (e) {
      throw mapNetworkError(e);
    }

    const byteSize = options.byteSize || blob.size || 1024;
    const mimeType = options.mimeType || (blob.type === 'image/png' ? 'image/png' : 'image/jpeg');
    const width = options.width || 1024;
    const height = options.height || 1024;

    // 2. Request upload URL: POST /v1/assets or POST /v1/assets/upload-url
    let createData: AssetUploadUrlResponse;
    try {
      let resp = await this.session.authenticatedFetch(`${this.baseUrl}/v1/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mime_type: mimeType,
          byte_size: byteSize,
          width,
          height,
        }),
        signal,
      });

      if (!resp.ok && resp.status === 404) {
        // Fallback to /v1/assets/upload-url
        resp = await this.session.authenticatedFetch(`${this.baseUrl}/v1/assets/upload-url`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mime_type: mimeType,
            byte_size: byteSize,
            width,
            height,
          }),
          signal,
        });
      }

      if (!resp.ok) {
        const errJson = await resp.json().catch(() => null);
        throw parseApiError(errJson, resp.status);
      }

      createData = await resp.json();
    } catch (e) {
      if (e instanceof AiServiceError) throw e;
      throw mapNetworkError(e);
    }

    const assetId = createData.asset_id || createData.assetId;
    const uploadUrl = createData.upload_url || createData.uploadUrl;

    if (!assetId || !uploadUrl) {
      throw new AiServiceError({
        kind: 'server',
        message: "We couldn't create that edit.",
        retryable: true,
      });
    }

    // 3. Upload bytes direct to S3 / storage URL with progress
    await this.uploadBytes(uploadUrl, blob, mimeType, onProgress, signal);

    // 4. Commit asset: POST /v1/assets/:id/commit
    try {
      const commitResp = await this.session.authenticatedFetch(`${this.baseUrl}/v1/assets/${assetId}/commit`, {
        method: 'POST',
        signal,
      });

      if (!commitResp.ok) {
        const errJson = await commitResp.json().catch(() => null);
        throw parseApiError(errJson, commitResp.status);
      }

      const commitData = await commitResp.json();
      return {
        assetId: commitData.asset_id || assetId,
        width: commitData.width ?? width,
        height: commitData.height ?? height,
        mimeType: commitData.mime_type ?? mimeType,
      };
    } catch (e) {
      if (e instanceof AiServiceError) throw e;
      throw mapNetworkError(e);
    }
  }

  private uploadBytes(
    url: string,
    blob: Blob,
    mimeType: string,
    onProgress?: (ratio: number) => void,
    signal?: AbortSignal
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        return reject(
          new AiServiceError({
            kind: 'cancelled',
            message: 'Upload cancelled.',
            retryable: false,
          })
        );
      }

      // Check if XMLHttpRequest is available (standard in browsers and React Native)
      if (typeof XMLHttpRequest !== 'undefined') {
        const xhr = new XMLHttpRequest();
        xhr.open('PUT', url);
        xhr.setRequestHeader('Content-Type', mimeType);

        if (onProgress && xhr.upload) {
          xhr.upload.onprogress = (evt) => {
            if (evt.lengthComputable && evt.total > 0) {
              onProgress(Math.min(1, evt.loaded / evt.total));
            }
          };
        }

        const abortListener = () => {
          xhr.abort();
          reject(
            new AiServiceError({
              kind: 'cancelled',
              message: 'Upload cancelled.',
              retryable: false,
            })
          );
        };

        if (signal) {
          signal.addEventListener('abort', abortListener, { once: true });
        }

        xhr.onload = () => {
          if (signal) signal.removeEventListener('abort', abortListener);
          if (xhr.status >= 200 && xhr.status < 300) {
            onProgress?.(1);
            resolve();
          } else {
            reject(
              new AiServiceError({
                kind: 'server',
                message: "We couldn't create that edit.",
                retryable: true,
                statusCode: xhr.status,
              })
            );
          }
        };

        xhr.onerror = (e) => {
          if (signal) signal.removeEventListener('abort', abortListener);
          reject(mapNetworkError(e));
        };

        xhr.send(blob);
      } else {
        // Fallback to fetch
        fetch(url, {
          method: 'PUT',
          headers: { 'Content-Type': mimeType },
          body: blob,
          signal,
        })
          .then((res) => {
            if (!res.ok) {
              throw new AiServiceError({
                kind: 'server',
                message: "We couldn't create that edit.",
                statusCode: res.status,
                retryable: true,
              });
            }
            onProgress?.(1);
            resolve();
          })
          .catch((err) => reject(mapNetworkError(err)));
      }
    });
  }
}
