import { describe, expect, it, vi } from 'vitest'
import type { Song } from 'ableton-js/ns/song'
import { createCuePoint, deleteCuePoint } from '../../src/utils/cue-utils.js'

function makeSong() {
    const state = { playing: true, time: 10, songLength: 64, recording: false, failReadTime: false, failRestoreTime: false }
    let sequence = 0
    const cues: { raw: { id: string, time: number, name: string } }[] = []
    const mock = {
        get: vi.fn(async (key: string) => {
            if (key === 'is_playing') return state.playing
            if (key === 'record_mode') return state.recording
            if (key === 'song_length') return state.songLength
            if (key === 'current_song_time') {
                if (state.failReadTime) throw new Error('time read failed')
                return state.time
            }
            if (key === 'cue_points') return [...cues]
            throw new Error(key)
        }),
        set: vi.fn(async (key: string, value: any) => {
            if (key === 'is_playing') state.playing = value
            if (key === 'current_song_time') {
                if (value > state.songLength) throw new Error('Cannot set the Songtime behind the Songlength')
                if (value === 10 && state.failRestoreTime) throw new Error('time restoration failed')
                state.time = value
            }
        }),
        setOrDeleteCue: vi.fn(async () => {
            const index = cues.findIndex(cue => cue.raw.time === state.time)
            if (index >= 0) cues.splice(index, 1)
            else cues.push({ raw: { id: `cue-${++sequence}`, time: state.time, name: 'Locator' } })
        }),
        continuePlaying: vi.fn(async () => { state.playing = true }),
    }
    return { song: mock as unknown as Song, mock, state, cues }
}

describe('cue points and transport restoration', () => {
    it('preserves an existing cue instead of toggling it off', async () => {
        const { song, mock, state, cues } = makeSong()
        cues.push({ raw: { id: 'existing', time: 4, name: 'Verse' } })
        await expect(createCuePoint(song, 4)).rejects.toThrow('already exists')
        expect(cues[0].raw.name).toBe('Verse')
        expect(mock.setOrDeleteCue).not.toHaveBeenCalled()
        expect(state).toMatchObject({ playing: true, time: 10 })
    })

    it('restores playback if reading the stopped playhead fails', async () => {
        const { song, state } = makeSong()
        state.failReadTime = true
        await expect(createCuePoint(song, 4)).rejects.toThrow('time read failed')
        expect(state.playing).toBe(true)
    })

    it('attempts to resume playback even if restoring the playhead fails', async () => {
        const { song, state } = makeSong()
        state.failRestoreTime = true
        await expect(createCuePoint(song, 4)).rejects.toThrow('time restoration failed')
        expect(state.playing).toBe(true)
    })

    it('serializes concurrent creates and restores the original transport', async () => {
        const { song, state, cues } = makeSong()
        await Promise.all([createCuePoint(song, 4), createCuePoint(song, 8)])
        expect(cues.map(cue => cue.raw.time)).toEqual([4, 8])
        expect(state).toMatchObject({ playing: true, time: 10 })
    })

    it('deletes the requested cue and preserves others', async () => {
        const { song, state, cues } = makeSong()
        cues.push({ raw: { id: 'keep', time: 4, name: 'Verse' } }, { raw: { id: 'delete', time: 8, name: 'Chorus' } })
        await deleteCuePoint(song, 'delete')
        expect(cues.map(cue => cue.raw.id)).toEqual(['keep'])
        expect(state).toMatchObject({ playing: true, time: 10 })
    })

    it('refuses cue edits while recording without touching transport', async () => {
        const { song, state, mock } = makeSong()
        state.recording = true
        await expect(createCuePoint(song, 4)).rejects.toThrow('Stop recording')
        expect(mock.set).not.toHaveBeenCalled()
    })

    it('reports partial success if naming fails and still restores playback', async () => {
        const { song, state, cues } = makeSong()
        await expect(createCuePoint(song, 4, async () => { throw new Error('name unavailable') })).rejects.toThrow('was created')
        expect(cues).toHaveLength(1)
        expect(state).toMatchObject({ playing: true, time: 10 })
    })

    it('clamps playhead restoration to song_length and rejects cue times beyond song_length', async () => {
        const { song, state } = makeSong()
        state.time = 80
        state.songLength = 32
        await createCuePoint(song, 0)
        expect(state).toMatchObject({ playing: true, time: 32 })
        await expect(createCuePoint(song, 48)).rejects.toThrow('exceeds current song_length')
    })
})
