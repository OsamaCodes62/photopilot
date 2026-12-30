// mobile/src/persistence/recentPhotos.ts
//
// The RECENT strip on the guided editor's image picker (Design/
// design_handoff_template_upload_flow 1j) — "one tap picks".
//
// The handoff means the user's recent camera-roll photos. Reading those
// needs full photo-library READ access, which this app deliberately never
// asks for (persistence/photoLibrary.ts's note 1: import goes through the
// system picker, which needs no library grant on Android and only a picker
// prompt on iOS). So "recent" here is the originals of the user's most
// recent projects — photos they have already brought into PhotoPilot, which
// is also the likeliest thing to reach for as a replacement or a reference.
// Everything else is one tap further, on "Choose from Photos".
import { readIndex } from './projectIndex';
import { readProjectDocument, resolveProjectPath } from './projectFiles';
import { originalVersion } from '../domain/selectors';

export interface RecentPhoto {
  /** The full-resolution original — what a pick attaches. */
  uri: string;
  thumbUri: string;
  width: number;
  height: number;
}

export async function recentPhotos(limit = 8): Promise<RecentPhoto[]> {
  const index = await readIndex();
  const projects = await Promise.all(index.projects.slice(0, limit).map((p) => readProjectDocument(p.id)));
  // The same photo imported twice is two projects with the same original;
  // show it once.
  const seen = new Set<string>();
  return projects.flatMap((project) => {
    if (!project) return [];
    const original = originalVersion(project);
    const key = `${original.width}x${original.height}:${original.byteSize}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [
      {
        uri: resolveProjectPath(project.id, original.path),
        thumbUri: resolveProjectPath(project.id, original.thumbPath),
        width: original.width,
        height: original.height,
      },
    ];
  });
}
