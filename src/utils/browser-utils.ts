import { editProject, ensureProjectProtocol } from './project-state.js'
import { ableton } from '../ableton.js'

export enum ResourceType {
    AUDIO_EFFECTS = 'audio_effects',
    INSTRUMENTS = 'instruments',
    PLUGINS = 'plugins',
    DRUMS = 'drums',
    SAMPLES = 'samples',
    MIDI_EFFECTS = 'midi_effects',
    SOUNDS = 'sounds',
    USER_LIBRARY = 'user_library',
    USER_FOLDERS = 'user_folders',
}

export async function loadDevice(args: { device_id: string, track_id: string, expected_project_rev: string }) {
    return editProject('load_device', args)
}

export async function listResources(type: ResourceType, options: { folder_id?: string, query?: string, cursor?: string, limit?: number } = {}) {
    await ensureProjectProtocol()
    return ableton.internal.sendCommand('copilot_browser_list', { category: type, ...options })
}
