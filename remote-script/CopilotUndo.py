"""Synchronous, bounded Live undo groups; never span client round trips."""
from contextlib import contextmanager
import math


class CopilotUndo:
    # Explicit allowlists keep transport, view changes, reads and undo/redo outside groups.
    _UNDO_NAMESPACES = frozenset(('Track', 'Song', 'Clip', 'ClipSlot', 'Device',
                                'DeviceParameter', 'MixerDevice', 'ChainMixerDevice',
                                'Chain', 'DrumChain', 'DrumPad', 'RackDevice',
                                'Scene', 'CuePoint'))
    _TRANSIENT_PROPERTIES = {
        'Song': frozenset(('current_song_time', 'start_time', 'is_playing', 'record_mode',
                           'session_record', 'session_record_status', 'is_counting_in',
                           'exclusive_arm', 'exclusive_solo', 're_enable_automation_enabled')),
        'Track': frozenset(('arm', 'implicit_arm', 'fold_state', 'is_showing_chains')),
        'Clip': frozenset(('is_playing',)),
    }
    _UNDO_COMMANDS = {
        'Song': frozenset(('create_midi_track', 'create_audio_track', 'create_return_track',
                           'delete_track', 'delete_return_track', 'duplicate_track',
                           'create_scene', 'delete_scene', 'duplicate_scene', 'set_or_delete_cue')),
        'Track': frozenset(('create_midi_clip', 'create_audio_clip', 'delete_clip',
                            'duplicate_clip_to_arrangement', 'duplicate_clip_slot',
                            'delete_device', 'duplicate_device', 'insert_device', 'create_take_lane')),
        'ClipSlot': frozenset(('create_clip', 'delete_clip', 'duplicate_clip_to')),
        'Clip': frozenset(('crop', 'duplicate_loop', 'duplicate_region')),
        'Browser': frozenset(('load_item',)),
        'Chain': frozenset(('delete_device',)),
        'DrumChain': frozenset(('delete_device',)),
    }

    @contextmanager
    def _copilot_undo_step(self):
        song = self.ableton.song()
        if not callable(getattr(song, 'begin_undo_step', None)) or not callable(getattr(song, 'end_undo_step', None)):
            raise RuntimeError('PROJECT_UNDO_UNAVAILABLE: Live undo API is unavailable; no changes applied.')
        song.begin_undo_step()
        try:
            yield
        finally:
            song.end_undo_step()

    def _copilot_undo_property(self, prop):
        kind = type(self).__name__
        return kind in self._UNDO_NAMESPACES and prop not in self._TRANSIENT_PROPERTIES.get(kind, ())

    def dispatch(self, payload, connection):
        name = payload.get('name')
        args = payload.get('args') or {}
        grouped = name in self._UNDO_COMMANDS.get(type(self).__name__, ())
        if name == 'set_prop' and isinstance(args, dict):
            grouped = self._copilot_undo_property(args.get('prop'))
        # MIDI guard and batch commands own their groups, after validating their inputs.
        if grouped:
            with self._copilot_undo_step():
                return self._copilot_dispatch(payload, connection)
        return self._copilot_dispatch(payload, connection)

    def copilot_set_properties(self, ns, properties):
        try:
            return self._copilot_set_properties(ns, properties)
        except Exception as error:
            return dict(status='error', code='INVALID_ARGUMENT', applied=False, message=str(error),
                        action='Correct the arguments and reread current properties before retrying.')

    def _copilot_set_properties(self, ns, properties):
        if not isinstance(properties, dict):
            raise ValueError('properties must be an object; no changes applied')
        writes = []
        for prop, value in properties.items():
            if prop.startswith('_'):
                raise ValueError('Private properties are not writable; no changes applied')
            if prop == 'mixer_device' and type(self).__name__ == 'Track':
                if not isinstance(value, dict):
                    raise ValueError('mixer_device must be an object; no changes applied')
                # Resolve and validate all mixer parameters before any mutation.
                from .MixerDevice import MixerDevice
                mixer = ns.mixer_device
                handler = MixerDevice(self.ableton, self.socket)
                for key, new_value in value.items():
                    if key not in ('volume', 'panning', 'track_activator', 'left_split_stereo',
                                   'right_split_stereo', 'panning_mode'):
                        raise ValueError('Unsupported mixer property: ' + key)
                    parameter = getattr(mixer, key)
                    if key == 'panning_mode':
                        if new_value not in ('stereo', 'stereo_split'):
                            raise ValueError('Invalid panning_mode; no changes applied')
                        writes.append((handler, mixer, key, new_value, True, 'mixer_device.' + key))
                    else:
                        if not parameter.is_enabled:
                            raise ValueError('Mixer parameter is disabled: ' + key)
                        if not isinstance(new_value, (int, float)) or not math.isfinite(new_value) or not parameter.min <= new_value <= parameter.max:
                            raise ValueError('Mixer parameter out of range: ' + key)
                        writes.append((None, parameter, 'value', new_value, True, 'mixer_device.' + key))
            else:
                # Catch missing/read-only-by-layout properties before starting the group.
                if not hasattr(ns, prop) and not callable(getattr(self, 'set_' + prop, None)):
                    raise ValueError('Unknown property: ' + prop + '; no changes applied')
                writes.append((self, ns, prop, value, self._copilot_undo_property(prop), prop))
        applied = []
        attempted = []
        failed = []

        def apply(items):
            for handler, target, prop, value, _, label in items:
                attempted.append(label)
                try:
                    if handler is None:
                        setattr(target, prop, value)
                    else:
                        handler.set_prop(target, prop, value)
                    applied.append(attempted[-1])
                except Exception as error:
                    failed.append(label)
                    raise RuntimeError('Property write failed at %s; already applied: %s. '
                                       'Read current values before retrying; Live Undo can revert supported edits. %s'
                                       % (prop, ', '.join(applied) or 'none', error)) from error

        persistent = [write for write in writes if write[4]]
        transient = [write for write in writes if not write[4]]
        try:
            if persistent:
                with self._copilot_undo_step():
                    apply(persistent)
            apply(transient)
        except Exception as error:
            return dict(status='partial' if applied else 'error', code='PROPERTY_WRITE_INCOMPLETE',
                        applied='unknown' if attempted else False, applied_fields=applied,
                        failed_field=failed[-1] if failed else None, message=str(error),
                        action='Read current values before retrying. Some edits may already be applied; Undo only restores supported properties.')
        return dict(status='ok')

    def copilot_create_arrangement_midi_clip(self, ns, start_time, length):
        """Live 11/12.0 fallback: staging + duplicate + cleanup form one undo step."""
        if not math.isfinite(length) or length <= 0 or not math.isfinite(start_time) or start_time < 0:
            raise ValueError('Invalid MIDI clip length or position; no changes applied')
        slot = next((slot for slot in ns.clip_slots if not slot.has_clip), None)
        if slot is None:
            raise ValueError('No empty Session clip slot available. Add an empty scene; existing clips were preserved.')
        from .Clip import Clip
        with self._copilot_undo_step():
            slot.create_clip(length)
            temporary = slot.clip
            try:
                result = ns.duplicate_clip_to_arrangement(temporary, start_time)
            finally:
                if slot.has_clip and slot.clip == temporary:
                    slot.delete_clip()
            return Clip.serialize_clip(result)
