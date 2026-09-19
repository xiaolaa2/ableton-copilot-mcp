import { afterEach, describe, expect, it, vi } from 'vitest'
import { recordByTimeRange } from '../../src/utils/record-utils.js'

function fakeSong() {
    const state: Record<string, any> = { record_mode: 0, is_playing: false, is_counting_in: false, loop: true, current_song_time: 0, start_time: 0 }
    const song = {
        get: vi.fn(async (key: string) => state[key]),
        set: vi.fn(async (key: string, value: unknown) => { state[key] = value }),
        stopPlaying: vi.fn(async () => { state.is_playing = false }),
        continuePlaying: vi.fn(async () => { state.is_playing = true }),
    }
    return { song, state }
}
afterEach(() => vi.useRealTimers())

describe('timed recording', () => {
    it('waits through the count-in without restarting playback or reporting a manual stop', async () => {
        vi.useFakeTimers()
        const { song, state } = fakeSong()
        state.is_counting_in = true
        const result = recordByTimeRange(song as any, 32, 34)
        await vi.advanceTimersByTimeAsync(500)
        expect(song.continuePlaying).not.toHaveBeenCalled()
        expect(state.record_mode).toBe(1)
        state.is_counting_in = false
        state.is_playing = true
        state.current_song_time = 34
        await vi.advanceTimersByTimeAsync(100)
        await expect(result).resolves.toBe('ok')
        expect(state.start_time).toBe(0)
    })

    it('explicitly starts at the requested position, stops and restores looping', async () => {
        vi.useFakeTimers()
        const { song, state } = fakeSong()
        const result = recordByTimeRange(song as any, 32, 34)
        await vi.advanceTimersByTimeAsync(1)
        expect(state.current_song_time).toBe(32)
        expect(state.loop).toBe(false)
        expect(song.continuePlaying).toHaveBeenCalledOnce()
        state.current_song_time = 34
        await vi.advanceTimersByTimeAsync(100)
        await expect(result).resolves.toBe('ok')
        expect(state).toMatchObject({ record_mode: 0, is_playing: false, loop: true })
    })

    it('settles on manual stop and permits the next recording', async () => {
        vi.useFakeTimers()
        const { song, state } = fakeSong()
        const result = recordByTimeRange(song as any, 0, 4)
        const rejection = expect(result).rejects.toThrow('stopped before end_time')
        await vi.advanceTimersByTimeAsync(1)
        state.record_mode = 0
        await vi.advanceTimersByTimeAsync(100)
        await rejection
        expect(state.is_playing).toBe(false)
        const next = recordByTimeRange(song as any, 4, 8)
        await vi.advanceTimersByTimeAsync(1)
        state.current_song_time = 8
        await vi.advanceTimersByTimeAsync(100)
        await expect(next).resolves.toBe('ok')
    })

    it('rejects invalid ranges or existing recordings without changing Live', async () => {
        const { song, state } = fakeSong()
        for (const [start, end] of [[2, 1], [-1, 2], [0, Infinity]]) {
            await expect(recordByTimeRange(song as any, start, end)).rejects.toThrow('finite times')
        }
        state.record_mode = 1
        await expect(recordByTimeRange(song as any, 0, 4)).rejects.toThrow('current recording')
        expect(song.set).not.toHaveBeenCalled()
    })

    it('attempts stop and loop restoration after a connection/read failure', async () => {
        const { song, state } = fakeSong()
        song.get.mockImplementation(async key => {
            if (key === 'current_song_time') throw new Error('connection lost')
            return state[key]
        })
        await expect(recordByTimeRange(song as any, 0, 4)).rejects.toThrow('connection lost')
        expect(state).toMatchObject({ record_mode: 0, is_playing: false, loop: true })
    })
})
