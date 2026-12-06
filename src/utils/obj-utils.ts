import { RawTrack, Track } from 'ableton-js/ns/track'
import {
    ChainGettableProperties, ChainSettableProp, DrumPadGettableProperties, DrumPadSettableProp,
    ClipGettableProp,
    ClipSettableProp, ClipSlotGettableProperties, DeviceGettableProperties, DeviceParameterGettableProperties, MixerDeviceGettableProp, SceneGettableProperties,
    SongSettableProp, SongViewGettableProps, SongViewSettableProp, TrackGettableProps, TrackSettableProp
} from '../types/zod-types.js'
import { z } from 'zod'
import { Clip, RawClip } from 'ableton-js/ns/clip'
import { Song } from 'ableton-js/ns/song'
import { ableton } from '../ableton.js'
import { Namespace } from 'ableton-js/ns/index'
import { DeviceParameter, RawDeviceParameter } from 'ableton-js/ns/device-parameter'
import { Device, RawDevice } from 'ableton-js/ns/device'
import { Chain, RawChain } from 'ableton-js/ns/chain'
import { DrumPad, RawDrumPad } from 'ableton-js/ns/drum-pad'
import { DrumChain } from 'ableton-js/ns/drum-chain'
import { MixerDevice } from 'ableton-js/ns/mixer-device'
import { ChainMixerDevice } from 'ableton-js/ns/chain-mixer-device'
import { logger } from '../main.js'
import { CuePoint } from 'ableton-js/ns/cue-point'
import { Scene } from 'ableton-js/ns/scene'
import { ClipSlot } from 'ableton-js/ns/clip-slot'
import { RawBrowserItem, BrowserItem } from 'ableton-js/ns/browser-item'
import { ApiError, ErrorTypes } from '../mcp/error-handler.js'
import { getAllNotes } from './clip-utils.js'
import { Note, NoteExtended } from 'ableton-js/util/note'
import { Application } from 'ableton-js/ns/application'

const NOTE_FIELD_ABBREVIATIONS: Record<string, string> = {
    note_id: 'id',
    pitch: 'p',
    start_time: 't',
    duration: 'd',
    velocity: 'v',
    mute: 'm',
    probability: 'pr',
    release_velocity: 'rv',
    velocity_deviation: 'vd'
}

function abbreviateNoteFields(note: Record<string, any>): Record<string, any> {
    const result: Record<string, any> = {}
    for (const [key, value] of Object.entries(note)) {
        const abbrevKey = NOTE_FIELD_ABBREVIATIONS[key] || key
        result[abbrevKey] = value
    }
    return result
}

export async function modifyObjProps<T extends Namespace<any, any, SP, any>, SP>(
    obj: T,
    property: Partial<SP>,
    zodSchema: z.ZodObject<z.ZodRawShape, 'strip', z.ZodTypeAny, any, any>
) {
    const properties = Object.fromEntries(Object.entries(property as object)
        .filter(([key, value]) => key in zodSchema.shape && value !== undefined))
    if (!Object.keys(properties).length) return
    // One synchronous Remote Script command per object, including nested track mixer values.
    // The script excludes view/transport properties from undo grouping.
    let result
    try { result = await obj.sendCommand('copilot_set_properties', { properties }) }
    catch (error) {
        throw new ApiError('PROPERTY_WRITE_UNCERTAIN', `Property write reply failed: ${String(error)}`, 409, {
            applied: 'unknown', action: 'Read current values before any retry; some changes may already have applied.',
        })
    }
    if (result && result.status !== 'ok') throw new ApiError(result.code, result.message, 409, result)
    return result
}

export async function getObjProps<
    T extends Namespace<any, any, any, any>,
    S extends z.ZodObject<z.ZodRawShape, 'strip', z.ZodTypeAny, any, any>
>(
    obj: T,
    scheme: S | Record<string, boolean>
): Promise<z.infer<S>> {
    const result: Record<string, any> = {}
    const errors: Record<string, string> = {}
    const promiseResults: Promise<void>[] = []

    // Get all property names to fetch
    const propertyKeys = scheme instanceof z.ZodObject
        ? Object.keys(scheme.shape)
        : Object.keys(scheme).filter(key => scheme[key] === true)

    // Create a promise for each property
    for (const key of propertyKeys) {
        const promise = obj.get(key)
            .then((value) => {
                result[key] = value
            })
            .catch((err) => {
                const errorMessage = err instanceof Error ? err.message : String(err)
                logger.warn(`Failed to get property "${key}": ${errorMessage}`)
                errors[key] = errorMessage
            })

        promiseResults.push(promise)
    }

    // Wait for all promises to complete
    await Promise.all(promiseResults)

    // Log summary if there were errors
    const errorCount = Object.keys(errors).length
    if (errorCount > 0) {
        logger.warn(`Failed to get ${errorCount} properties: ${Object.keys(errors).join(', ')}`)
    }

    if (errorCount === propertyKeys.length && errorCount) {
        throw new ApiError('PROPERTY_READ_FAILED', 'Could not read any requested properties; the object may have been deleted or recreated.', 409, {
            errors, action: 'Reread the parent object list for fresh IDs and retry the read.',
        })
    }
    if (errorCount) {
        result.read_status = 'partial'
        result.errors = errors
    }
    return result as z.infer<S>
}

/**
 * modify track property
 */
export function modifyTrackProp(track: Track, property: z.infer<typeof TrackSettableProp>) {
    return modifyObjProps(track, property, TrackSettableProp)
}

export async function batchModifyTrackProp(tracks: { track_id: string, property: z.infer<typeof TrackSettableProp> }[]) {
    const results = await Promise.all(tracks.map(async ({ track_id, property }) => {
        try {
            await modifyTrackProp(new Track(ableton, getRawTrackById(track_id)), property)
            return { track_id, status: 'ok' as const }
        } catch (error) {
            return { track_id,
                status: error instanceof ApiError && error.details?.status === 'partial' ? 'partial' : 'error',
                ...(error instanceof ApiError ? error.toResponse() : { code: 'PROPERTY_WRITE_UNCERTAIN', message: String(error), details: { applied: 'unknown' } }) }
        }
    }))
    const status = results.every(r => r.status === 'ok') ? 'ok' : results.some(r => r.status === 'ok' || r.status === 'partial') ? 'partial' : 'error'
    return { status, results }
}

export async function getTrackProps(
    track: Track,
    scheme: z.infer<typeof TrackGettableProps>
) {
    const props = await getObjProps(track, scheme)
    for (const key of Object.keys(props)) {
        const typedKey = key as keyof typeof props
        const value = props[typedKey]
        if (Array.isArray(value) && value.length > 0) {
            if (key === 'devices') {
                props[typedKey] = (value as Device[]).map(device => device.raw)
            } else if (value[0] instanceof Clip) {
                props[typedKey] = value.map(clip => clip.raw)
            }
        } else if (value instanceof MixerDevice) {
            props[typedKey] = await getMixerDeviceProps(value)
        }
    }
    return props
}

/**
 * modify clip property
 */
export function modifyClipProp(clip: Clip, property: z.infer<typeof ClipSettableProp>) {
    return modifyObjProps(clip, property, ClipSettableProp)
}

export async function batchModifyClipProp(clips: { clip_id: string, property: z.infer<typeof ClipSettableProp> }[]) {
    const promises = clips.map(async ({ clip_id, property }) => {
        const clip = await getClipById(clip_id)
        await modifyClipProp(clip, property)
    })
    await Promise.all(promises)
}

export async function getClipProps(
    clip: Clip,
    scheme: z.infer<typeof ClipGettableProp>
) {
    const { notes, selected_notes, ...properties } = scheme
    const res = await getObjProps(clip, properties)
    if (notes) res.notes = (await getAllNotes(clip)).map(abbreviateNoteFields)
    if (selected_notes) res.selected_notes = (await clip.getSelectedNotesExtended()).map(abbreviateNoteFields)
    return res
}

/**
 * get song property
 */
export async function getSongProperties(
    song: Song,
    scheme: Record<string, boolean> | z.ZodObject<z.ZodRawShape, 'strip', z.ZodTypeAny, any, any>
) {
    const props = await getObjProps(song, scheme)
    for (const key of Object.keys(props)) {
        const typedKey = key as keyof typeof props
        const value = props[typedKey]
        if (Array.isArray(value) && value.length > 0) {
            const firstValue = value[0]
            if (firstValue instanceof Track) {
                props[typedKey] = (value as Track[]).map(track => track.raw)
            } else if (firstValue instanceof CuePoint) {
                props[typedKey] = (value as CuePoint[]).map(cuePoint => cuePoint.raw)
            } else if (firstValue instanceof Scene) {
                props[typedKey] = await Promise.all((value as Scene[]).map(scene => getSceneProps(scene)))
            }
        } else if (value instanceof Track) {
            props[typedKey] = value.raw
        }
    }
    return props
}

export async function getSongViewProps(
    song: Song,
    scheme: z.infer<typeof SongViewGettableProps>
) {
    const props = await getObjProps(song.view, scheme)

    if (scheme.detail_clip && (props.detail_clip === null || props.detail_clip === undefined)) {
        throw ErrorTypes.ABLETON_ERROR('No clip is currently selected in Detail View (Piano Roll). Select a clip in Ableton Live first.')
    }

    for (const key of Object.keys(props)) {
        const typedKey = key as keyof typeof props
        const value = props[typedKey]
        if (value instanceof Track) {
            props[typedKey] = value.raw
        } else if (value instanceof Scene) {
            props[typedKey] = value.raw
        } else if (value instanceof ClipSlot) {
            props[typedKey] = value.raw
        } else if (value instanceof Clip) {
            props[typedKey] = value.raw
        } else if (value instanceof DeviceParameter) {
            props[typedKey] = await getDeviceParamterProps(value)
        }
    }
    return props
}

export async function getDeviceParamterProps(parameter: DeviceParameter) {
    // Live rejects value_items on continuous parameters; this is expected, not a read failure.
    const isQuantized = await parameter.get('is_quantized')
    const fields = Object.fromEntries(Object.keys(DeviceParameterGettableProperties.shape)
        .filter(key => key !== 'is_quantized' && (key !== 'value_items' || isQuantized))
        .map(key => [key, true]))
    const props = await getObjProps(parameter, fields)
    return {
        ...props,
        is_quantized: isQuantized,
        id: parameter.raw.id
    }
}

/**
 * get device propertys
 */
export async function getDeviceProps(
    device: Device,
    schema: z.infer<typeof DeviceGettableProperties>
) {
    const props = await getObjProps(device, schema)
    for (const key of Object.keys(props)) {
        const typedKey = key as keyof typeof props
        const value = props[typedKey]
        if (Array.isArray(value) && value.length > 0) {
            const firstValue = value[0]
            if (firstValue instanceof DeviceParameter) {
                props[typedKey] = await Promise.all((value as DeviceParameter[]).map(parameter => {
                    return getDeviceParamterProps(parameter)
                }))
            } else if (firstValue instanceof Chain || firstValue instanceof DrumChain) {
                props[typedKey] = (value as Chain[]).map(chain => chain.raw)
            } else if (firstValue instanceof DrumPad) {
                props[typedKey] = (value as DrumPad[]).map(pad => pad.raw)
            }
        } else if (value instanceof Chain) {
            props[typedKey] = value.raw
        }
    }
    return props
}

/**
 * Get raw chain object
 * @param id Chain ID
 * @returns Raw chain object
 */
export function getRawChainById(id: string): RawChain {
    if (!id) {
        throw ErrorTypes.INVALID_ARGUMENT('Chain ID is required')
    }

    return {
        id: id,
        name: '',
        color: null,
        mute: false,
        solo: false,
    }
}

export function getChainById(id: string) {
    const rawChain = getRawChainById(id)
    return new Chain(ableton, rawChain)
}

/**
 * get chain propertys
 */
export async function getChainProps(
    chain: Chain,
    schema: z.infer<typeof ChainGettableProperties>
) {
    const props = await getObjProps(chain, schema)
    for (const key of Object.keys(props)) {
        const typedKey = key as keyof typeof props
        const value = props[typedKey]
        if (Array.isArray(value) && value.length > 0) {
            if (key === 'devices') {
                props[typedKey] = (value as Device[]).map(device => device.raw)
            }
        } else if (value instanceof ChainMixerDevice) {
            const mixer = await getObjProps(value, { volume: true, panning: true, sends: true, chain_activator: true })
            for (const [name, parameter] of Object.entries(mixer)) {
                if (parameter instanceof DeviceParameter) mixer[name] = await getDeviceParamterProps(parameter)
                else if (Array.isArray(parameter)) mixer[name] = await Promise.all(parameter.map(getDeviceParamterProps))
            }
            props[typedKey] = mixer
        }
    }
    return props
}

export function modifyChainProp(chain: Chain, property: z.infer<typeof ChainSettableProp>) {
    return modifyObjProps(chain, property, ChainSettableProp)
}

/**
 * Get raw drum pad object
 * @param id Drum pad ID
 * @returns Raw drum pad object
 */
export function getRawDrumPadById(id: string): RawDrumPad {
    if (!id) {
        throw ErrorTypes.INVALID_ARGUMENT('Drum pad ID is required')
    }

    return {
        id: id,
        name: '',
        note: null,
        mute: false,
        solo: false,
    }
}

export function getDrumPadById(id: string) {
    const rawDrumPad = getRawDrumPadById(id)
    return new DrumPad(ableton, rawDrumPad)
}

/**
 * get drum pad propertys
 */
export async function getDrumPadProps(
    drumPad: DrumPad,
    schema: z.infer<typeof DrumPadGettableProperties>
) {
    const props = await getObjProps(drumPad, schema)
    for (const key of Object.keys(props)) {
        const typedKey = key as keyof typeof props
        const value = props[typedKey]
        if (Array.isArray(value) && value.length > 0) {
            const firstValue = value[0]
            if (firstValue instanceof Chain || firstValue instanceof DrumChain) {
                props[typedKey] = (value as Chain[]).map(chain => chain.raw)
            }
        }
    }
    return props
}

export function modifyDrumPadProp(drumPad: DrumPad, property: z.infer<typeof DrumPadSettableProp>) {
    return modifyObjProps(drumPad, property, DrumPadSettableProp)
}

/**
 * modify song propertys
 */
export function modifySongProp(song: Song, property: z.infer<typeof SongSettableProp>) {
    return modifyObjProps(song, property, SongSettableProp)
}

/**
 * modify song view propertys
 */
export function modifySongViewProp(song: Song, property: z.infer<typeof SongViewSettableProp>) {
    return modifyObjProps(song.view, property, SongViewSettableProp)
}

export async function modifyDeviceParameterVal(parameter: DeviceParameter, value: any) {
    const isEnabled = await parameter.get('is_enabled')
    const name = await parameter.get('name')
    if (!isEnabled) {
        throw new Error(`parameter ${name} is disabled`)
    }
    const max = await parameter.get('max')
    const min = await parameter.get('min')
    if (value > max || value < min) {
        throw new Error(`parameter ${name} value ${value} is out of range (min: ${min}, max: ${max})`)
    }
    await modifyObjProps(parameter, { value }, z.object({ value: z.number().finite() }))
}

export async function getMixerDeviceProps(device: MixerDevice) {
    const props = await getObjProps(device, MixerDeviceGettableProp)
    for (const key of Object.keys(props)) {
        const typedKey = key as keyof typeof props
        const value = props[typedKey]
        if (value instanceof DeviceParameter) {
            props[typedKey] = value.raw
        }
    }
    return props
}

export async function getSceneProps(scene: Scene) {
    const props = await getObjProps(scene, SceneGettableProperties)
    for (const key of Object.keys(props)) {
        const typedKey = key as keyof typeof props
        const value = props[typedKey]
        if (Array.isArray(value) && value.length > 0) {
            const firstValue = value[0]
            if (firstValue instanceof ClipSlot) {
                props[typedKey] = value.map((clipSlot) => (clipSlot as ClipSlot).raw)
            } else {
                props[typedKey] = value
            }
        } else {
            props[typedKey] = value
        }
    }
    return props
}

export async function getClipSlotProps(clipSlot: ClipSlot) {
    const props = await getObjProps(clipSlot, ClipSlotGettableProperties)
    for (const key of Object.keys(props)) {
        const typedKey = key as keyof typeof props
        const value = props[typedKey]
        if (value instanceof Clip) {
            props[typedKey] = value.raw
        } else {
            props[typedKey] = value
        }
    }
    return props
}
/**
 * Get raw Track object
 * @param trackId Track ID
 * @returns Raw Track object
 */

export function getRawTrackById(trackId: string): RawTrack {
    if (!trackId) {
        throw ErrorTypes.INVALID_ARGUMENT('Track ID is required')
    }

    return {
        id: trackId,
        name: '',
        color: 0,
        color_index: 0,
        type: 'midi',
        is_grouped: false,
        mute: false,
        solo: false,
    }
}
/**
 * Get Track object
 * @param trackId Track ID
 * @returns Track object
 */

export function getTrackById(trackId: string): Track {
    const rawTrack = getRawTrackById(trackId)
    return new Track(ableton, rawTrack)
}
/**
 * Get raw Clip object
 * @param clipId Clip ID
 * @returns Raw Clip object
 */

export function getRawClipById(clipId: string): RawClip {
    if (!clipId) {
        throw ErrorTypes.INVALID_ARGUMENT('Clip ID is required')
    }

    return {
        id: clipId,
        name: '',
        color: 0,
        color_index: 0,
        is_audio_clip: false,
        is_midi_clip: false,
        start_time: 0,
        end_time: 0,
        muted: false,
    }
}
/**
 * Get Clip object
 * @param clipId Clip ID
 * @returns Clip object
 */

export function getClipById(clipId: string): Clip {
    const rawClip = getRawClipById(clipId)
    return new Clip(ableton, rawClip)
}
/**
 * Get raw browser item object
 * @param id Item ID
 * @returns Raw browser item object
 */

export function getRawBrowserItemById(id: string): RawBrowserItem {
    if (!id) {
        throw ErrorTypes.INVALID_ARGUMENT('Browser item ID is required')
    }

    return {
        id: id,
        children: [],
        name: '',
        is_loadable: false,
        is_selected: false,
        is_device: false,
        is_folder: false,
        source: '',
        uri: '',
    }
}
/**
 * Get browser item object
 * @param id Item ID
 * @returns Browser item object
 */

export function getBrowserItemById(id: string) {
    const rawBrowserItem = getRawBrowserItemById(id)
    return new BrowserItem(ableton, rawBrowserItem)
}
/**
 * Get raw device object
 * @param id Device ID
 * @returns Raw device object
 */

export function getRawDeviceById(id: string): RawDevice {
    if (!id) {
        throw ErrorTypes.INVALID_ARGUMENT('Device ID is required')
    }

    return {
        id: id,
        name: '',
        type: 'undefined',
        class_name: '',
    }
}
/**
 * Get raw device parameter object
 * @param id Parameter ID
 * @returns Raw device parameter object
 */

export function getRawDeviceParameterById(id: string): RawDeviceParameter {
    if (!id) {
        throw ErrorTypes.INVALID_ARGUMENT('Device parameter ID is required')
    }

    return {
        id: id,
        name: '',
        value: 0,
        is_quantized: false,
    }
}
/**
 * Get device parameter object
 * @param id Parameter ID
 * @returns Device parameter object
 */

export function getDeviceParameterById(id: string) {
    const rawDeviceParameter = getRawDeviceParameterById(id)
    return new DeviceParameter(ableton, rawDeviceParameter)
}

/**
 * Get device object
 * @param id Device ID
 * @returns Device object
 */
export function getDeviceById(id: string) {
    const rawDevice = getRawDeviceById(id)
    return new Device(ableton, rawDevice)
}

/**
 * Check if a note is an extended note
 * @param note Note object
 * @returns Returns true if it's an extended note, false otherwise
 */
export function isNoteExtended(note: Note | NoteExtended): boolean {
    return (note as NoteExtended).note_id !== undefined
}

/**
 * Convert a NoteExtended object to a Note object
 * @param note NoteExtended object
 * @returns Note object
 */
export function NoteExtendedToNote(note: NoteExtended): Note {
    return {
        pitch: note.pitch,
        time: note.start_time,
        duration: note.duration,
        velocity: note.velocity,
        muted: note.mute,
    }
}

export function NoteToNoteExtended(note: Note): NoteExtended {
    return {
        pitch: note.pitch,
        start_time: note.time,
        duration: note.duration,
        velocity: note.velocity,
        mute: note.muted,
        probability: 1.0,
        release_velocity: 64,
        velocity_deviation: 0,
        note_id: 0,
    }
}

export function isNoteExtendedArray(notes: (Note | NoteExtended)[]): notes is NoteExtended[] {
    return notes.length > 0 && isNoteExtended(notes[0])
}

/**
 * get application properties
 */
export async function getAppProperties(
    application: Application,
    scheme: Record<string, boolean> | z.ZodObject<z.ZodRawShape, 'strip', z.ZodTypeAny, any, any>
) {
    const props = await getObjProps(application, scheme)
    // Application properties are simple values, no need for special processing like tracks or scenes
    return props
}
