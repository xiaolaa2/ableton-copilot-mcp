import { tool } from '../mcp/decorators/tool.js'
import { z } from 'zod'
import { listResources, loadDevice, ResourceType } from '../utils/browser-utils.js'

class BrowserTools {

    @tool({
        name: 'list_resources',
        description: `Browse one folder of Live resources with bounded pagination and optional name search.
Use user_folders for sidebar Places (third-party sample packs) and user_library for User Library.
Query searches immediate children only: open folders using folder_id. Use is_loadable items for load_device.`,
        paramsSchema: {
            type: z.enum([
                ResourceType.AUDIO_EFFECTS,
                ResourceType.INSTRUMENTS,
                ResourceType.PLUGINS,
                ResourceType.SAMPLES,
                ResourceType.DRUMS,
                ResourceType.MIDI_EFFECTS,
                ResourceType.SOUNDS,
                ResourceType.USER_LIBRARY,
                ResourceType.USER_FOLDERS,
            ]).describe('[string] resources type (use user_folders for sidebar Places / custom sample packs)'),
            folder_id: z.string().optional(),
            query: z.string().max(128).optional(),
            cursor: z.string().optional(),
            limit: z.number().int().min(1).max(100).default(25),
        }
    })
    async listResources({ type, ...options }: { type: ResourceType, folder_id?: string, query?: string, cursor?: string, limit?: number }) {
        return await listResources(type, options)
    }

    @tool({
        name: 'load_device',
        description: `Load a browser device/instrument/plugin (or audio sample onto a MIDI track as a Simpler) onto explicit track_id.
Selection and loading execute together in Live. Returns IDs of new devices; pending dialogs or unverified loads return an uncertain result. Exit hot-swap mode first.`,
        paramsSchema: {
            device_id: z.string().describe('[string] id of device to load'),
            track_id: z.string().describe('[string] explicit target track id'),
        }
    })
    async loadItem(args: { device_id: string, track_id: string, expected_project_rev: string }) {
        return loadDevice(args)
    }
}

export default BrowserTools