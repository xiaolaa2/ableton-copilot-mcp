// Per MCP process, bounded and invalidated across reconnects. Remote Script also
// checks the Live Set/Clip identity, expiry, read scope and current fingerprint.
let generation = 0
const revisions = new Map<string, string>()
export function invalidateMidiRevisions() { generation++; revisions.clear() }
export function midiGeneration() { return generation }
export function rememberMidiRevision(clipId: string, rev: string) {
    while (revisions.size >= 2048) revisions.delete(revisions.keys().next().value!)
    revisions.set(rev, clipId)
}
export function knowsMidiRevision(clipId: string, rev: string) { return revisions.get(rev) === clipId }
export function forgetMidiClip(clipId: string) {
    for (const [rev, id] of revisions) if (id === clipId) revisions.delete(rev)
}
