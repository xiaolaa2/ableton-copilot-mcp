import { midiGeneration } from './midi-revisions.js'

export const MIDI_CAPABILITIES = ['conditional_delete', 'property_guard', 'selective_undo', 'idempotency', 'delta_read', 'native_undo_group', 'project_undo_group', 'project_guard_v1']
export type MidiSender = (name: string, args?: Record<string, unknown>) => Promise<any>
let handshake: { epoch: number, promise: Promise<boolean> } | undefined

/** Probe on every connection; reuse that result for MIDI calls. Fail closed. */
export function checkMidiProtocol(send: MidiSender): Promise<boolean> {
    const epoch = midiGeneration()
    if (handshake?.epoch === epoch) return handshake.promise
    const promise = send('copilot_midi_protocol').then(result =>
        result?.protocol === 2 && MIDI_CAPABILITIES.every(name => result.capabilities?.includes(name)),
    ).catch(() => false)
    handshake = { epoch, promise }
    return promise
}
