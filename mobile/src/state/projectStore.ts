// mobile/src/state/projectStore.ts
//
// Persisted. Projects index, current project, versions, active index,
// adjustments, geometry. See plan/02-architecture.md §4.2 and
// plan/04-data-model.md.
//
// Written fresh — mobile/src/core/store.ts (599 lines, ~55 actions) is left
// intact and untouched, not refactored or wrapped. Roughly 45 of its actions
// serve the 15 feature panels PhotoPilot quarantines, and every mutating one
// calls the historyManager singleton, which is the wrong axis for a persisted
// version chain and is deleted at Step 23. See ADR-003 §C2 row 3.
import { create } from 'zustand';
import type { Adjustments, Geometry, ImageVersion, Project } from '../domain/types';
import { neutralAdjustments, neutralGeometry } from '../domain/types';


interface ProjectState {
  current: Project | null;

  createProject(project: Project): void;
  /** Truncates any versions after the active one (they cost a credit — soft
   *  delete, never a hard delete, per D5 / ADR-003 §C2 row 1), then appends. */
  appendVersion(version: ImageVersion): void;
  /** Milestone 2: record the server ids a project/version acquired the first
   *  time it round-tripped to the real backend. `versionRemoteId` undefined
   *  means the version's own sync state is untouched — the caller (
   *  ProcessingScreen.tsx) only supplies it when the HTTP provider's submit()
   *  actually registered something new. */
  applyRemoteSync(args: {
    projectRemoteId?: string;
    versionId: string;
    versionRemoteId?: string;
  }): void;
  goToVersion(index: number): void;
  /** version 0 (the original) can never be pruned — see Step 13. */
  truncateAfterActive(): void;
  /** Prunes exactly the one version, unlike truncateAfterActive which prunes
   *  every version after the active one. A no-op on the original (index 0)
   *  or a version already pruned. If the deleted version was active, the
   *  nearest earlier live version becomes active — index 0 always qualifies. */
  deleteVersion(versionId: string): void;
  setAdjustment<K extends keyof Adjustments>(key: K, value: Adjustments[K]): void;
  resetAdjustments(): void;
  setGeometry(geometry: Partial<Geometry>): void;
  closeProject(): void;
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  current: null,

  createProject(project) {
    // Merge with neutral defaults so projects saved before highlights/shadows/
    // vibrance/tint were added always have all nine fields — same reasoning
    // now applies to geometry.flipV, added after some projects were already
    // on disk without it.
    const adjustments = { ...neutralAdjustments(), ...project.adjustments };
    const geometry = { ...neutralGeometry(), ...project.geometry };
    set({ current: { ...project, adjustments, geometry } });
  },

  appendVersion(version) {
    const project = get().current;
    if (!project) return;
    get().truncateAfterActive();
    const truncated = get().current!;
    const versions = [...truncated.versions, version];
    set({
      current: {
        ...truncated,
        versions,
        activeVersionIndex: versions.length - 1,
        updatedAt: Date.now(),
      },
    });
  },

  applyRemoteSync({ projectRemoteId, versionId, versionRemoteId }) {
    const project = get().current;
    if (!project) return;
    const versions = versionRemoteId
      ? project.versions.map((v) =>
          v.id === versionId ? { ...v, remoteId: versionRemoteId, syncState: 'synced' as const } : v
        )
      : project.versions;
    set({
      current: {
        ...project,
        remoteId: projectRemoteId ?? project.remoteId,
        versions,
      },
    });
  },

  goToVersion(index) {
    const project = get().current;
    if (!project) return;
    const clamped = Math.min(Math.max(index, 0), project.versions.length - 1);
    set({ current: { ...project, activeVersionIndex: clamped } });
  },

  truncateAfterActive() {
    const project = get().current;
    if (!project) return;
    const { activeVersionIndex } = project;
    if (activeVersionIndex >= project.versions.length - 1) return; // nothing to prune

    const now = Date.now();
    const versions = project.versions.map((v, i) => {
      // version 0 (the original) is inviolable — see Step 13.
      if (i <= activeVersionIndex || i === 0) return v;
      return v.prunedAt === null ? { ...v, prunedAt: now } : v;
    });
    set({ current: { ...project, versions, updatedAt: now } });
  },

  deleteVersion(versionId) {
    const project = get().current;
    if (!project) return;
    const index = project.versions.findIndex((v) => v.id === versionId);
    const target = project.versions[index];
    if (!target || index === 0 || target.prunedAt !== null) return;

    const now = Date.now();
    const versions = project.versions.map((v, i) => (i === index ? { ...v, prunedAt: now } : v));

    let activeVersionIndex = project.activeVersionIndex;
    if (activeVersionIndex === index) {
      const liveBefore = versions
        .map((v, i) => ({ v, i }))
        .filter(({ v, i }) => i < index && v.prunedAt === null);
      // index 0 is the original, never prunable, and always < index here.
      activeVersionIndex = liveBefore[liveBefore.length - 1]!.i;
    }

    set({ current: { ...project, versions, activeVersionIndex, updatedAt: now } });
  },

  setAdjustment(key, value) {
    const project = get().current;
    if (!project) return;
    set({
      current: {
        ...project,
        adjustments: { ...project.adjustments, [key]: value },
        updatedAt: Date.now(),
      },
    });
  },

  resetAdjustments() {
    const project = get().current;
    if (!project) return;
    // Reset also zeroes rotate — the design README does not mention this,
    // but the prototype's resetAdjust handler does it. See Step 22.
    set({
      current: {
        ...project,
        adjustments: neutralAdjustments(),
        geometry: neutralGeometry(),
        updatedAt: Date.now(),
      },
    });
  },

  setGeometry(geometry) {
    const project = get().current;
    if (!project) return;
    set({
      current: {
        ...project,
        geometry: { ...project.geometry, ...geometry },
        updatedAt: Date.now(),
      },
    });
  },

  closeProject() {
    set({ current: null });
  },
}));
