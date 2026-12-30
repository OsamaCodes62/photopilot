// mobile/src/domain/createProject.ts
//
// The plumbing HomeScreen's "+ New photo" (Step 30) and the Import sheet
// (Step 24) both need: turn a picked image into a real, persisted Project
// whose version 0 is the immutable original (Step 13) with its two
// derivatives already generated (persistence/thumbnails.ts) and written
// through persistence/projectFiles.ts — the one module that owns every
// write, so this file never touches the filesystem directly.
import { v4 as uuidv4 } from 'uuid';
import { File } from 'expo-file-system';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { ensureProjectDirs, resolveProjectPath, writeDerivative, writeOriginal, writeProjectDocument } from '../persistence/projectFiles';
import { upsertSummary } from '../persistence/projectIndex';
import { generateDerivatives } from '../persistence/thumbnails';
import { neutralAdjustments, neutralGeometry, SCHEMA_VERSION } from './types';
import type { ImageVersion, Project, SourceMeta } from './types';

export interface ImportedImage {
  uri: string;
  width: number;
  height: number;
  origin: SourceMeta['origin'];
}

/** expo-image-picker's uri sometimes carries a query string (content:// URIs
 *  on Android); strip it before reading the extension. */
export function extensionFromUri(uri: string): string {
  const withoutQuery = uri.split('?')[0];
  const match = /\.([a-zA-Z0-9]+)$/.exec(withoutQuery);
  return (match?.[1] ?? 'jpg').toLowerCase();
}

export function mimeTypeForExtension(ext: string): 'image/jpeg' | 'image/png' {
  return ext === 'png' ? 'image/png' : 'image/jpeg';
}

const STORABLE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png']);

interface StorableImage {
  uri: string;
  ext: 'jpg' | 'png';
  mimeType: 'image/jpeg' | 'image/png';
  width?: number;
  height?: number;
}

/** expo-image-picker returns HEIC from the iOS camera roll, and Skia's stock
 *  build has no HEIC (or AVIF) codec at all — every processing path in this
 *  app goes through Skia (plan/05-milestone-1.md Step 31). Re-encoding once,
 *  here, at import, means nothing downstream ever has to know a non-JPEG/
 *  PNG source existed, rather than storing bytes half the app can't decode.
 *  Android content:// URIs must also be materialized to local files via
 *  manipulateAsync so file-copy and Skia decoders can access the bytes. */
async function toStorableImage(uri: string): Promise<StorableImage> {
  const isLocalFile = uri.startsWith('file://');
  const ext = extensionFromUri(uri);
  const hasExplicitExtension = /\.([a-zA-Z0-9]+)$/.test(uri.split('?')[0]);
  if (isLocalFile && hasExplicitExtension && STORABLE_EXTENSIONS.has(ext)) {
    const normalizedExt = ext === 'jpeg' ? 'jpg' : (ext as 'jpg' | 'png');
    return { uri, ext: normalizedExt, mimeType: mimeTypeForExtension(ext) };
  }
  const result = await manipulateAsync(uri, [], { compress: 1, format: SaveFormat.JPEG });
  return { uri: result.uri, ext: 'jpg', mimeType: 'image/jpeg', width: result.width, height: result.height };
}

export async function createProjectFromImport(image: ImportedImage): Promise<Project> {
  const projectId = uuidv4();
  const versionId = uuidv4();
  const now = Date.now();
  const storable = await toStorableImage(image.uri);
  const storableUri = storable.uri;
  const ext = storable.ext;
  const mimeType = storable.mimeType;
  const effectiveWidth = storable.width || image.width || 1200;
  const effectiveHeight = storable.height || image.height || 1600;

  ensureProjectDirs(projectId);
  const originalPath = writeOriginal(projectId, storableUri, ext);
  const byteSize = new File(resolveProjectPath(projectId, originalPath)).size;

  const { thumb, card, stage } = await generateDerivatives(storableUri, effectiveWidth, effectiveHeight);
  const thumbPath = writeDerivative(projectId, versionId, 'thumb', thumb.uri);
  const cardPath = writeDerivative(projectId, versionId, 'card', card.uri);
  const stagePath = writeDerivative(projectId, versionId, 'stage', stage.uri);

  const originalVersion: ImageVersion = {
    id: versionId,
    kind: 'original',
    parentId: null,
    path: originalPath,
    thumbPath,
    cardPath,
    stagePath,
    width: effectiveWidth,
    height: effectiveHeight,
    byteSize,
    mimeType,
    createdAt: now,
    label: '',
    hadMask: false,
    provenance: null,
    prunedAt: null,
    remoteId: null,
    syncState: 'local',
  };

  const project: Project = {
    schemaVersion: SCHEMA_VERSION,
    id: projectId,
    title: 'Untitled',
    createdAt: now,
    updatedAt: now,
    source: { width: effectiveWidth, height: effectiveHeight, importedAt: now, origin: image.origin },
    versions: [originalVersion],
    activeVersionIndex: 0,
    adjustments: neutralAdjustments(),
    geometry: neutralGeometry(),
    remoteId: null,
  };

  writeProjectDocument(project);
  await upsertSummary(project);

  return project;
}
