// mobile/src/persistence/accountWipe.ts
//
// The on-device half of step 6 of plan/07 §5.3: "the entire
// <documents>/photopilot/ tree, the AsyncStorage index, every SecureStore key,
// the analytics install id, and the crash reporter's user scope."
//
// This module owns the files and the AsyncStorage keys. The SecureStore
// credentials are owned by ai/session.ts, which is the only module that knows
// all four of their names, and are cleared by its `wipeSession()` — the two
// are sequenced together by commerce/account.ts, which is the only caller of
// either. Analytics and crash reporting are not installed yet (OPEN-ITEMS §4);
// when they are, their reset belongs in that same sequence, not here.
//
// This is the most destructive function in the app. It permanently deletes
// photographs the user paid credits for, with no undo, no grace period and no
// support path to restore. Four rules hold it together:
//
//   1. **Log before deleting.** persistence/deletionLog.ts is written first,
//      so a crash halfway through leaves evidence of what was being removed.
//      §5.3 makes this a precondition of the whole flow, not a nicety.
//   2. **Delete by handle, never by constructed path.** Every target comes
//      from the module that owns it (`photopilotRoot()`), so a wipe cannot be
//      mis-scoped by a string built here. Nothing in this file concatenates a
//      path, and `Paths.document` itself is never a delete target — only the
//      `photopilot/` directory inside it.
//   3. **Key removal is allow-listed by prefix, with one explicit exception.**
//      Every `@photopilot/*` and legacy `@photolab/*` key goes; the deletion
//      log is excluded by name rather than by hoping it doesn't match.
//   4. **Best-effort, and it says which parts failed.** A missing directory or
//      an unwritable key must not strand the user in a half-deleted account
//      with no way forward, so each step is independent and failures are
//      collected and returned rather than thrown. The caller reports; it does
//      not retry, because the server row is already gone by this point.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, Paths } from 'expo-file-system';
import { photopilotRoot } from './projectFiles';
import { readIndex } from './projectIndex';
import { DELETION_LOG_KEY, recordDeletion } from './deletionLog';

/** Prefixes owned by this app. `@photolab/` is the vendored editor's own
 *  gallery/recipe index (storage/imageStorage.ts) — unreachable from the
 *  PhotoPilot navigation today, but it is still this app's data on this
 *  user's device, and "delete everything" has to mean it. */
const OWNED_KEY_PREFIXES = ['@photopilot/', '@photolab/'] as const;

export interface WipeResult {
  /** Bytes the index believed were on disk, for the toast and the log. Best
   *  effort: 0 when the index was unreadable, which is not a failure. */
  bytesFreed: number;
  /** Human-readable names of the steps that did not complete. Empty on a
   *  clean wipe. Never thrown — see rule 4. */
  failures: string[];
}

async function ownedKeys(): Promise<string[]> {
  const all = await AsyncStorage.getAllKeys();
  return all.filter(
    (key) =>
      key !== DELETION_LOG_KEY &&
      OWNED_KEY_PREFIXES.some((prefix) => key.startsWith(prefix)),
  );
}

/** Erases every trace of this account's work from the device.
 *
 *  Irreversible. Only ever call this behind §5.3's typed confirmation, and
 *  only after `DELETE /v1/me` has succeeded or reported the account already
 *  gone — a local wipe that runs while the server row survives would leave a
 *  paid balance stranded on an account the user can no longer reach. */
export async function wipeLocalAccountData(): Promise<WipeResult> {
  const failures: string[] = [];

  // Sized from the index rather than by walking the tree: the walk would be
  // the slow part of an otherwise instant operation, and this number exists
  // for a toast and an audit line, not for accounting.
  let bytesFreed = 0;
  try {
    const index = await readIndex();
    bytesFreed = index.projects.reduce((sum, project) => sum + (project.bytesOnDisk || 0), 0);
  } catch {
    // An unreadable index costs the byte count, not the wipe.
  }

  // Rule 1: the record goes down before anything is destroyed.
  await recordDeletion({
    scope: 'account',
    reason: 'account-deleted',
    projectId: null,
    versionId: null,
    bytes: bytesFreed,
  });

  // Rule 2: the tree, by handle, from the module that owns the layout.
  try {
    const root = photopilotRoot();
    if (root.exists) root.delete();
  } catch {
    failures.push('project files');
  }

  // Decoded-image scratch space (ai/cache.ts). Regenerable, so its loss is
  // harmless — but it holds decoded copies of the user's photographs, which is
  // exactly what they just asked to be rid of.
  try {
    const temp = new Directory(Paths.cache, 'photopilot_temp');
    if (temp.exists) temp.delete();
  } catch {
    failures.push('cached images');
  }

  // Rule 3.
  try {
    const keys = await ownedKeys();
    if (keys.length > 0) await AsyncStorage.multiRemove(keys);
  } catch {
    failures.push('local index');
  }

  return { bytesFreed, failures };
}
