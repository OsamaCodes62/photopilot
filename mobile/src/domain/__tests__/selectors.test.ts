import { adjustmentsAreNeutral, hasEdits, stageRelativePath, versionLabel } from '../selectors';
import { neutralAdjustments } from '../types';
import type { ImageVersion, Project } from '../types';

function makeProject(versionCount: number, activeVersionIndex: number = 0): Project {
  return {
    schemaVersion: 1,
    id: 'p1',
    title: 'Test',
    createdAt: 0,
    updatedAt: 0,
    source: { width: 100, height: 100, importedAt: 0, origin: 'library' },
    versions: Array.from({ length: versionCount }, (_, i) => ({
      id: `v${i}`,
      kind: i === 0 ? 'original' : 'ai_edit',
      parentId: i === 0 ? null : `v${i - 1}`,
      path: i === 0 ? 'original.jpg' : `versions/v${i}.jpg`,
      thumbPath: `derived/v${i}.thumb.jpg`,
      cardPath: `derived/v${i}.card.jpg`,
      width: 100,
      height: 100,
      byteSize: 0,
      mimeType: 'image/jpeg',
      createdAt: 0,
      label: '',
      hadMask: false,
      provenance: null,
      prunedAt: null,
      remoteId: null,
      syncState: 'local',
    })),
    activeVersionIndex,
    adjustments: neutralAdjustments(),
    geometry: { rotate: 0, flipH: false, flipV: false, crop: null },
    remoteId: null,
  };
}

describe('versionLabel', () => {
  it('index 0 is always ORIGINAL', () => {
    expect(versionLabel(makeProject(1), 0)).toBe('ORIGINAL');
  });

  it('after one edit, reads "VERSION 1 OF 1" — the denominator excludes the original', () => {
    expect(versionLabel(makeProject(2), 1)).toBe('VERSION 1 OF 1');
  });

  it('after three edits, index 2 reads "VERSION 2 OF 3"', () => {
    expect(versionLabel(makeProject(4), 2)).toBe('VERSION 2 OF 3');
  });
});

describe('adjustmentsAreNeutral', () => {
  it('is true for neutral adjustments and rotate 0', () => {
    expect(adjustmentsAreNeutral(neutralAdjustments(), 0)).toBe(true);
  });

  it('is false if any single adjustment is non-zero', () => {
    expect(adjustmentsAreNeutral({ ...neutralAdjustments(), warmth: 1 }, 0)).toBe(false);
  });

  it('is false if rotate is non-zero even when every adjustment is neutral — Reset also zeroes rotation', () => {
    expect(adjustmentsAreNeutral(neutralAdjustments(), 90)).toBe(false);
  });

  it('is false if flipH is true even when every adjustment and rotate are neutral', () => {
    expect(adjustmentsAreNeutral(neutralAdjustments(), 0, true)).toBe(false);
  });

  it('is false if flipV is true even when everything else, including flipH, is neutral', () => {
    expect(adjustmentsAreNeutral(neutralAdjustments(), 0, false, false, true)).toBe(false);
  });

  it('is false if both flip axes are on at once', () => {
    expect(adjustmentsAreNeutral(neutralAdjustments(), 0, true, false, true)).toBe(false);
  });

  it('defaults flipH and flipV to false when the caller omits them', () => {
    expect(adjustmentsAreNeutral(neutralAdjustments(), 0)).toBe(true);
  });

  it('is false if a crop is set even when every adjustment, rotate and flip are neutral', () => {
    expect(adjustmentsAreNeutral(neutralAdjustments(), 0, false, true)).toBe(false);
  });
});

describe('hasEdits', () => {
  it('is false for a freshly-imported project — nothing to compare yet', () => {
    expect(hasEdits(makeProject(1))).toBe(false);
  });

  it('is true once an AI edit exists, even while viewing it (activeVersionIndex > 0)', () => {
    expect(hasEdits(makeProject(2, 1))).toBe(true);
  });

  it('is false at activeVersionIndex 0 even with a later AI edit in the chain — nothing shown differs from the original yet', () => {
    expect(hasEdits(makeProject(2, 0))).toBe(false);
  });

  it('is true at version 0 if adjustments alone are non-neutral', () => {
    const project = makeProject(1);
    project.adjustments.warmth = 12;
    expect(hasEdits(project)).toBe(true);
  });

  it('is true at version 0 if geometry (rotate/flip/crop) alone is non-neutral', () => {
    const project = makeProject(1);
    project.geometry.rotate = 90;
    expect(hasEdits(project)).toBe(true);
  });

  it('is true at version 0 if only flipV is set', () => {
    const project = makeProject(1);
    project.geometry.flipV = true;
    expect(hasEdits(project)).toBe(true);
  });
});

describe('stageRelativePath', () => {
  // The canvas draws the stage tier; Save/Share/Export read `path` and never
  // come through here. See ADR-003 §C6 A1.
  it('is the stage derivative when the version has one', () => {
    const v = { ...makeProject(1).versions[0], stagePath: 'derived/v0.stage.jpg' } as ImageVersion;
    expect(stageRelativePath(v)).toBe('derived/v0.stage.jpg');
  });

  it('falls back to the full-resolution file for versions written before the tier existed', () => {
    // Their project.json has no stagePath key at all — the old behaviour,
    // which is correct and merely slower, not a broken render.
    const v = makeProject(1).versions[0];
    expect(v.stagePath).toBeUndefined();
    expect(stageRelativePath(v)).toBe('original.jpg');
  });
});
