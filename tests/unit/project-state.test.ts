import { describe, expect, it, vi } from 'vitest'
const { send } = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('../../src/ableton.js', () => ({ ableton: { internal: { sendCommand: send } } }))
vi.mock('../../src/main.js', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }))
import { editProject, readProjectState } from '../../src/utils/project-state.js'
import { listResources, ResourceType } from '../../src/utils/browser-utils.js'
import { MIDI_CAPABILITIES } from '../../src/utils/midi-protocol.js'
import { invalidateMidiRevisions } from '../../src/utils/midi-revisions.js'
import { midiOperation } from '../../src/utils/midi-operation.js'

describe('project edit wire protocol', () => {
    it('preserves revision and id verbatim for receipt retrieval after reconnect', async () => {
        send.mockResolvedValue({ status: 'ok', replayed: true, data: { id: 'old' } })
        const result = await midiOperation.run('intent', () => editProject('create_track', { type: 'midi', expected_project_rev: 'original' }))
        expect(send).toHaveBeenLastCalledWith('copilot_project_edit', { operation: 'create_track', payload: { type: 'midi' }, expected_rev: 'original', operation_id: 'intent' })
        expect(result.replayed).toBe(true)
    })
    it('never automatically retries an uncertain transport failure', async () => {
        send.mockClear().mockRejectedValue(new Error('timeout'))
        await expect(editProject('create_track', { type: 'midi', expected_project_rev: 'rev' })).rejects.toMatchObject({ code: 'PROJECT_WRITE_UNCERTAIN', details: { applied: 'unknown' } })
        expect(send).toHaveBeenCalledTimes(1)
    })
    it('retains structured no-write conflicts', async () => {
        send.mockResolvedValue({ status: 'error', code: 'PROJECT_STATE_CONFLICT', message: 'User changed structure', applied: false })
        await expect(editProject('delete_track', { track_id: 't', expected_project_rev: 'rev' })).rejects.toMatchObject({ code: 'PROJECT_STATE_CONFLICT', details: { applied: false } })
    })
    it('reports actionable install guidance when readProjectState or listResources hits an outdated Remote Script', async () => {
        invalidateMidiRevisions()
        send.mockClear().mockRejectedValue(new Error('AttributeError: Internal object has no attribute copilot_midi_protocol'))
        await expect(readProjectState()).rejects.toMatchObject({
            code: 'PROJECT_GUARD_UNAVAILABLE',
            details: { applied: false, recovery: 'install_script' },
        })
        await expect(listResources(ResourceType.PLUGINS)).rejects.toMatchObject({
            code: 'PROJECT_GUARD_UNAVAILABLE',
            details: { applied: false, recovery: 'install_script' },
        })
        expect(send).not.toHaveBeenCalledWith('copilot_project_read', undefined)
        expect(send).not.toHaveBeenCalledWith('copilot_browser_list', expect.anything())

        invalidateMidiRevisions()
        send.mockClear().mockImplementation(async (name: string) => {
            if (name === 'copilot_midi_protocol') return { protocol: 2, capabilities: MIDI_CAPABILITIES }
            if (name === 'copilot_project_read') return { rev: 'p1', tracks: 2, return_tracks: 1 }
            return { items: [], next_cursor: null, total: 0, scope: 'folder_children' }
        })
        await expect(readProjectState()).resolves.toEqual({ rev: 'p1', tracks: 2, return_tracks: 1 })
        await expect(listResources(ResourceType.PLUGINS, { limit: 10 })).resolves.toMatchObject({ scope: 'folder_children' })
    })
})
