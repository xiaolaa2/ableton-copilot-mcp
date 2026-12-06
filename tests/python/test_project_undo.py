"""Verify undo boundaries, failure closure, and old-Live staging behavior."""
import importlib.util
import pathlib
import sys
import types
import unittest
from unittest.mock import Mock

root = pathlib.Path(__file__).parents[2]
package = types.ModuleType('undo_test')
package.__path__ = [str(root / 'remote-script')]
sys.modules['undo_test'] = package
spec = importlib.util.spec_from_file_location('undo_test.CopilotUndo', root / 'remote-script/CopilotUndo.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class Handler(module.CopilotUndo):
    def __init__(self):
        self.song = types.SimpleNamespace(begin_undo_step=Mock(), end_undo_step=Mock())
        self.ableton = types.SimpleNamespace(song=lambda: self.song)
        self.socket = None
        self._copilot_dispatch = Mock(return_value='result')
    def set_prop(self, ns, prop, value):
        if prop == 'bad':
            raise ValueError('read only')
        setattr(ns, prop, value)

Track = type('Track', (Handler,), {})
Song = type('Song', (Handler,), {})
SongView = type('SongView', (Handler,), {})
Clip = type('Clip', (Handler,), {})

class UndoTests(unittest.TestCase):
    def test_command_boundaries_and_exclusions(self):
        for kind, command, args, grouped in [
            (Track, 'delete_device', {}, True), (Track, 'create_midi_clip', {}, True),
            (Track, 'set_prop', {'prop': 'mute'}, True), (Track, 'set_prop', {'prop': 'arm'}, False),
            (Song, 'undo', {}, False), (Song, 'redo', {}, False), (Song, 'start_playing', {}, False),
            (Song, 'set_prop', {'prop': 'current_song_time'}, False),
            (Song, 'set_prop', {'prop': 'tempo'}, True),
            (SongView, 'set_prop', {'prop': 'selected_track'}, False),
            (Clip, 'copilot_midi_edit', {}, False), (Clip, 'copilot_midi_read', {}, False),
            (Clip, 'get_prop', {'prop': 'name'}, False),
        ]:
            with self.subTest(command=command, args=args):
                handler = kind()
                handler.dispatch({'name': command, 'args': args}, None)
                self.assertEqual(handler.song.begin_undo_step.call_count, int(grouped))
                self.assertEqual(handler.song.end_undo_step.call_count, int(grouped))

    def test_end_called_on_native_failure(self):
        handler = Track()
        handler._copilot_dispatch.side_effect = ValueError('native failed')
        with self.assertRaisesRegex(ValueError, 'native failed'):
            handler.dispatch({'name': 'delete_clip'}, None)
        handler.song.end_undo_step.assert_called_once()

    def test_no_mutation_when_begin_fails(self):
        handler = Track()
        handler.song.begin_undo_step.side_effect = RuntimeError('unavailable')
        with self.assertRaises(RuntimeError):
            handler.dispatch({'name': 'delete_clip'}, None)
        handler._copilot_dispatch.assert_not_called()
        handler.song.end_undo_step.assert_not_called()

    def test_properties_one_group_partial_failure_closed(self):
        handler = Track()
        obj = types.SimpleNamespace(name='old', mute=False, bad=0)
        result = handler.copilot_set_properties(obj, {'name': 'new', 'mute': True, 'bad': 1})
        self.assertEqual(result['status'], 'partial')
        self.assertEqual(result['applied_fields'], ['name', 'mute'])
        self.assertEqual(result['failed_field'], 'bad')
        self.assertEqual(result['applied'], 'unknown')
        self.assertEqual(obj.name, 'new')
        self.assertTrue(obj.mute)
        handler.song.begin_undo_step.assert_called_once()
        handler.song.end_undo_step.assert_called_once()

    def test_empty_unknown_and_transient_properties_do_not_open_groups(self):
        for kind, props in [(Track, {}), (Song, {'current_song_time': 4}), (SongView, {'selected_track': 'new'})]:
            handler = kind()
            handler.copilot_set_properties(types.SimpleNamespace(current_song_time=0, selected_track='old'), props)
            handler.song.begin_undo_step.assert_not_called()
        handler = Track()
        result = handler.copilot_set_properties(types.SimpleNamespace(name='old'), {'name': 'new', 'unknown': 1})
        self.assertFalse(result['applied'])
        self.assertIn('Unknown property', result['message'])
        handler.song.begin_undo_step.assert_not_called()

    def test_mixer_and_track_share_one_group(self):
        mixer_module = types.ModuleType('undo_test.MixerDevice')
        mixer_module.MixerDevice = lambda *_: Track()
        sys.modules['undo_test.MixerDevice'] = mixer_module
        handler = Track()
        param = types.SimpleNamespace(is_enabled=True, min=0, max=1, value=.5)
        obj = types.SimpleNamespace(name='old', mixer_device=types.SimpleNamespace(volume=param))
        handler.copilot_set_properties(obj, {'name': 'new', 'mixer_device': {'volume': 0}})
        self.assertEqual(param.value, 0)
        handler.song.begin_undo_step.assert_called_once()
        handler.song.end_undo_step.assert_called_once()
        result = handler.copilot_set_properties(obj, {'name': 'bad', 'mixer_device': {'volume': 3}})
        self.assertFalse(result['applied'])
        self.assertIn('out of range', result['message'])
        self.assertEqual(obj.name, 'new')

    def test_fallback_creation_cleanup_and_one_group(self):
        clip_module = types.ModuleType('undo_test.Clip')
        clip_module.Clip = types.SimpleNamespace(serialize_clip=lambda clip: clip)
        sys.modules['undo_test.Clip'] = clip_module
        handler = Track()
        slot = types.SimpleNamespace(has_clip=False, clip=None)
        def create(_length):
            slot.has_clip, slot.clip = True, object()
        def delete():
            slot.has_clip, slot.clip = False, None
        slot.create_clip, slot.delete_clip = Mock(side_effect=create), Mock(side_effect=delete)
        track = types.SimpleNamespace(clip_slots=[slot], duplicate_clip_to_arrangement=Mock(return_value='arrangement'))
        self.assertEqual(handler.copilot_create_arrangement_midi_clip(track, 8, 4), 'arrangement')
        self.assertFalse(slot.has_clip)
        handler.song.begin_undo_step.assert_called_once()
        handler.song.end_undo_step.assert_called_once()
        track.duplicate_clip_to_arrangement.side_effect = ValueError('duplicate failed')
        with self.assertRaisesRegex(ValueError, 'duplicate failed'):
            handler.copilot_create_arrangement_midi_clip(track, 8, 4)
        self.assertFalse(slot.has_clip)
        self.assertEqual(handler.song.end_undo_step.call_count, 2)
        slot.has_clip, slot.clip = True, 'user clip'
        with self.assertRaisesRegex(ValueError, 'No empty Session'):
            handler.copilot_create_arrangement_midi_clip(track, 8, 4)
        self.assertEqual(slot.clip, 'user clip')
        self.assertEqual(handler.song.begin_undo_step.call_count, 2)
