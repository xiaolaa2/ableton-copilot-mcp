"""Exercise the actual installed mixin with an in-memory Live API double."""
import copy
import importlib.util
import pathlib
import sys
import types
import unittest

DEFAULTS = dict(velocity=100, mute=False, probability=1, release_velocity=64, velocity_deviation=0)
class Specification:
    def __init__(self, **kwargs):
        self.__dict__.update(DEFAULTS, **kwargs)
sys.modules['Live'] = types.SimpleNamespace(Clip=types.SimpleNamespace(MidiNoteSpecification=Specification, LaunchMode=types.SimpleNamespace(trigger=0, gate=1)))
spec = importlib.util.spec_from_file_location('midi_guard', pathlib.Path(__file__).parents[2] / 'remote-script/CopilotMidi.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class Clip:
    is_midi_clip = True
    is_recording = False
    start_marker = loop_start = start_time = 0
    end_marker = loop_end = end_time = 4
    looping = True
    signature_numerator = signature_denominator = 4
    def __init__(self):
        self.notes = []
        self.next_id = 1
        self.writes = 0
        self.fail_add = False
        self.ignore_modify = False
    def get_all_notes_extended(self):
        return copy.deepcopy(self.notes)
    def add_new_notes(self, specs):
        self.writes += 1
        if self.fail_add:
            raise RuntimeError('write failed')
        ids = []
        for note in specs:
            note = copy.deepcopy(note)
            note.note_id = self.next_id
            self.next_id += 1
            self.notes.append(note)
            ids.append(note.note_id)
        return ids
    def remove_notes_by_id(self, ids):
        self.writes += 1
        self.notes = [note for note in self.notes if note.note_id not in ids]
    def apply_note_modifications(self, vector):
        self.writes += 1
        if not self.ignore_modify:
            self.notes = copy.deepcopy(vector)
    def crop(self):
        self.writes += 1
        self.notes = [note for note in self.notes if 0 <= note.start_time < 4]
    def duplicate_loop(self):
        self.writes += 1
        self.loop_end *= 2
    def duplicate_region(self, **kwargs):
        self.writes += 1

class Song:
    def __init__(self):
        self.undo_events = []
        self.depth = 0
        self.fail_begin = self.fail_end = False
    def begin_undo_step(self):
        if self.fail_begin:
            raise RuntimeError('begin failed')
        self.undo_events.append('begin')
        self.depth += 1
    def end_undo_step(self):
        self.undo_events.append('end')
        self.depth -= 1
        if self.fail_end:
            raise RuntimeError('end failed')
    record_mode = False
    session_record = False

class Guard(module.CopilotMidi):
    def __init__(self):
        self.song = Song()
        self.ableton = types.SimpleNamespace(song=lambda: self.song)
    def set_prop(self, ns, key, value):
        ns.writes += 1
        if key == 'launch_mode':
            value = getattr(module.Live.Clip.LaunchMode, value)
        setattr(ns, key, value)

class Tests(unittest.TestCase):
    def setUp(self):
        self.guard, self.clip = Guard(), Clip()
        self.clip.add_new_notes([Specification(pitch=60, start_time=0., duration=1., probability=.4)])
        self.clip.writes = 0
    def read(self, scope=None):
        return self.guard.copilot_midi_read(self.clip, scope)
    def edit(self, rev, operation='modify', **payload):
        return self.guard.copilot_midi_edit(self.clip, rev, operation, payload)
    def patch(self, rev, **fields):
        return self.edit(rev, notes=[dict(note_id=1, **fields)])
    def test_user_edit_conflict_zero_writes(self):
        rev = self.read()['rev']
        self.clip.notes[0].pitch = 61
        result = self.patch(rev, velocity=90)
        self.assertEqual(result['code'], 'MIDI_STATE_CONFLICT')
        self.assertIs(result['applied'], False)
        self.assertNotIn('rev', result)
        self.assertEqual(self.clip.writes, 0)
    def test_extended_fields_and_tiny_changes_conflict(self):
        for field, value in [('probability', .400000001), ('mute', True), ('duration', 1.000000001), ('note_id', 99)]:
            rev = self.read()['rev']
            setattr(self.clip.notes[0], field, value)
            self.assertEqual(self.patch(rev, velocity=90)['code'], 'MIDI_STATE_CONFLICT')
        self.assertEqual(self.clip.writes, 0)
    def test_context_conflicts_but_name_and_note_order_do_not(self):
        rev = self.read()['rev']
        self.clip.loop_end = 8
        self.assertEqual(self.patch(rev, velocity=90)['code'], 'MIDI_STATE_CONFLICT')
        rev = self.read()['rev']
        self.clip.name = 'new name'
        self.clip.notes.reverse()
        self.assertEqual(self.patch(rev, velocity=90)['status'], 'ok')
    def test_patch_preserves_unspecified_fields_and_invalidates_old_tokens(self):
        first, second = self.read()['rev'], self.read()['rev']
        result = self.patch(first, velocity=90)
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(self.clip.notes[0].probability, .4)
        self.assertEqual(self.clip.notes[0].velocity, 90)
        self.assertEqual(self.patch(second, velocity=80)['code'], 'MIDI_STATE_EXPIRED')
        self.assertEqual(self.patch(result['rev'], velocity=70)['status'], 'ok')
    def test_missing_id_and_duplicate_ids_rejected_before_write(self):
        rev = self.read()['rev']
        self.assertEqual(self.edit(rev, notes=[dict(note_id=99, velocity=90)])['code'], 'MIDI_STATE_CONFLICT')
        self.assertEqual(self.edit(rev, notes=[dict(note_id=1, velocity=90)] * 2)['code'], 'INVALID_ARGUMENT')
        self.assertEqual(self.clip.writes, 0)
    def test_full_read_includes_pitch_127_and_notes_outside_markers(self):
        self.clip.add_new_notes([Specification(pitch=127, start_time=-2., duration=1.), Specification(pitch=0, start_time=10000., duration=1.)])
        read = self.read()
        self.assertEqual(len(read['notes']), 3)
        self.assertEqual(self.edit(read['rev'], 'replace', notes=[])['status'], 'ok')
        self.assertEqual(self.clip.notes, [])
    def test_partial_read_rejects_replace_and_out_of_scope_edits(self):
        scope = dict(from_pitch=60, pitch_span=1, from_time=0, time_span=1)
        rev = self.read(scope)['rev']
        self.assertEqual(self.edit(rev, 'replace', notes=[])['code'], 'MIDI_FULL_READ_REQUIRED')
        self.assertEqual(self.patch(rev, start_time=2)['code'], 'MIDI_SCOPE_MISMATCH')
        self.assertEqual(self.edit(rev, 'remove_range', **dict(scope, time_span=2))['code'], 'MIDI_SCOPE_MISMATCH')
        self.assertEqual(self.clip.writes, 0)
    def test_remote_user_edit_outside_partial_read_still_conflicts(self):
        rev = self.read(dict(from_pitch=60, pitch_span=1, from_time=0, time_span=1))['rev']
        self.clip.add_new_notes([Specification(pitch=90, start_time=8., duration=1.)])
        self.clip.writes = 0
        self.assertEqual(self.patch(rev, velocity=90)['code'], 'MIDI_STATE_CONFLICT')
        self.assertEqual(self.clip.writes, 0)
    def test_session_identity_expiry_and_clip_identity(self):
        rev = self.read()['rev']
        other = Clip()
        self.assertEqual(self.guard.copilot_midi_edit(other, rev, 'replace', {'notes': []})['code'], 'MIDI_STATE_EXPIRED')
        self.guard.song = Song()
        self.assertEqual(self.patch(rev, velocity=90)['code'], 'MIDI_STATE_EXPIRED')
        rev = self.read()['rev']
        self.guard._copilot_revisions[rev]['created'] -= 1801
        self.assertEqual(self.patch(rev, velocity=90)['code'], 'MIDI_STATE_EXPIRED')
    def test_recording_guard(self):
        rev = self.read()['rev']
        self.guard.song.session_record = True
        self.assertEqual(self.patch(rev, velocity=90)['code'], 'MIDI_RECORDING_ACTIVE')
        self.assertEqual(self.clip.writes, 0)
    def test_snapshot_then_user_edit_checked_again(self):
        rev = self.read()['rev']
        before = self.guard.copilot_midi_snapshot(self.clip, rev)
        self.assertEqual(before['notes'][0]['pitch'], 60)
        self.clip.notes[0].pitch = 62
        self.assertEqual(self.patch(rev, velocity=90)['code'], 'MIDI_STATE_CONFLICT')
        self.assertEqual(self.clip.writes, 0)
    def test_replace_failure_reports_unknown_and_does_not_restore(self):
        rev = self.read()['rev']
        self.clip.fail_add = True
        result = self.edit(rev, 'replace', notes=[dict(pitch=62, start_time=0., duration=1.)])
        self.assertEqual(result['code'], 'MIDI_WRITE_INCOMPLETE')
        self.assertEqual(result['applied'], 'unknown')
        self.assertEqual(self.clip.notes, [])
        self.assertEqual(self.patch(rev, velocity=90)['code'], 'MIDI_STATE_EXPIRED')
    def test_bad_notes_validated_before_replacement(self):
        for note in [dict(pitch=128, start_time=0, duration=1), dict(pitch=60, start_time=0, duration=-1), dict(pitch=60, start_time=float('nan'), duration=1)]:
            self.assertEqual(self.edit(self.read()['rev'], 'replace', notes=[note])['code'], 'INVALID_ARGUMENT')
        self.assertEqual(self.clip.writes, 0)
    def test_added_ids_match_input_order(self):
        result = self.edit(self.read()['rev'], 'add', notes=[dict(pitch=61, start_time=0., duration=1.), dict(pitch=62, start_time=1., duration=1.)])
        self.assertEqual(result['note_ids'], [2, 3])
        self.assertEqual([n.pitch for n in self.clip.notes], [60, 61, 62])
    def test_unsupported_full_read_fails_closed(self):
        class OldClip: is_midi_clip = True
        self.assertEqual(self.guard.copilot_midi_read(OldClip())['code'], 'MIDI_STATE_UNSUPPORTED')
    def test_structural_edit_requires_reread(self):
        result = self.edit(self.read()['rev'], 'crop')
        self.assertEqual(result, dict(status='ok', action='read_notes_again'))
    def test_silently_ignored_modification_does_not_issue_revision(self):
        self.clip.ignore_modify = True
        result = self.patch(self.read()['rev'], velocity=90)
        self.assertEqual(result['code'], 'MIDI_WRITE_INCOMPLETE')
        self.assertNotIn('rev', result)
    def test_revision_store_bounded(self):
        self.guard.LIMIT = 2
        first = self.read()['rev']
        self.read(); self.read()
        self.assertEqual(len(self.guard._copilot_revisions), 2)
        self.assertEqual(self.patch(first, velocity=90)['code'], 'MIDI_STATE_EXPIRED')


class ReliabilityTests(unittest.TestCase):
    setUp = Tests.setUp
    read = Tests.read
    edit = Tests.edit
    patch = Tests.patch
    def test_protocol(self):
        info = self.guard.copilot_midi_protocol(None)
        self.assertEqual(info['protocol'], 2)
        self.assertIn('delta_read', info['capabilities'])

    def test_property_conflict_does_not_block_unrelated_note_edit(self):
        self.clip.muted = False
        rev = self.read()['rev']
        self.clip.muted = True
        self.assertEqual(self.edit(rev, 'properties', muted=False)['code'], 'MIDI_STATE_CONFLICT')
        self.assertEqual(self.clip.writes, 0)
        self.assertEqual(self.patch(rev, velocity=80)['status'], 'ok')

    def test_enum_property_verified_using_native_value(self):
        self.clip.launch_mode = 0
        self.assertEqual(self.edit(self.read()['rev'], 'properties', launch_mode='gate')['status'], 'ok')
        self.assertEqual(self.clip.launch_mode, 1)

    def test_palette_snapped_color_returns_normalized_properties_and_valid_rev(self):
        original_set_prop = self.guard.set_prop
        def snap_color(ns, key, value):
            if key == 'color':
                ns.color = 16773982
            else:
                original_set_prop(ns, key, value)
        self.guard.set_prop = snap_color
        rev = self.read()['rev']
        result = self.edit(rev, 'properties', name='Snapped Clip', color=16773120)
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['normalized_properties'], {'color': 16773982})
        # Subsequent property edit using the newly issued rev must see the snapped color without false conflict.
        second = self.edit(result['rev'], 'properties', muted=True)
        self.assertEqual(second['status'], 'ok')
        self.assertEqual(self.edit(second['rev'], 'properties', color=-1)['code'], 'INVALID_ARGUMENT')

    def test_same_pitch_overlap_truncation_is_normalized_and_undoable(self):
        original_add = self.clip.add_new_notes
        original_modify = self.clip.apply_note_modifications
        def enforce_live_truncation():
            by_pitch = {}
            for note in self.clip.notes:
                by_pitch.setdefault(note.pitch, []).append(note)
            for group in by_pitch.values():
                group.sort(key=lambda n: n.start_time)
                for earlier, later in zip(group, group[1:]):
                    if earlier.start_time < later.start_time < earlier.start_time + earlier.duration:
                        earlier.duration = later.start_time - earlier.start_time
        def add_with_live_truncation(specs):
            ids = original_add(specs)
            enforce_live_truncation()
            return ids
        def modify_with_live_truncation(vector):
            original_modify(vector)
            enforce_live_truncation()
        self.clip.add_new_notes = add_with_live_truncation
        self.clip.apply_note_modifications = modify_with_live_truncation
        # Adding a note at 0.5 overlaps the existing [0.0, d=1.0] note; Live truncates id=1 to d=0.5.
        rev = self.read()['rev']
        added = self.edit(rev, 'add', notes=[
            dict(pitch=60, start_time=0.5, duration=0.45, velocity=100),
            dict(pitch=60, start_time=0.75, duration=0.2, velocity=90),
        ])
        self.assertEqual(added['status'], 'ok')
        self.assertEqual(added['normalized_notes'], [
            {'note_id': 1, 'duration': 0.5},
            {'note_id': 2, 'duration': 0.25},
        ])
        # Selective undo must remove the two added notes AND restore id=1 back to duration 1.0.
        undone = self.edit(added['rev'], 'undo', undo_token=added['undo_token'])
        self.assertEqual(undone['status'], 'ok')
        restored = self.read()['notes']
        self.assertEqual(len(restored), 1)
        self.assertEqual(restored[0]['duration'], 1.0)
        # Arbitrary non-abutting duration corruption must still fail closed.
        def corrupt_duration(specs):
            ids = original_add(specs)
            self.clip.notes[-1].duration = 0.1
            return ids
        self.clip.add_new_notes = corrupt_duration
        bad = self.edit(self.read()['rev'], 'add', notes=[dict(pitch=64, start_time=2.0, duration=0.5, velocity=100)])
        self.assertEqual(bad['code'], 'MIDI_WRITE_INCOMPLETE')
        self.assertEqual(bad['applied'], 'unknown')

    def test_delete_conflict_and_owner_check_and_replay(self):
        track = types.SimpleNamespace(delete_clip=lambda clip: setattr(clip, 'deleted', True))
        self.clip.canonical_parent = track
        self.guard.get_obj = lambda key: track if key == 'track1' else None
        rev = self.read()['rev']
        self.assertEqual(self.edit(rev, 'delete', track_id='wrong')['code'], 'INVALID_ARGUMENT')
        self.clip.notes[0].pitch = 65
        self.assertEqual(self.edit(rev, 'delete', track_id='track1')['code'], 'MIDI_STATE_CONFLICT')
        rev = self.read()['rev']
        result = self.edit(rev, 'delete', track_id='track1')
        self.assertTrue(result['deleted'])
        self.assertTrue(self.edit(rev, 'delete', track_id='track1')['replayed'])

    def test_replay_success_no_new_writes_and_no_writable_rev(self):
        rev = self.read()['rev']
        result = self.patch(rev, velocity=80)
        writes = self.clip.writes
        # Simulate a later user edit before the delayed retry arrives.
        self.clip.notes[0].velocity = 75
        retry = self.patch(rev, velocity=80)
        self.assertTrue(retry['replayed'])
        self.assertNotIn('rev', retry)
        self.assertEqual(result['undo_token'], retry['undo_token'])
        self.assertEqual(self.clip.writes, writes)
        self.assertEqual(self.clip.notes[0].velocity, 75)

    def test_explicit_operation_id_cannot_change_arguments(self):
        rev = self.read()['rev']
        self.guard.copilot_midi_edit(self.clip, rev, 'modify', {'notes': [dict(note_id=1, velocity=80)]}, 'op1')
        result = self.guard.copilot_midi_edit(self.clip, self.read()['rev'], 'remove_ids', {'note_ids': [1]}, 'op1')
        self.assertEqual(result['code'], 'MIDI_OPERATION_ID_REUSED')
        self.assertEqual(len(self.clip.notes), 1)

    def test_unknown_receipt_never_writes(self):
        rev = self.read()['rev']
        result = self.guard.copilot_midi_edit(self.clip, rev, 'remove_ids', {'note_ids': [1]}, 'op1', receipt_only=True)
        self.assertEqual(result['code'], 'MIDI_STATE_EXPIRED')
        self.assertEqual(self.clip.writes, 0)

    def test_uncertain_replace_retry_never_runs_twice(self):
        rev = self.read()['rev']
        self.clip.fail_add = True
        args = dict(notes=[dict(pitch=60, start_time=0, duration=1)])
        self.edit(rev, 'replace', **args)
        writes = self.clip.writes
        self.clip.fail_add = False
        result = self.edit(rev, 'replace', **args)
        self.assertEqual(result['applied'], 'unknown')
        self.assertEqual(self.clip.writes, writes)

    def test_delta_after_conflict_and_after_success(self):
        rev = self.read()['rev']
        self.clip.notes[0].velocity = 80
        self.assertEqual(self.patch(rev, pitch=70)['code'], 'MIDI_STATE_CONFLICT')
        delta = self.guard.copilot_midi_read(self.clip, since_rev=rev)
        self.assertEqual(delta['mode'], 'delta')
        self.assertEqual(delta['modified'], [dict(note_id=1, velocity=80)])
        self.assertNotIn('notes', delta)
        result = self.edit(delta['rev'], 'add', notes=[dict(pitch=62, start_time=2, duration=1)])
        delta = self.guard.copilot_midi_read(self.clip, since_rev=delta['rev'])
        self.assertEqual(len(delta['added']), 1)
        self.assertEqual(delta['added'][0]['note_id'], result['note_ids'][0])

    def test_delta_scope_and_expiry_fallback(self):
        rev = self.read()['rev']
        scope = dict(from_pitch=60, pitch_span=1, from_time=0, time_span=1)
        self.assertEqual(self.guard.copilot_midi_read(self.clip, scope, rev)['mode'], 'full')
        self.guard._copilot_revisions[rev]['created'] -= 1801
        self.assertEqual(self.guard.copilot_midi_read(self.clip, since_rev=rev)['fallback'], 'baseline_unavailable')

    def test_large_snapshot_keeps_revision_but_delta_falls_back(self):
        self.guard.BYTE_LIMIT = 256
        rev = self.read()['rev']
        self.assertIn(rev, self.guard._copilot_revisions)
        self.assertEqual(self.guard.copilot_midi_read(self.clip, since_rev=rev)['mode'], 'full')

    def test_undo_preserves_new_user_notes_and_unrelated_fields(self):
        result = self.patch(self.read()['rev'], velocity=80)
        self.clip.notes[0].pitch = 65
        self.clip.add_new_notes([Specification(pitch=75, start_time=2, duration=1)])
        undone = self.edit(self.read()['rev'], 'undo', undo_token=result['undo_token'])
        self.assertEqual(undone['status'], 'ok')
        self.assertEqual(self.clip.notes[0].velocity, 100)
        self.assertEqual([n.pitch for n in self.clip.notes], [65, 75])

    def test_undo_conflict_zero_writes(self):
        result = self.patch(self.read()['rev'], velocity=80)
        self.clip.notes[0].velocity = 70
        writes = self.clip.writes
        undone = self.edit(self.read()['rev'], 'undo', undo_token=result['undo_token'])
        self.assertEqual(undone['code'], 'MIDI_UNDO_CONFLICT')
        self.assertEqual(self.clip.writes, writes)

    def test_undo_replace_restores_deleted_and_preserves_user_additions(self):
        result = self.edit(self.read()['rev'], 'replace', notes=[dict(pitch=62, start_time=0, duration=1)])
        self.clip.add_new_notes([Specification(pitch=75, start_time=2, duration=1)])
        self.assertEqual(self.edit(self.read()['rev'], 'undo', undo_token=result['undo_token'])['status'], 'ok')
        self.assertEqual(sorted(n.pitch for n in self.clip.notes), [60, 75])
        self.assertEqual(self.edit(self.read()['rev'], 'undo', undo_token=result['undo_token'])['code'], 'MIDI_UNDO_EXPIRED')

    def test_undo_added_note_modified_by_user_conflicts(self):
        result = self.edit(self.read()['rev'], 'add', notes=[dict(pitch=62, start_time=2, duration=1)])
        self.clip.notes[-1].velocity = 70
        self.assertEqual(self.edit(self.read()['rev'], 'undo', undo_token=result['undo_token'])['code'], 'MIDI_UNDO_CONFLICT')

    def test_undo_different_song_and_expired_fail_closed(self):
        result = self.patch(self.read()['rev'], velocity=80)
        self.guard.song = Song()
        self.assertEqual(self.edit(self.read()['rev'], 'undo', undo_token=result['undo_token'])['code'], 'MIDI_UNDO_EXPIRED')

    def test_error_recovery_is_specific(self):
        cases = [('MIDI_RECORDING_ACTIVE', 'stop_recording'), ('INVALID_ARGUMENT', 'fix_arguments'),
                 ('MIDI_FULL_READ_REQUIRED', 'read_full_clip'), ('MIDI_UNDO_CONFLICT', 'manual_review')]
        for code, recovery in cases:
            self.assertEqual(self.guard._midi_error(code)['recovery'], recovery)
        self.assertEqual(self.guard._midi_error('MIDI_WRITE_INCOMPLETE', 'unknown')['recovery'], 'inspect_outcome')


class NativeUndoTests(unittest.TestCase):
    setUp = Tests.setUp
    read = Tests.read
    edit = Tests.edit
    patch = Tests.patch

    def test_replace_is_one_balanced_group(self):
        self.edit(self.read()['rev'], 'replace', notes=[dict(pitch=62, start_time=0, duration=1)])
        self.assertEqual(self.guard.song.undo_events, ['begin', 'end'])
        self.assertEqual(self.clip.writes, 2)
        self.assertEqual(self.guard.song.depth, 0)

    def test_rejection_read_and_replay_do_not_open_groups(self):
        rev = self.read()['rev']
        self.clip.notes[0].pitch = 61
        self.patch(rev, velocity=80)
        self.assertEqual(self.guard.song.undo_events, [])
        rev = self.read()['rev']
        self.patch(rev, velocity=80)
        self.patch(rev, velocity=80)
        self.assertEqual(self.guard.song.undo_events, ['begin', 'end'])

    def test_partial_failure_still_closes_group(self):
        self.clip.fail_add = True
        result = self.edit(self.read()['rev'], 'replace', notes=[dict(pitch=62, start_time=0, duration=1)])
        self.assertEqual(result['applied'], 'unknown')
        self.assertEqual(self.guard.song.undo_events, ['begin', 'end'])
        self.assertEqual(self.guard.song.depth, 0)

    def test_begin_failure_does_not_write_or_end_an_unopened_group(self):
        self.guard.song.fail_begin = True
        result = self.patch(self.read()['rev'], velocity=80)
        self.assertEqual(result['code'], 'MIDI_UNDO_UNAVAILABLE')
        self.assertIs(result['applied'], False)
        self.assertEqual(self.clip.writes, 0)
        self.assertEqual(self.guard.song.undo_events, [])

    def test_end_failure_invalidates_new_revisions(self):
        self.guard.song.fail_end = True
        result = self.patch(self.read()['rev'], velocity=80)
        self.assertEqual(result['applied'], 'unknown')
        self.assertNotIn('rev', result)
        self.assertTrue(all(not e['valid'] for e in self.guard._copilot_revisions.values()))

    def test_selective_undo_is_also_grouped(self):
        result = self.patch(self.read()['rev'], velocity=80)
        self.guard.song.undo_events.clear()
        self.edit(self.read()['rev'], 'undo', undo_token=result['undo_token'])
        self.assertEqual(self.guard.song.undo_events, ['begin', 'end'])
        self.assertEqual(self.clip.notes[0].velocity, 100)

    def test_undo_conflict_does_not_open_group(self):
        result = self.patch(self.read()['rev'], velocity=80)
        self.clip.notes[0].velocity = 70
        self.guard.song.undo_events.clear()
        self.edit(self.read()['rev'], 'undo', undo_token=result['undo_token'])
        self.assertEqual(self.guard.song.undo_events, [])

if __name__ == '__main__':
    unittest.main()
