import { useProjectStore } from '../../state/projectStore';
import type { ImageVersion, Project } from '../types';
import { neutralAdjustments, neutralGeometry } from '../types';

function makeVersion(id: string, kind: ImageVersion['kind'] = 'ai_edit'): ImageVersion {
  return {
    id,
    kind,
    parentId: kind === 'original' ? null : 'prev',
    path: kind === 'original' ? 'original.jpg' : `versions/${id}.jpg`,
    thumbPath: `derived/${id}.thumb.jpg`,
    cardPath: `derived/${id}.card.jpg`,
    width: 1024,
    height: 1536,
    byteSize: 100_000,
    mimeType: 'image/jpeg',
    createdAt: Date.now(),
    label: kind === 'original' ? '' : `edit ${id}`,
    hadMask: false,
    provenance: null,
    prunedAt: null,
    remoteId: null,
    syncState: 'local',
  };
}

function makeProject(): Project {
  return {
    schemaVersion: 1,
    id: 'p1',
    title: 'Test project',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    source: { width: 1024, height: 1536, importedAt: Date.now(), origin: 'library' },
    versions: [makeVersion('v0', 'original')],
    activeVersionIndex: 0,
    adjustments: neutralAdjustments(),
    geometry: neutralGeometry(),
    remoteId: null,
  };
}

beforeEach(() => {
  useProjectStore.setState({ current: null });
});

describe('projectStore truncation', () => {
  it('never prunes version 0, even with activeVersionIndex 0', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().truncateAfterActive();
    const project = useProjectStore.getState().current!;
    expect(project.versions).toHaveLength(1);
    expect(project.versions[0].prunedAt).toBeNull();
  });

  it('soft-deletes (never hard-deletes) versions after the active one on append', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().appendVersion(makeVersion('v1'));
    useProjectStore.getState().appendVersion(makeVersion('v2'));
    // step back to v1, then generate again -> v2 must be soft-pruned, not removed
    useProjectStore.getState().goToVersion(1);
    useProjectStore.getState().appendVersion(makeVersion('v3'));

    const project = useProjectStore.getState().current!;
    const ids = project.versions.map((v) => v.id);
    expect(ids).toEqual(['v0', 'v1', 'v2', 'v3']); // v2's FILE and RECORD both survive
    const v2 = project.versions.find((v) => v.id === 'v2')!;
    expect(v2.prunedAt).not.toBeNull(); // ...but it is marked pruned
    expect(project.activeVersionIndex).toBe(3);
  });

  it('goToVersion clamps to the array bounds', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().appendVersion(makeVersion('v1'));
    useProjectStore.getState().goToVersion(99);
    expect(useProjectStore.getState().current!.activeVersionIndex).toBe(1);
    useProjectStore.getState().goToVersion(-5);
    expect(useProjectStore.getState().current!.activeVersionIndex).toBe(0);
  });
});

describe('projectStore deleteVersion', () => {
  it('prunes exactly the targeted version, leaving every other one untouched', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().appendVersion(makeVersion('v1'));
    useProjectStore.getState().appendVersion(makeVersion('v2'));
    useProjectStore.getState().deleteVersion('v1');

    const project = useProjectStore.getState().current!;
    const ids = project.versions.map((v) => v.id);
    expect(ids).toEqual(['v0', 'v1', 'v2']); // the row survives, only pruned
    expect(project.versions.find((v) => v.id === 'v1')!.prunedAt).not.toBeNull();
    expect(project.versions.find((v) => v.id === 'v0')!.prunedAt).toBeNull();
    expect(project.versions.find((v) => v.id === 'v2')!.prunedAt).toBeNull();
  });

  it('is a no-op on the original (index 0)', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().deleteVersion('v0');

    const project = useProjectStore.getState().current!;
    expect(project.versions[0].prunedAt).toBeNull();
  });

  it('is a no-op on an unknown id or an already-pruned version', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().appendVersion(makeVersion('v1'));
    useProjectStore.getState().appendVersion(makeVersion('v2'));
    useProjectStore.getState().goToVersion(1);
    useProjectStore.getState().appendVersion(makeVersion('v3')); // prunes v2

    const before = useProjectStore.getState().current!;
    useProjectStore.getState().deleteVersion('does-not-exist');
    useProjectStore.getState().deleteVersion('v2'); // already pruned
    const after = useProjectStore.getState().current!;
    expect(after.versions).toEqual(before.versions);
  });

  it('moves the active pointer to the nearest earlier live version when the active one is deleted', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().appendVersion(makeVersion('v1'));
    useProjectStore.getState().appendVersion(makeVersion('v2')); // active is now v2, index 2
    useProjectStore.getState().deleteVersion('v2');

    const project = useProjectStore.getState().current!;
    expect(project.activeVersionIndex).toBe(1); // v1
  });

  it('skips a pruned gap to find the nearest earlier LIVE version, not just the nearest index', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().appendVersion(makeVersion('v1'));
    useProjectStore.getState().appendVersion(makeVersion('v2'));
    useProjectStore.getState().goToVersion(1);
    useProjectStore.getState().appendVersion(makeVersion('v3')); // prunes v2, active is v3 at index 3

    useProjectStore.getState().deleteVersion('v3');

    const project = useProjectStore.getState().current!;
    // index 2 (v2) is pruned, so the active pointer must land on index 1 (v1), not index 2.
    expect(project.activeVersionIndex).toBe(1);
  });

  it('leaves the active pointer alone when the deleted version was not active', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().appendVersion(makeVersion('v1'));
    useProjectStore.getState().appendVersion(makeVersion('v2'));
    useProjectStore.getState().goToVersion(1);
    useProjectStore.getState().deleteVersion('v2');

    expect(useProjectStore.getState().current!.activeVersionIndex).toBe(1);
  });
});

describe('projectStore applyRemoteSync', () => {
  it('records the project and version remote ids and marks the version synced', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().applyRemoteSync({
      projectRemoteId: 'proj_server_1',
      versionId: 'v0',
      versionRemoteId: 'v_server_1',
    });

    const project = useProjectStore.getState().current!;
    expect(project.remoteId).toBe('proj_server_1');
    const v0 = project.versions.find((v) => v.id === 'v0')!;
    expect(v0.remoteId).toBe('v_server_1');
    expect(v0.syncState).toBe('synced');
  });

  it('leaves every version untouched when versionRemoteId is omitted', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().applyRemoteSync({ projectRemoteId: 'proj_server_1', versionId: 'v0' });

    const project = useProjectStore.getState().current!;
    expect(project.remoteId).toBe('proj_server_1');
    expect(project.versions[0].remoteId).toBeNull();
    expect(project.versions[0].syncState).toBe('local');
  });

  it('only marks the matching version synced, not siblings', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().appendVersion(makeVersion('v1'));
    useProjectStore.getState().applyRemoteSync({ versionId: 'v0', versionRemoteId: 'v_server_1' });

    const project = useProjectStore.getState().current!;
    expect(project.versions.find((v) => v.id === 'v0')!.syncState).toBe('synced');
    expect(project.versions.find((v) => v.id === 'v1')!.syncState).toBe('local');
  });
});

describe('projectStore adjustments', () => {
  it('resetAdjustments zeroes both adjustments and geometry (including rotate)', () => {
    useProjectStore.getState().createProject(makeProject());
    useProjectStore.getState().setAdjustment('brightness', 40);
    useProjectStore.getState().setGeometry({ rotate: 90 });
    useProjectStore.getState().resetAdjustments();

    const project = useProjectStore.getState().current!;
    expect(project.adjustments).toEqual(neutralAdjustments());
    expect(project.geometry.rotate).toBe(0);
  });
});

describe('projectStore createProject', () => {
  it('defaults geometry.flipV to false for a project saved before that field existed', () => {
    const legacyProject = makeProject();
    // Simulate a project.json written before flipV was added to Geometry —
    // the field is simply absent, not `undefined` set explicitly, the same
    // way a real file predating the schema change would decode.
    const { flipV: _flipV, ...legacyGeometry } = legacyProject.geometry;
    useProjectStore.getState().createProject({ ...legacyProject, geometry: legacyGeometry as Project['geometry'] });

    expect(useProjectStore.getState().current!.geometry.flipV).toBe(false);
  });
});
