import { Mutex } from 'async-mutex'

const locks = new Map<string, { mutex: Mutex, users: number }>()

/** Serialize operations on shared Live state, including queued callers. */
export async function withOperationLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    let entry = locks.get(key)
    if (!entry) {
        entry = { mutex: new Mutex(), users: 0 }
        locks.set(key, entry)
    }
    entry.users++
    try {
        return await entry.mutex.runExclusive(operation)
    } finally {
        if (--entry.users === 0) locks.delete(key)
    }
}
