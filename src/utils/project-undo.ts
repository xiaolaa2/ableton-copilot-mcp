/** Tools that require the synchronous Remote Script undo extension before writing. */
export const PROJECT_WRITE_TOOLS = new Set([
    'set_song_property',
    'set_song_view_property',
    'set_tracks_property',
    'modify_device_parameter_value',
    'set_track_send',
    'set_chain_property',
    'set_drum_pad_property',
    'create_track',
    'delete_track',
    'duplicate_track',
    'create_midi_clip',
    'create_clips_batch',
    'create_audio_clip',
    'duplicate_clip_to_track',
    'delete_clip',
    'delete_device',
    'load_device',
    'set_clips_property',
    'crop_clip',
    'duplicate_clip_loop',
    'duplicate_clip_region',
    'create_cue_point',
    'delete_cue_point',
])

/** Known native Live API exceptions, verified on Live 12.4.6. No note/state payloads. */
export function projectUndoExceptions(toolName: string, args: Record<string, any>): string[] {
    if (toolName === 'set_tracks_property') {
        return (args.tracks ?? []).flatMap(({ track_id, property }: { track_id: string, property: Record<string, unknown> }) =>
            ['name', 'solo', 'arm', 'implicit_arm', 'fold_state', 'is_showing_chains']
                .filter(key => property[key] !== undefined)
                .map(key => `${track_id}.${key}`))
    }
    if (['set_chain_property', 'set_drum_pad_property'].includes(toolName) && args.property?.solo !== undefined) {
        return [`${args.chain_id ?? args.drum_pad_id}.solo`]
    }
    return []
}
