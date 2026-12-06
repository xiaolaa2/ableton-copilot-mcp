import { z } from 'zod'
import { ableton } from '../ableton.js'
import { ApiError } from '../mcp/error-handler.js'
import { midiOperation } from './midi-operation.js'
import { checkMidiProtocol } from './midi-protocol.js'

export const STRUCTURAL_TOOLS = new Set([
    'create_track',
    'delete_track',
    'duplicate_track',
    'load_device',
    'delete_device',
    'create_midi_clip',
    'create_clips_batch',
    'create_audio_clip',
    'duplicate_clip_to_track',
])
export const projectRevision = z.string().min(1).max(64).describe(
    'rev from get_project_state or the last successful structural edit. Reuse the SAME revision and operation_id on a lost-reply retry. On conflict/expiry, inspect the project and replan.',
)

export async function ensureProjectProtocol() {
    if (!await checkMidiProtocol((name, args) => ableton.internal.sendCommand(name, args))) {
        throw new ApiError(
            'PROJECT_GUARD_UNAVAILABLE',
            'Bundled AbletonJS Remote Script extension is missing or outdated. Run --install-scripts (or call init_ableton_js) and restart Live.',
            409,
            {
                applied: false,
                recovery: 'install_script',
                action: 'Install the bundled Remote Script via --install-scripts or init_ableton_js, restart Ableton Live, then retry.',
            },
        )
    }
}

export async function readProjectState() {
    await ensureProjectProtocol()
    return ableton.internal.sendCommand('copilot_project_read')
}

export async function editProject(operation: string, args: Record<string, any>) {
    const { expected_project_rev, ...payload } = args
    let result
    try {
        result = await ableton.internal.sendCommand('copilot_project_edit', {
            operation, payload, expected_rev: expected_project_rev, operation_id: midiOperation.getStore(),
        })
    } catch (error) {
        throw new ApiError('PROJECT_WRITE_UNCERTAIN', 'The project edit may have applied; its reply was not received.', 409, {
            applied: 'unknown', action: 'Retry only the identical request with the SAME revision and operation_id to retrieve its receipt. If unavailable, inspect the project before replanning.', cause: String(error),
        })
    }
    if (result?.status === 'error') throw new ApiError(result.code, result.message, 409, result)
    if (result?.status !== 'ok') throw new ApiError('PROJECT_WRITE_UNCERTAIN', 'Unexpected project edit response; inspect the project.', 409, { applied: 'unknown' })
    return result
}
