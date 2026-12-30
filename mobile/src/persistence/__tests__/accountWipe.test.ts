// The protections here are the reason plan/07 §5.3 names deletion logging as a
// precondition: every branch below permanently destroys photographs the user
// paid credits for, and a mis-scoped delete would be "unrecoverable *and*
// undiagnosable".
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockRootDelete = jest.fn();
const mockCacheDelete = jest.fn();
let mockRootExists = true;
let mockCacheExists = true;

jest.mock('expo-file-system', () => ({
  Paths: { document: 'file:///mock/documents', cache: 'file:///mock/cache' },
  Directory: jest.fn().mockImplementation((parent, name) => ({
    uri: `${parent?.uri || parent}/${name}`,
    get exists() {
      return mockCacheExists;
    },
    delete: mockCacheDelete,
  })),
  File: jest.fn(),
}));

jest.mock('../projectFiles', () => ({
  photopilotRoot: jest.fn(() => ({
    uri: 'file:///mock/documents/photopilot',
    get exists() {
      return mockRootExists;
    },
    delete: mockRootDelete,
  })),
}));

jest.mock('../projectIndex', () => ({
  readIndex: jest.fn(async () => ({
    schemaVersion: 1,
    updatedAt: 0,
    projects: [
      { id: 'p1', bytesOnDisk: 1000 },
      { id: 'p2', bytesOnDisk: 2400 },
    ],
  })),
}));

import { DELETION_LOG_KEY, readDeletionLog } from '../deletionLog';
import { wipeLocalAccountData } from '../accountWipe';
import { readIndex } from '../projectIndex';

describe('wipeLocalAccountData', () => {
  beforeEach(async () => {
    // AsyncStorage's own jest mock exposes real jest.fn()s backed by an
    // in-memory store. Never install a PERMANENT mockImplementation on one:
    // `restoreAllMocks` does not restore them (they are not spyOn spies), so a
    // replaced `setItem` silently disables the deletion log for every test
    // that runs afterwards. Clear the call records; use `...Once` variants for
    // failure injection, which consume themselves.
    (AsyncStorage.setItem as jest.Mock).mockClear();
    (AsyncStorage.multiRemove as jest.Mock).mockClear();
    await AsyncStorage.clear();
    mockRootDelete.mockReset();
    mockCacheDelete.mockReset();
    mockRootExists = true;
    mockCacheExists = true;
  });

  it('deletes the photopilot tree and the decoded-image cache', async () => {
    const result = await wipeLocalAccountData();
    expect(mockRootDelete).toHaveBeenCalledTimes(1);
    expect(mockCacheDelete).toHaveBeenCalledTimes(1);
    expect(result.failures).toEqual([]);
  });

  it('reports the bytes the index believed were on disk', async () => {
    expect((await wipeLocalAccountData()).bytesFreed).toBe(3400);
  });

  it('writes the audit record BEFORE deleting, so a crash mid-wipe leaves evidence', async () => {
    await wipeLocalAccountData();

    // Compared by jest's global invocation counter rather than by replacing
    // either function, so this asserts the real ordering of the real calls.
    const setItem = (AsyncStorage.setItem as jest.Mock).mock;
    const logCall = setItem.calls.findIndex(([key]) => key === DELETION_LOG_KEY);
    expect(logCall).toBeGreaterThanOrEqual(0);

    expect(setItem.invocationCallOrder[logCall]).toBeLessThan(
      mockRootDelete.mock.invocationCallOrder[0],
    );
  });

  it('records the deletion as account scope with the byte count', async () => {
    await wipeLocalAccountData();
    const log = await readDeletionLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      scope: 'account',
      reason: 'account-deleted',
      projectId: null,
      versionId: null,
      bytes: 3400,
    });
  });

  it('removes every owned key, including the vendored editor\'s', async () => {
    await AsyncStorage.multiSet([
      ['@photopilot/index/v1', '{}'],
      ['@photolab/gallery', '[]'],
      ['@photolab/recipes/abc', '{}'],
    ]);

    await wipeLocalAccountData();

    expect(await AsyncStorage.getItem('@photopilot/index/v1')).toBeNull();
    expect(await AsyncStorage.getItem('@photolab/gallery')).toBeNull();
    expect(await AsyncStorage.getItem('@photolab/recipes/abc')).toBeNull();
  });

  // Erasing the evidence that an erasure happened is not what erasure means —
  // and the log holds no photographs, prompts, titles or account identifier.
  it('keeps the deletion log itself, which shares the @photopilot/ prefix', async () => {
    await wipeLocalAccountData();
    expect(await readDeletionLog()).toHaveLength(1);
    expect(await AsyncStorage.getItem(DELETION_LOG_KEY)).not.toBeNull();
  });

  it('leaves keys belonging to other apps alone', async () => {
    await AsyncStorage.setItem('@someoneelse/data', 'keep me');
    await wipeLocalAccountData();
    expect(await AsyncStorage.getItem('@someoneelse/data')).toBe('keep me');
  });

  it('skips a tree that is already gone without reporting a failure', async () => {
    mockRootExists = false;
    mockCacheExists = false;
    const result = await wipeLocalAccountData();
    expect(mockRootDelete).not.toHaveBeenCalled();
    expect(mockCacheDelete).not.toHaveBeenCalled();
    expect(result.failures).toEqual([]);
  });

  // Rule 4: a half-deleted account must never be a dead end.
  it('names each failed step instead of throwing', async () => {
    mockRootDelete.mockImplementation(() => {
      throw new Error('EPERM');
    });
    mockCacheDelete.mockImplementation(() => {
      throw new Error('EPERM');
    });
    (AsyncStorage.multiRemove as jest.Mock).mockRejectedValueOnce(new Error('locked'));
    await AsyncStorage.setItem('@photopilot/index/v1', '{}');

    const result = await wipeLocalAccountData();

    expect(result.failures).toEqual(['project files', 'cached images', 'local index']);
  });

  it('an unreadable index costs the byte count, not the wipe', async () => {
    (readIndex as jest.Mock).mockRejectedValueOnce(new Error('corrupt'));
    const result = await wipeLocalAccountData();
    expect(result.bytesFreed).toBe(0);
    expect(mockRootDelete).toHaveBeenCalledTimes(1);
    expect(result.failures).toEqual([]);
  });
});
