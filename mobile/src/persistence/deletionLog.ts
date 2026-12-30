// mobile/src/persistence/deletionLog.ts
//
// An audit trail of every PERMANENT local deletion of a file the user paid a
// credit for. Required by plan/07 §1.8 ("log every deletion with project id,
// version id and byte count so a support report can be reconstructed"), and a
// stated precondition of §5.3's account deletion: "Do not implement this
// before §1.8's deletion logging exists, or a mis-scoped recursive delete will
// be unrecoverable *and* undiagnosable."
//
// Three properties that are the whole point, and each is easy to lose:
//
//   1. **Write before deleting, never after.** A crash between the log write
//      and the delete costs an entry that describes a file still on disk,
//      which is diagnosable. The reverse ordering loses the record of a file
//      that is already gone, which is exactly the case the log exists for.
//   2. **Never throw.** A failed log write must not abort a deletion the user
//      explicitly confirmed, and must not leave a half-deleted tree. Every
//      entry point swallows its own errors; the deletion proceeds regardless.
//      This is the one place where losing data is worse than losing telemetry.
//   3. **Bounded.** AsyncStorage on Android is SQLite-backed with a ~2MB
//      per-row ceiling (see projectIndex.ts's header) and this is a single
//      row, so it is a ring buffer, not an append-only list.
//
// It records ids, byte counts and timestamps — never a file path, a prompt, a
// title or an image. See plan/06 §9.2 on what must never be logged.
import AsyncStorage from '@react-native-async-storage/async-storage';

const LOG_KEY = '@photopilot/deletions/v1';

/** Entries are dropped oldest-first past this count. Sized so the log stays
 *  far below the Android row ceiling (~120 bytes/entry × 200 ≈ 24KB) while
 *  still spanning enough history to explain "where did my photo go?". */
export const MAX_ENTRIES = 200;

export type DeletionScope =
  /** One pruned version's files, reclaimed by GC. */
  | 'version'
  /** One project directory, removed by the user. */
  | 'project'
  /** The whole photopilot/ tree, from §5.3 account deletion. */
  | 'account';

export interface DeletionRecord {
  at: number;
  scope: DeletionScope;
  /** Why the bytes went, in machine-readable terms — e.g. `user-deleted`,
   *  `gc-pruned-7d`, `gc-ceiling-500mb`, `account-deleted`. */
  reason: string;
  projectId: string | null;
  versionId: string | null;
  /** Best-effort. 0 when the caller could not cheaply determine a size —
   *  recorded as 0 rather than omitted so "unknown" and "empty" stay
   *  distinguishable from a missing field. */
  bytes: number;
}

export async function readDeletionLog(): Promise<DeletionRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(LOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DeletionRecord[]) : [];
  } catch {
    // A corrupt log reads as empty rather than propagating: every caller of
    // this module is on a deletion path, and none of them can do anything
    // useful with a parse error.
    return [];
  }
}

/** Appends one or more records, oldest-first eviction past MAX_ENTRIES.
 *
 *  Call this BEFORE the delete it describes — see property 1 in the header.
 *  Resolves even when the write fails; it never rejects. */
export async function recordDeletions(
  entries: Array<Omit<DeletionRecord, 'at'> & { at?: number }>,
): Promise<void> {
  if (entries.length === 0) return;
  try {
    const now = Date.now();
    const existing = await readDeletionLog();
    const appended = entries.map((entry) => ({
      at: entry.at ?? now,
      scope: entry.scope,
      reason: entry.reason,
      projectId: entry.projectId ?? null,
      versionId: entry.versionId ?? null,
      bytes: Number.isFinite(entry.bytes) ? entry.bytes : 0,
    }));
    const merged = [...existing, ...appended].slice(-MAX_ENTRIES);
    await AsyncStorage.setItem(LOG_KEY, JSON.stringify(merged));
  } catch {
    // Deliberately swallowed — see property 2.
  }
}

export async function recordDeletion(
  entry: Omit<DeletionRecord, 'at'> & { at?: number },
): Promise<void> {
  await recordDeletions([entry]);
}

/** Only for tests and for an explicit support-side reset. Deliberately NOT
 *  called by account deletion: the log is what makes an irreversible wipe
 *  diagnosable afterwards, and it holds no photographs, no prompts, no titles
 *  and no account identifier — only local uuids, byte counts and timestamps,
 *  which refer to nothing once the account is gone. Erasing the evidence that
 *  an erasure happened is not what erasure means. */
export async function clearDeletionLog(): Promise<void> {
  try {
    await AsyncStorage.removeItem(LOG_KEY);
  } catch {
    // Same reasoning as above.
  }
}

/** The key is exported so the account wipe can explicitly EXCLUDE it when it
 *  removes every other `@photopilot/*` key, rather than that exclusion being
 *  an accident of the prefix it happens to match. */
export const DELETION_LOG_KEY = LOG_KEY;
