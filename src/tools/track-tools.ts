import { editMidiState, expectedRevision } from '../utils/midi-state.js'
import { z } from 'zod'
import { tool } from '../mcp/decorators/tool.js'
import { commomProp, TrackGettableProps, TrackSettableProp } from '../types/zod-types.js'
import { batchModifyTrackProp, getTrackProps } from '../utils/obj-utils.js'
import { Result } from '../utils/common.js'
import { getTrackById, getClipById } from '../utils/obj-utils.js'
import { getDeviceParamterProps, modifyDeviceParameterVal } from '../utils/obj-utils.js'
import { ErrorTypes } from '../mcp/error-handler.js'
import { ableton } from '../ableton.js'
import { getNotes } from '../utils/clip-utils.js'
import { editProject } from '../utils/project-state.js'

class TrackTools {

    @tool({
        name: 'get_track_properties',
        description: 'Get track properties. Set desired property names to true in properties, or omit properties to read basic track metadata.',
        paramsSchema: {
            track_id: z.string(),
            properties: TrackGettableProps.optional().describe('Properties to fetch (set keys to true; omit for basic track info)'),
        }
    }) async getTracksProperty({ track_id, properties }: { track_id: string, properties?: z.infer<typeof TrackGettableProps> }) {
        const track = getTrackById(track_id)
        const effectiveProps = properties ?? {
            name: true,
            color: true,
            mute: true,
            solo: true,
            arm: true,
            has_midi_input: true,
            has_audio_input: true,
        }
        return await getTrackProps(track, effectiveProps)
    }

    @tool({
        name: 'create_midi_clip',
        description: 'Creates an empty MIDI clip on the track and returns the created clip information',
        paramsSchema: {
            track_id: z.string(),
            length: z.number().positive().describe('Length is given in beats and must be a greater value than 0.0.'),
            time: commomProp.time.min(0),
        }
    })
    async createEmptyMidiClip(args: { track_id: string, length: number, time: number, expected_project_rev: string }) {
        return editProject('create_midi_clip', args)
    }

    @tool({
        name: 'set_tracks_property',
        description: 'Batch set track properties. Undo groups each track including its mixer values. Live API name/solo and arm/view states are not restored by Undo; undo_excluded reports them.',
        paramsSchema: {
            tracks: z.array(z.object({
                track_id: z.string().describe('get track id by get_all_tracks'),
                property: TrackSettableProp,
            }))
        }
    })
    async setTracksProperty({ tracks }: { tracks: { track_id: string, property: z.infer<typeof TrackSettableProp> }[] }) {
        return batchModifyTrackProp(tracks)
    }

    @tool({
        name: 'duplicate_clip_to_track',
        description: 'duplicate clip to track and return the duplicated clip information',
        paramsSchema: {
            clip_id: z.string(),
            track_id: z.string(),
            time: z.number(),
        }
    })
    async duplicateClipToTrack(args: { clip_id: string, track_id: string, time: number, expected_project_rev: string }) {
        return editProject('duplicate_clip_to_track', args)
    }

    @tool({
        name: 'delete_clip',
        description: 'Delete a clip. MIDI clips require expected_rev from a full get_clip_notes read. User changes cause a conflict; reread and replan.',
        paramsSchema: {
            track_id: z.string(),
            clip_id: z.string(),
            expected_rev: expectedRevision.optional(),
        }
    })
    async deleteClipById({ track_id, clip_id, expected_rev }: { track_id: string, clip_id: string, expected_rev?: string }) {
        const clip = getClipById(clip_id)
        if (expected_rev || await clip.get('is_midi_clip', false)) {
            return editMidiState(clip, expected_rev!, 'delete', { track_id })
        }
        const track = getTrackById(track_id)
        await track.deleteClip(clip_id)
        return Result.ok()
    }

    @tool({
        name: 'delete_device',
        description: 'Delete a device by device_id, after checking it belongs to track_id. Reread IDs after Undo/Redo.',
        paramsSchema: {
            track_id: z.string(),
            device_id: z.string(),
        }
    })
    async deleteDeviceById(args: { track_id: string, device_id: string, expected_project_rev: string }) {
        return editProject('delete_device', args)
    }

    @tool({
        name: 'get_track_overview',
        description: `One-call summary of what's actually on one or more tracks: name, type (midi/audio), mute/solo,
loaded device names, and every arrangement clip's id/name/start_time/end_time/length/note_count - sorted by start time.
Omit track_ids for every track in the song. Use this first when picking up a session, instead of chaining
get_all_tracks + get_track_properties + get_clip_notes just to see what's already built.`,
        paramsSchema: {
            track_ids: z.array(z.string()).optional().describe('omit for every track in the song'),
        }
    })
    async getTrackOverview({ track_ids }: { track_ids?: string[] }) {
        let ids = track_ids
        if (!ids) {
            const tracks = await ableton.song.get('tracks')
            ids = tracks.map(t => t.raw.id)
        }

        return Promise.all(ids.map(async (track_id) => {
            try {
                const track = getTrackById(track_id)
                const props = await getTrackProps(track, {
                    name: true,
                    has_midi_input: true,
                    has_audio_input: true,
                    mute: true,
                    solo: true,
                    devices: true,
                    arrangement_clips: true,
                } as any)

                const devices = (props.devices ?? []) as { name: string }[]
                const clips = (props.arrangement_clips ?? []) as { id: string, name: string, start_time: number, end_time: number }[]

                const clipsWithNoteCount = await Promise.all(clips.map(async (clip) => {
                    let note_count: number | null = null
                    let note_error: string | undefined
                    try {
                        const clipObj = getClipById(clip.id)
                        if (await clipObj.get('is_midi_clip', false)) {
                            const notes = await getNotes(clipObj, 0, 128, 0, 99999999999999)
                            note_count = notes.length
                        }
                    } catch (error) {
                        note_error = String(error)
                    }
                    return {
                        id: clip.id,
                        name: clip.name,
                        start_time: clip.start_time,
                        end_time: clip.end_time,
                        length: clip.end_time - clip.start_time,
                        note_count,
                        ...(note_error ? { note_error } : {}),
                    }
                }))
                clipsWithNoteCount.sort((a, b) => a.start_time - b.start_time)

                return {
                    track_id,
                    ...(props.read_status ? { read_status: props.read_status, errors: props.errors } : {}),
                    name: props.name,
                    type: props.has_midi_input ? 'midi' : (props.has_audio_input ? 'audio' : 'other'),
                    mute: props.mute,
                    solo: props.solo,
                    devices: devices.map(d => d.name),
                    arrangement_clips: clipsWithNoteCount,
                }
            } catch (error) {
                return { track_id, error: error instanceof Error ? error.message : String(error) }
            }
        }))
    }

    @tool({
        name: 'create_clips_batch',
        description: `Batch version of create_midi_clip - creates multiple empty MIDI clips across one or more tracks
in one call. Each entry is isolated - one failure doesn't fail the rest of the batch.`,
        paramsSchema: {
            clips: z.array(z.object({
                track_id: z.string(),
                length: z.number().positive().describe('Length is given in beats and must be a greater value than 0.0.'),
                time: commomProp.time.min(0),
            })).min(1).max(128)
        }
    })
    async createClipsBatch(args: { clips: { track_id: string, length: number, time: number }[], expected_project_rev: string }) {
        return editProject('create_clips_batch', args)
    }

    @tool({
        name: 'get_track_sends',
        description: `Get a track's send levels to each return track. Returns one entry per return track (index 0 =
Return A, 1 = Return B, ...), with the send's device parameter properties (including 'value', the raw 0-1 float - see
set_track_send's description for how that maps to dB).`,
        paramsSchema: {
            track_id: z.string(),
        }
    })
    async getTrackSends({ track_id }: { track_id: string }) {
        const track = getTrackById(track_id)
        const mixerDevice = await track.get('mixer_device')
        const sends = await mixerDevice.get('sends')
        return Promise.all(sends.map((send, index) => getDeviceParamterProps(send).then(props => ({ index, ...props }))))
    }

    @tool({
        name: 'set_track_send',
        description: `Set a track's send level to a return track. 'value' is the raw 0-1 float the underlying device
parameter uses, not a dB value directly - the mapping is non-linear and much steeper than it looks (roughly
dB ~= 52.93 * log10(value) - 3.39), so e.g. 0.2 is already down around -40dB, not a gentle touch of send. Get
send_index and the parameter's min/max from get_track_sends first.`,
        paramsSchema: {
            track_id: z.string(),
            send_index: z.number().describe('[int] index into the sends array from get_track_sends, e.g. 0 = Return A'),
            value: z.number(),
        }
    })
    async setTrackSend({ track_id, send_index, value }: { track_id: string, send_index: number, value: number }) {
        const track = getTrackById(track_id)
        const mixerDevice = await track.get('mixer_device')
        const sends = await mixerDevice.get('sends')
        const send = sends[send_index]
        if (!send) {
            throw ErrorTypes.INVALID_ARGUMENT(`send_index ${send_index} is out of range (track has ${sends.length} send(s))`)
        }
        await modifyDeviceParameterVal(send, value)
        return Result.ok()
    }

    @tool({
        name: 'create_audio_clip',
        description: `Create audio clip on track.
        Given an absolute path to a valid audio file in a supported format, 
        creates an audio clip that references the file at the specified position in the arrangement view.
        Prints an error if:
        - The track is not an audio track
        - The track is frozen
        - The track is being recorded into`,
        paramsSchema: {
            track_id: z.string(),
            file_path: z.string().describe('absolute path to audio file'),
            position: z.number().min(0).max(1576800).describe('position in beats'),
        }
    })
    async createAudioClip(args: { track_id: string, file_path: string, position: number, expected_project_rev: string }) {
        return editProject('create_audio_clip', args)
    }
}

export default TrackTools
