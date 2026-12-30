import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DELETION_LOG_KEY,
  MAX_ENTRIES,
  clearDeletionLog,
  readDeletionLog,
  recordDeletion,
  recordDeletions,
} from '../deletionLog';

describe('deletionLog', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    jest.restoreAllMocks();
  });

  it('starts empty and round-trips a record', async () => {
    expect(await readDeletionLog()).toEqual([]);

    await recordDeletion({
      scope: 'project',
      reason: 'user-deleted',
      projectId: 'p1',
      versionId: null,
      bytes: 2048,
    });

    const log = await readDeletionLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      scope: 'project',
      reason: 'user-deleted',
      projectId: 'p1',
      versionId: null,
      bytes: 2048,
    });
    expect(typeof log[0].at).toBe('number');
  });

  // The Android row ceiling is the reason this is a ring buffer and not a
  // list — see the module header.
  it('evicts oldest-first past MAX_ENTRIES', async () => {
    await recordDeletions(
      Array.from({ length: MAX_ENTRIES + 25 }, (_, i) => ({
        scope: 'version' as const,
        reason: 'gc-pruned-7d',
        projectId: `p${i}`,
        versionId: `v${i}`,
        bytes: 1,
      })),
    );

    const log = await readDeletionLog();
    expect(log).toHaveLength(MAX_ENTRIES);
    // The 25 oldest went; the newest survived.
    expect(log[0].projectId).toBe('p25');
    expect(log[log.length - 1].projectId).toBe(`p${MAX_ENTRIES + 24}`);
  });

  // Property 2 in the header: losing telemetry must never cost user data.
  it('never rejects when the write fails', async () => {
    jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full'));
    await expect(
      recordDeletion({ scope: 'account', reason: 'account-deleted', projectId: null, versionId: null, bytes: 1 }),
    ).resolves.toBeUndefined();
  });

  it('reads a corrupt log as empty rather than throwing', async () => {
    await AsyncStorage.setItem(DELETION_LOG_KEY, 'not json {{{');
    expect(await readDeletionLog()).toEqual([]);
  });

  it('reads a non-array payload as empty', async () => {
    await AsyncStorage.setItem(DELETION_LOG_KEY, '{"scope":"project"}');
    expect(await readDeletionLog()).toEqual([]);
  });

  it('records a non-finite byte count as 0 rather than NaN', async () => {
    await recordDeletion({
      scope: 'version',
      reason: 'gc-ceiling-500mb',
      projectId: 'p1',
      versionId: 'v1',
      bytes: Number.NaN,
    });
    expect((await readDeletionLog())[0].bytes).toBe(0);
  });

  it('writing nothing is a no-op, not an empty entry', async () => {
    await recordDeletions([]);
    expect(await AsyncStorage.getItem(DELETION_LOG_KEY)).toBeNull();
  });

  it('clearDeletionLog empties it', async () => {
    await recordDeletion({ scope: 'project', reason: 'user-deleted', projectId: 'p', versionId: null, bytes: 1 });
    await clearDeletionLog();
    expect(await readDeletionLog()).toEqual([]);
  });
});
