"""Conditional MIDI edits for ableton-copilot-mcp. Runs in Live's command tick.

No network/async boundary between final comparison and mutation. This is optimistic
concurrency, not a Live transaction: mutation failures may leave partial changes.
"""
import copy
import hashlib
import json
import math
import secrets
import time
from collections import OrderedDict
from contextlib import contextmanager

import Live

FIELDS = ('note_id', 'pitch', 'start_time', 'duration', 'velocity', 'mute',
          'probability', 'release_velocity', 'velocity_deviation')
FLOAT_FIELDS = set(FIELDS) - {'note_id', 'pitch', 'mute'}
CONTEXT = ('start_marker', 'end_marker', 'loop_start', 'loop_end', 'looping',
           'start_time', 'end_time', 'signature_numerator', 'signature_denominator')
PROPERTIES = {'name', 'color', 'end_marker', 'is_playing', 'launch_mode',
              'launch_quantization', 'loop_end', 'loop_start', 'looping', 'muted',
              'position', 'signature_denominator', 'signature_numerator',
              'start_marker', 'velocity_amount'}


class GuardError(Exception):
    def __init__(self, code):
        self.code = code


class CopilotMidi:
    LIMIT = 2048
    TTL = 1800
    BYTE_LIMIT = 16 * 1024 * 1024

    def copilot_midi_protocol(self, ns):
        return dict(protocol=2, capabilities=['conditional_delete', 'property_guard',
                    'selective_undo', 'idempotency', 'delta_read', 'native_undo_group', 'project_undo_group', 'project_guard_v1'], ttl_seconds=self.TTL)

    @contextmanager
    def _midi_undo_step(self):
        """Keep begin/mutate/end in one Live tick, never across network awaits."""
        song = self.ableton.song()
        if not callable(getattr(song, 'begin_undo_step', None)) or not callable(getattr(song, 'end_undo_step', None)):
            raise GuardError('MIDI_UNDO_UNAVAILABLE')
        try:
            song.begin_undo_step()
        except Exception:
            raise GuardError('MIDI_UNDO_UNAVAILABLE')
        try:
            yield
        finally:
            # Close even after partial writes; this does not roll anything back.
            song.end_undo_step()

    def _midi_store(self, name):
        if not hasattr(self, name):
            setattr(self, name, OrderedDict())
        entries = getattr(self, name)
        now = time.monotonic()
        for key, entry in list(entries.items()):
            if now - entry['created'] > self.TTL:
                entries.pop(key, None)
        return entries

    def _midi_trim(self, entries):
        while entries and (len(entries) > self.LIMIT or
                sum(e.get('bytes', 0) for e in entries.values()) > self.BYTE_LIMIT):
            entries.popitem(last=False)

    @staticmethod
    def _midi_properties(ns):
        # Playback is volatile: compare it only for property writes/deletion.
        values = {key: getattr(ns, key, None) for key in PROPERTIES}
        for key in ('launch_mode', 'launch_quantization'):
            if values[key] is not None:
                values[key] = int(values[key])
        return values


    def _midi_entries(self):
        return self._midi_store('_copilot_revisions')

    def _midi_state(self, ns):
        if not ns.is_midi_clip:
            raise GuardError('MIDI_CLIP_REQUIRED')
        if not hasattr(ns, 'get_all_notes_extended'):
            raise GuardError('MIDI_STATE_UNSUPPORTED')
        vector = ns.get_all_notes_extended()
        notes = [{key: getattr(note, key) for key in FIELDS} for note in vector]
        notes.sort(key=lambda note: note['note_id'])
        context = {key: getattr(ns, key) for key in CONTEXT}
        encoded = json.dumps([notes, context], sort_keys=True, allow_nan=False,
                             separators=(',', ':')).encode('utf8')
        return vector, notes, context, hashlib.sha256(encoded).hexdigest()

    def _midi_issue(self, ns, digest, scope, notes=None, context=None):
        entries = self._midi_entries()
        while len(entries) >= self.LIMIT:
            entries.popitem(last=False)
        token = secrets.token_urlsafe(9)
        while token in entries:
            token = secrets.token_urlsafe(9)
        entries[token] = dict(clip=ns, song=self.ableton.song(), digest=digest,
                              scope=scope, created=time.monotonic(), valid=True,
                              properties=self._midi_properties(ns), notes=notes, context=context,
                              bytes=len(json.dumps([notes, context])))
        if entries[token]['bytes'] > self.BYTE_LIMIT:
            entries[token].update(notes=None, context=None, bytes=256)
        self._midi_trim(entries)
        return token

    def _midi_check(self, ns, expected_rev):
        entry = self._midi_entries().get(expected_rev)
        if entry is None or not entry['valid'] or entry['clip'] != ns or entry['song'] != self.ableton.song():
            raise GuardError('MIDI_STATE_EXPIRED')
        state = self._midi_state(ns)
        if state[3] != entry['digest']:
            entry['valid'] = False
            raise GuardError('MIDI_STATE_CONFLICT')
        return entry, state

    def _midi_invalidate(self, ns):
        entries = self._midi_entries()
        for token, entry in list(entries.items()):
            if entry['clip'] == ns:
                entry['valid'] = False

    @staticmethod
    def _midi_error(code, applied=False):
        recovery, action = {
            'MIDI_STATE_CONFLICT': ('reread_replan', 'The user or another client modified this MIDI clip. Call get_clip_notes to read the latest notes and rev, then replan the edit. Do not retry the stale request.'),
            'MIDI_STATE_EXPIRED': ('reread_replan', 'This revision expired or belongs to a different Live Set. Read get_clip_notes again and replan.'),
            'MIDI_FULL_READ_REQUIRED': ('read_full_clip', 'Call get_clip_notes without a range, then replan using its rev.'),
            'MIDI_SCOPE_MISMATCH': ('read_full_clip', 'The edit exceeds the read range. Read the full clip and replan.'),
            'MIDI_RECORDING_ACTIVE': ('stop_recording', 'Stop recording in Live, then read get_clip_notes and replan.'),
            'INVALID_ARGUMENT': ('fix_arguments', 'Correct the invalid arguments before trying again.'),
            'MIDI_OPERATION_ID_REUSED': ('fix_arguments', 'operation_id was already used for different arguments. Use a new ID for a new edit.'),
            'MIDI_UNDO_EXPIRED': ('manual_review', 'The selective undo record expired or belongs to another Live Set. Inspect the current clip; do not restore an old full snapshot.'),
            'MIDI_UNDO_CONFLICT': ('manual_review', 'The user changed notes or fields that this undo would affect. Read the latest notes and decide a new edit; no undo was applied.'),
            'MIDI_UNDO_UNAVAILABLE': ('install_script', 'Live could not open an undo group. No edit was applied. Check the bundled Remote Script and Live connection before rereading.'),
            'MIDI_STATE_UNSUPPORTED': ('install_script', 'This operation requires Live 11.1+ and the bundled Remote Script.'),
        }.get(code, ('reread_replan', 'Call get_clip_notes and replan from the current state.'))
        if applied == 'unknown':
            recovery, action = ('inspect_outcome', 'The write may have partially applied. Read get_clip_notes and inspect the result before any new edit. Do not blindly retry with a new operation_id.')
        return dict(code=code, applied=applied, recovery=recovery, action=action)

    @staticmethod
    def _midi_inside(note, scope):
        return scope is None or (scope['from_pitch'] <= note['pitch'] < scope['from_pitch'] + scope['pitch_span']
                                 and scope['from_time'] <= note['start_time'] < scope['from_time'] + scope['time_span'])

    @staticmethod
    def _midi_range(scope):
        if scope is None:
            return
        if set(scope) != {'from_pitch', 'pitch_span', 'from_time', 'time_span'}:
            raise GuardError('INVALID_ARGUMENT')
        if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in scope.values()):
            raise GuardError('INVALID_ARGUMENT')
        if not (0 <= scope['from_pitch'] < 128 and 0 < scope['pitch_span'] <= 128 - scope['from_pitch']
                and scope['time_span'] > 0):
            raise GuardError('INVALID_ARGUMENT')

    def copilot_midi_read(self, ns, scope=None, since_rev=None):
        try:
            self._midi_range(scope)
            _, notes, context, digest = self._midi_state(ns)
            baseline = self._midi_entries().get(since_rev)
            visible = [n for n in notes if self._midi_inside(n, scope)]
            result = dict(rev=self._midi_issue(ns, digest, scope, notes, context), context=context)
            if (baseline and baseline['clip'] == ns and baseline['song'] == self.ableton.song()
                    and baseline['scope'] == scope and baseline['notes'] is not None):
                before = {n['note_id']: n for n in baseline['notes'] if self._midi_inside(n, scope)}
                after = {n['note_id']: n for n in visible}
                result.update(mode='delta', since_rev=since_rev,
                    added=[n for key, n in after.items() if key not in before],
                    removed=[key for key in before if key not in after],
                    modified=[dict(note_id=key, **{k: v for k, v in n.items() if before[key][k] != v})
                              for key, n in after.items() if key in before and n != before[key]])
            else:
                result.update(mode='full', notes=visible)
                if since_rev:
                    result['fallback'] = 'baseline_unavailable'
            return result
        except GuardError as error:
            return self._midi_error(error.code)

    def copilot_midi_snapshot(self, ns, expected_rev):
        try:
            _, state = self._midi_check(ns, expected_rev)
            return dict(notes=state[1])
        except GuardError as error:
            return self._midi_error(error.code)

    def copilot_all_notes(self, ns):
        try:
            return dict(notes=self._midi_state(ns)[1])
        except GuardError as error:
            return self._midi_error(error.code)

    @staticmethod
    def _midi_note(note, patch=False):
        allowed = set(FIELDS) if patch else set(FIELDS) - {'note_id'}
        if not isinstance(note, dict) or set(note) - allowed:
            raise GuardError('INVALID_ARGUMENT')
        required = {'note_id'} if patch else {'pitch', 'start_time', 'duration'}
        if not required <= set(note) or (patch and len(note) < 2):
            raise GuardError('INVALID_ARGUMENT')
        bounds = {'pitch': (0, 127), 'velocity': (0, 127), 'probability': (0, 1),
                  'release_velocity': (0, 127), 'velocity_deviation': (-127, 127)}
        for key, value in note.items():
            if key == 'mute':
                if not isinstance(value, bool):
                    raise GuardError('INVALID_ARGUMENT')
                continue
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                raise GuardError('INVALID_ARGUMENT')
            if key in ('pitch', 'note_id') and int(value) != value:
                raise GuardError('INVALID_ARGUMENT')
            if key in bounds and not bounds[key][0] <= value <= bounds[key][1]:
                raise GuardError('INVALID_ARGUMENT')
            if key == 'duration' and value <= 0:
                raise GuardError('INVALID_ARGUMENT')

    def _midi_execute(self, ns, expected_rev, operation, payload=None):
        payload = payload or {}
        try:
            entry, (vector, notes, _, _) = self._midi_check(ns, expected_rev)
            if ns.is_recording or self.ableton.song().record_mode or self.ableton.song().session_record:
                raise GuardError('MIDI_RECORDING_ACTIVE')
            scope = entry['scope']
            full_ops = {'replace', 'crop', 'duplicate_loop', 'duplicate_region', 'properties', 'delete', 'undo'}
            if operation in full_ops and scope is not None:
                raise GuardError('MIDI_FULL_READ_REQUIRED')
            by_id = {note['note_id']: note for note in notes}
            specs = None
            ids = None
            updates = None
            if operation in ('add', 'replace'):
                new_notes = payload['notes']
                for note in new_notes:
                    self._midi_note(note)
                    if not self._midi_inside(note, scope):
                        raise GuardError('MIDI_SCOPE_MISMATCH')
                # Construct/validate before removing anything from the clip.
                if not hasattr(Live.Clip, 'MidiNoteSpecification') or not hasattr(ns, 'add_new_notes'):
                    raise GuardError('MIDI_STATE_UNSUPPORTED')
                specs = tuple(Live.Clip.MidiNoteSpecification(**{
                    key: float(value) if key in FLOAT_FIELDS else value for key, value in note.items()
                }) for note in new_notes)
            elif operation == 'modify':
                updates = payload['notes']
                ids = [note.get('note_id') for note in updates]
                for note in updates:
                    self._midi_note(note, patch=True)
                    original = by_id.get(note['note_id'])
                    if original is None:
                        raise GuardError('MIDI_STATE_CONFLICT')
                    if not self._midi_inside(original, scope) or not self._midi_inside(dict(original, **note), scope):
                        raise GuardError('MIDI_SCOPE_MISMATCH')
            elif operation == 'remove_ids':
                ids = payload['note_ids']
                if any(note_id not in by_id for note_id in ids):
                    raise GuardError('MIDI_STATE_CONFLICT')
                if any(not self._midi_inside(by_id[note_id], scope) for note_id in ids):
                    raise GuardError('MIDI_SCOPE_MISMATCH')
            elif operation == 'remove_range':
                self._midi_range(payload)
                if scope is not None and not (payload['from_pitch'] >= scope['from_pitch']
                        and payload['from_pitch'] + payload['pitch_span'] <= scope['from_pitch'] + scope['pitch_span']
                        and payload['from_time'] >= scope['from_time']
                        and payload['from_time'] + payload['time_span'] <= scope['from_time'] + scope['time_span']):
                    raise GuardError('MIDI_SCOPE_MISMATCH')
                ids = [note['note_id'] for note in notes if self._midi_inside(note, payload)]
            elif operation in ('delete', 'undo'):
                if operation == 'delete':
                    # Reject deletion after metadata changes too; playback is intentionally excluded.
                    current = self._midi_properties(ns)
                    if any(current[k] != entry['properties'][k] for k in PROPERTIES - {'is_playing'}):
                        raise GuardError('MIDI_STATE_CONFLICT')
                    owner = ns.canonical_parent
                    track = self.get_obj(payload['track_id'])
                    if track is None or (owner != track and getattr(owner, 'canonical_parent', None) != track):
                        raise GuardError('INVALID_ARGUMENT')
                else:
                    return self._midi_undo(ns, entry, vector, notes, payload)
            elif operation == 'properties':
                current = self._midi_properties(ns)
                if any(current.get(key) != entry['properties'].get(key) for key in payload):
                    raise GuardError('MIDI_STATE_CONFLICT')
                if set(payload) - PROPERTIES:
                    raise GuardError('INVALID_ARGUMENT')
                if 'color' in payload and (isinstance(payload['color'], bool) or not isinstance(payload['color'], int) or not 0 <= payload['color'] <= 0xFFFFFF):
                    raise GuardError('INVALID_ARGUMENT')
            elif operation == 'duplicate_region':
                if set(payload) != {'region_start', 'region_length', 'destination_time', 'pitch', 'transposition_amount'}:
                    raise GuardError('INVALID_ARGUMENT')
                if any(not isinstance(v, (int, float)) or not math.isfinite(v) for v in payload.values()) or payload['region_length'] <= 0:
                    raise GuardError('INVALID_ARGUMENT')
            elif operation not in ('crop', 'duplicate_loop'):
                raise GuardError('INVALID_ARGUMENT')
            if ids is not None and len(set(ids)) != len(ids):
                raise GuardError('INVALID_ARGUMENT')
        except GuardError as error:
            return self._midi_error(error.code)
        except (KeyError, TypeError, ValueError):
            return self._midi_error('INVALID_ARGUMENT')
        except Exception:
            return self._midi_error('MIDI_STATE_UNAVAILABLE')

        # Consume all old tokens, including no-op edits and uncertain failures.
        self._midi_invalidate(ns)
        try:
            with self._midi_undo_step():
                added_ids = None
                if operation == 'delete':
                    track.delete_clip(ns)
                    return dict(status='ok', deleted=True)
                if operation == 'replace':
                    ns.remove_notes_by_id(tuple(by_id))
                    added_ids = list(ns.add_new_notes(specs)) if specs else []
                elif operation == 'add':
                    added_ids = list(ns.add_new_notes(specs)) if specs else []
                elif operation == 'modify':
                    patch_by_id = {note['note_id']: note for note in updates}
                    for note in vector:
                        for key, value in patch_by_id.get(note.note_id, {}).items():
                            if key != 'note_id':
                                setattr(note, key, float(value) if key in FLOAT_FIELDS else value)
                    ns.apply_note_modifications(vector)
                elif operation in ('remove_ids', 'remove_range'):
                    ns.remove_notes_by_id(tuple(ids))
                elif operation == 'properties':
                    for key, value in payload.items():
                        self.set_prop(ns, key, value)
                elif operation == 'duplicate_region':
                    ns.duplicate_region(**payload)
                else:
                    getattr(ns, operation)()
                _, after_notes, after_context, digest = self._midi_state(ns)
                after = {note['note_id']: note for note in after_notes}
                # Live may silently ignore an edit; never mint a revision for an
                # unverified note result the model believes it successfully wrote.
                expected = {key: dict(value) for key, value in by_id.items()}
                if operation == 'modify':
                    for patch in updates:
                        expected[patch['note_id']].update(patch)
                elif operation in ('remove_ids', 'remove_range'):
                    for note_id in ids:
                        expected.pop(note_id)
                elif operation == 'replace':
                    expected = {}
                normalized = []
                starts_by_pitch = {}
                for item in after_notes:
                    starts_by_pitch.setdefault(item['pitch'], []).append(item['start_time'])
                for starts in starts_by_pitch.values():
                    starts.sort()

                def is_overlap_truncated(actual_note, wanted_duration):
                    start = actual_note['start_time']
                    actual_dur = actual_note['duration']
                    if not (0 < actual_dur < wanted_duration):
                        return False
                    for next_start in starts_by_pitch.get(actual_note['pitch'], ()):
                        if next_start > start + 1e-9:
                            return (next_start < start + wanted_duration + 1e-7
                                    and math.isclose(start + actual_dur, next_start, rel_tol=1e-6, abs_tol=1e-6))
                    return False

                def verify_values(actual, wanted):
                    rounded = {}
                    for key, value in wanted.items():
                        if actual[key] == value:
                            continue
                        if key == 'duration' and is_overlap_truncated(actual, value):
                            rounded[key] = actual[key]
                        elif key in FLOAT_FIELDS and math.isclose(actual[key], value, rel_tol=1e-7, abs_tol=1e-7):
                            rounded[key] = actual[key]
                        else:
                            raise RuntimeError('Unexpected note values after write')
                    if rounded:
                        normalized.append(dict(note_id=actual['note_id'], **rounded))
                if operation in ('modify', 'remove_ids', 'remove_range', 'add', 'replace'):
                    new_ids = set(added_ids or [])
                    if set(after) != set(expected) | new_ids:
                        raise RuntimeError('Unexpected note IDs after write')
                    for key, value in expected.items():
                        # Unchanged fields must remain exact; tolerate native numeric
                        # representation only for fields explicitly written by us, plus
                        # Live's automatic truncation when a later same-pitch note overlaps.
                        requested = patch_by_id.get(key, {}) if operation == 'modify' else {}
                        for field, original in by_id[key].items():
                            if field in requested or after[key][field] == original:
                                continue
                            if field == 'duration' and is_overlap_truncated(after[key], original):
                                continue
                            raise RuntimeError('Unexpected change to an untouched field')
                        verify_values(after[key], value)
                    if added_ids is not None:
                        if len(added_ids) != len(new_notes):
                            raise RuntimeError('Unexpected inserted note count')
                        for note_id, note in zip(added_ids, new_notes):
                            verify_values(after[note_id], note)
                # Do not issue a writable revision when generated note contents are unknown to the model.
                if operation in ('crop', 'duplicate_loop', 'duplicate_region') or (operation == 'properties' and after_notes != notes):
                    return dict(status='ok', action='read_notes_again')
                result = dict(status='ok', rev=self._midi_issue(ns, digest, scope, after_notes, after_context))
                if operation in ('add', 'replace', 'modify', 'remove_ids', 'remove_range'):
                    undo = self._midi_store('_copilot_undos')
                    token = secrets.token_urlsafe(12)
                    changed = {key for key in set(by_id) | set(after) if by_id.get(key) != after.get(key)}
                    undo_before = {key: by_id[key] for key in changed if key in by_id}
                    undo_after = {key: after[key] for key in changed if key in after}
                    undo[token] = dict(clip=ns, song=self.ableton.song(), before=undo_before, after=undo_after,
                                       created=time.monotonic(), bytes=len(json.dumps([undo_before, undo_after])))
                    self._midi_trim(undo)
                    if token in undo:
                        result['undo_token'] = token
                if added_ids is not None:
                    result['note_ids'] = added_ids
                if normalized:
                    result['normalized_notes'] = normalized
                if operation == 'properties':
                    actual = self._midi_properties(ns)
                    wanted = dict(payload)
                    for key, enum in (('launch_mode', 'LaunchMode'), ('launch_quantization', 'ClipLaunchQuantization')):
                        if key in wanted:
                            wanted[key] = int(getattr(getattr(Live.Clip, enum), wanted[key]))
                    if any(actual[key] != value for key, value in wanted.items() if key != 'color'):
                        self._midi_invalidate(ns)
                        raise RuntimeError('Property write did not match')
                    if 'color' in wanted:
                        if isinstance(actual['color'], bool) or not isinstance(actual['color'], int):
                            self._midi_invalidate(ns)
                            raise RuntimeError('Clip color readback did not match')
                        if actual['color'] != wanted['color']:
                            result['normalized_properties'] = dict(color=actual['color'])
                    result['context'] = after_context
                return result
        except GuardError as error:
            return self._midi_error(error.code)
        except Exception:
            # Includes failure to close the group after writing: no writable revision.
            self._midi_invalidate(ns)
            # No automatic restore: that could overwrite intervening user work.
            return self._midi_error('MIDI_WRITE_INCOMPLETE', applied='unknown')

    def copilot_midi_edit(self, ns, expected_rev, operation, payload=None, operation_id=None, receipt_only=False):
        # Check receipt before revision: a successful request consumes its old revision.
        try:
            args = json.dumps([expected_rev, operation, payload or {}], sort_keys=True, allow_nan=False)
        except (TypeError, ValueError):
            return self._midi_error('INVALID_ARGUMENT')
        fingerprint = hashlib.sha256(args.encode('utf8')).hexdigest()
        key = operation_id or fingerprint
        if not isinstance(key, str) or not 1 <= len(key) <= 128:
            return self._midi_error('INVALID_ARGUMENT')
        receipts = self._midi_store('_copilot_operations')
        prior = receipts.get(key)
        if prior:
            if prior['clip'] != ns or prior['song'] != self.ableton.song() or prior['fingerprint'] != fingerprint:
                return self._midi_error('MIDI_OPERATION_ID_REUSED')
            # A receipt is historical evidence, not permission for a later edit.
            result = copy.deepcopy(prior['result'])
            result.pop('rev', None)
            result['replayed'] = True
            result['action'] = 'This is the original operation result. Read get_clip_notes before planning another edit.'
            return result
        if receipt_only:
            return self._midi_error('MIDI_STATE_EXPIRED')
        result = self._midi_execute(ns, expected_rev, operation, payload)
        receipts[key] = dict(clip=ns, song=self.ableton.song(), fingerprint=fingerprint,
                             result=copy.deepcopy(result), created=time.monotonic(),
                             bytes=len(json.dumps(result)))
        self._midi_trim(receipts)
        return result

    def _midi_undo(self, ns, entry, vector, notes, payload):
        record = self._midi_store('_copilot_undos').get(payload.get('undo_token'))
        if not record or record['clip'] != ns or record['song'] != self.ableton.song():
            raise GuardError('MIDI_UNDO_EXPIRED')
        if record.get('used'):
            raise GuardError('MIDI_UNDO_EXPIRED')
        before, after = record['before'], record['after']
        current = {n['note_id']: n for n in notes}
        added = set(after) - set(before)
        removed = set(before) - set(after)
        patches = {}
        # Only compare the fields we will change. Preserve unrelated later edits.
        for key in added:
            if current.get(key) != after[key]:
                raise GuardError('MIDI_UNDO_CONFLICT')
        for key in removed:
            if key in current:
                raise GuardError('MIDI_UNDO_CONFLICT')
        for key in set(before) & set(after):
            fields = {k: v for k, v in before[key].items() if v != after[key][k]}
            if fields:
                if key not in current or any(current[key][k] != after[key][k] for k in fields):
                    raise GuardError('MIDI_UNDO_CONFLICT')
                patches[key] = fields
        specs = tuple(Live.Clip.MidiNoteSpecification(**{
            k: float(v) if k in FLOAT_FIELDS else v for k, v in before[key].items() if k != 'note_id'
        }) for key in sorted(removed))
        expected = {key: dict(n) for key, n in current.items() if key not in added}
        for key, fields in patches.items():
            expected[key].update(fields)
        self._midi_invalidate(ns)
        try:
            with self._midi_undo_step():
                record['used'] = True
                if added:
                    ns.remove_notes_by_id(tuple(added))
                if patches:
                    active_vector = ns.get_all_notes_extended() if added else vector
                    for note in active_vector:
                        for k, v in patches.get(note.note_id, {}).items():
                            setattr(note, k, float(v) if k in FLOAT_FIELDS else v)
                    ns.apply_note_modifications(active_vector)
                restored = list(ns.add_new_notes(specs)) if specs else []
                for key, new_id in zip(sorted(removed), restored):
                    expected[new_id] = dict(before[key], note_id=new_id)
                _, final, context, digest = self._midi_state(ns)
                if len(restored) != len(removed) or {n['note_id']: n for n in final} != expected:
                    raise RuntimeError('Undo result did not match')
                return dict(status='ok', action='Selective undo completed. Read get_clip_notes for the current notes and IDs.')
        except GuardError as error:
            return self._midi_error(error.code)
        except Exception:
            return self._midi_error('MIDI_WRITE_INCOMPLETE', applied='unknown')
