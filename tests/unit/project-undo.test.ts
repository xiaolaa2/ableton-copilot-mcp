import { describe, expect, it } from 'vitest'
import { projectUndoExceptions } from '../../src/utils/project-undo.js'

describe('native undo limitations', () => {
    it('reports exact target properties including false values, without leaking whole state', () => {
        expect(projectUndoExceptions('set_tracks_property', { tracks: [
            { track_id: 'track1', property: { name: 'New', solo: false, mute: true, mixer_device: { volume: .5 } } },
            { track_id: 'track2', property: { volume: .5 } },
        ] })).toEqual(['track1.name', 'track1.solo'])
        expect(projectUndoExceptions('set_chain_property', { chain_id: 'chain', property: { solo: false } })).toEqual(['chain.solo'])
        expect(projectUndoExceptions('set_drum_pad_property', { drum_pad_id: 'pad', property: { mute: true } })).toEqual([])
    })
})
