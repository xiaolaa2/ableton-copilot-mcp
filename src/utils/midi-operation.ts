import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'

export const midiOperation = new AsyncLocalStorage<string | undefined>()
export const GUARDED_MIDI_TOOLS = new Set([
    'remove_clip_notes',
    'remove_notes_by_ids',
    'add_notes_to_clip',
    'modify_clip_notes',
    'replace_clip_notes',
    'write_notes_to_clips',
    'set_clips_property',
    'crop_clip',
    'duplicate_clip_loop',
    'duplicate_clip_region',
    'delete_clip',
    'rollback_by_history_id',
])

function canonical(value: any): any {
    if (Array.isArray(value)) return value.map(canonical)
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
    return value
}
export function midiOperationId(clipId: string, expectedRev: string, operation: string, payload: object): string {
    // Scope user IDs by clip for batch tools; an omitted ID is deterministic for exact retries.
    const explicit = midiOperation.getStore()
    return createHash('sha256').update(JSON.stringify(explicit
        ? [clipId, explicit] : canonical([clipId, expectedRev, operation, payload]))).digest('hex')
}
