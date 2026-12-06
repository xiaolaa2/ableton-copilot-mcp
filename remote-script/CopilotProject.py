"""Guarded structural edits and bounded browser browsing, in one Live tick."""
import copy
import hashlib
import json
import math
import secrets
import time
from collections import OrderedDict


class ProjectError(Exception):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


class CopilotProject:
    _PROJECT_LIMIT = 512
    _PROJECT_TTL = 1800
    _PROJECT_BYTES = 4 * 1024 * 1024

    def _project_store(self, name):
        if not hasattr(self, name):
            setattr(self, name, OrderedDict())
        entries = getattr(self, name)
        now = time.monotonic()
        for key, entry in list(entries.items()):
            if now - entry['created'] > self._PROJECT_TTL:
                entries.pop(key, None)
        return entries

    def _project_put(self, name, key, entry):
        entries = self._project_store(name)
        entry['created'] = time.monotonic()
        entries[key] = entry
        while len(entries) > self._PROJECT_LIMIT or sum(v.get('bytes', 0) for v in entries.values()) > self._PROJECT_BYTES:
            entries.popitem(last=False)

    def _project_id(self, obj):
        return self.save_obj(obj)

    def _project_state(self):
        song = self.ableton.song()
        def device_tree(devices):
            result = []
            for device in devices:
                chains = tuple(device.chains) if getattr(device, 'can_have_chains', False) else ()
                if getattr(device, 'can_have_drum_pads', False):
                    chains += tuple(device.return_chains)
                result.append((self._project_id(device), [(self._project_id(c), device_tree(c.devices)) for c in chains]))
            return result
        tracks = []
        for track in tuple(song.tracks) + tuple(song.return_tracks) + (song.master_track,):
            owns_clips = track in song.tracks and not getattr(track, 'is_foldable', False)
            clips = [(self._project_id(c), c.start_time, c.end_time) for c in track.arrangement_clips] if owns_clips else []
            slots = [self._project_id(s.clip) if s.has_clip else None for s in track.clip_slots] if owns_clips else []
            tracks.append((self._project_id(track), device_tree(track.devices), clips, slots))
        encoded = json.dumps(tracks, separators=(',', ':'), allow_nan=False)
        return song, hashlib.sha256(encoded.encode()).hexdigest()

    def copilot_project_read(self, ns):
        song, digest = self._project_state()
        rev = secrets.token_urlsafe(9)
        self._project_put('_project_revisions', rev, dict(song=song, digest=digest, valid=True))
        return dict(rev=rev, tracks=len(song.tracks), return_tracks=len(song.return_tracks))

    @staticmethod
    def _project_failure(code, message, applied=False):
        return dict(status='error', code=code, message=message, applied=applied,
                    action=('Inspect the current project before any new edit; do not blindly retry with a new revision.'
                            if applied == 'unknown' else 'Call get_project_state and reread the target objects, then replan.'))

    def copilot_project_edit(self, ns, operation, payload, expected_rev, operation_id=None):
        fingerprint = hashlib.sha256(json.dumps([operation, payload, expected_rev], sort_keys=True, allow_nan=False).encode()).hexdigest()
        key = operation_id or fingerprint
        if not isinstance(key, str) or not 1 <= len(key) <= 128:
            return self._project_failure('INVALID_ARGUMENT', 'operation_id must contain 1–128 characters.')
        song = self.ableton.song()
        receipt = self._project_store('_project_receipts').get(key)
        if receipt and receipt['song'] == song:
            if receipt['fingerprint'] != fingerprint:
                return self._project_failure('PROJECT_OPERATION_ID_REUSED', 'This operation_id was used with different arguments; use a new ID for a new intent.')
            result = copy.deepcopy(receipt['result'])
            result.pop('rev', None)
            result.update(replayed=True, action='Historical receipt only. Objects may have changed or been undone. Reread before another edit.')
            return result
        entry = self._project_store('_project_revisions').get(expected_rev)
        if not entry or not entry['valid'] or entry['song'] != song:
            return self._project_failure('PROJECT_STATE_EXPIRED', 'Project revision expired or was consumed; no edit was executed.')
        if self._project_state()[1] != entry['digest']:
            entry['valid'] = False
            return self._project_failure('PROJECT_STATE_CONFLICT', 'The user or another client changed the project structure. No edit was executed; reread and replan.')
        try:
            mutation = self._project_prepare(operation, payload)
        except Exception as error:
            return self._project_failure(getattr(error, 'code', 'INVALID_ARGUMENT'), str(error))
        for revision in self._project_store('_project_revisions').values():
            revision['valid'] = False
        # Reserve before calling Live: failures/readback loss must not become repeatable writes.
        result = self._project_failure('PROJECT_WRITE_UNCERTAIN', 'Execution outcome is uncertain.', 'unknown')
        try:
            data = mutation()
            result = dict(status='ok', data=data, **self.copilot_project_read(ns))
        except Exception as error:
            result = self._project_failure(getattr(error, 'code', 'PROJECT_WRITE_UNCERTAIN'), str(error), 'unknown')
        self._project_put('_project_receipts', key, dict(song=song, fingerprint=fingerprint, result=copy.deepcopy(result), bytes=len(json.dumps(result))))
        return result

    def _project_track(self, track_id, allow_return=True):
        song = self.ableton.song()
        for tracks, is_return in ((song.tracks, False), (song.return_tracks if allow_return else (), True)):
            for index, track in enumerate(tracks):
                if self._project_id(track) == track_id:
                    return track, index, is_return
        raise ProjectError('PROJECT_TARGET_MISSING', 'Track is no longer in this Set. Reread tracks; no mutation performed.')

    @staticmethod
    def _project_number(value, positive=False):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or (value <= 0 if positive else value < 0):
            raise ValueError('Invalid position or length')
        return value

    def _project_prepare(self, operation, payload):
        from .Track import Track
        from .Clip import Clip
        from .Device import Device
        song = self.ableton.song()
        if operation == 'create_track':
            kind = payload['type']
            if kind not in ('midi', 'audio', 'return'):
                raise ValueError('Unsupported track type')
            index = payload.get('index', 0)
            if not isinstance(index, int) or isinstance(index, bool) or not 0 <= index <= len(song.tracks):
                raise ValueError('Track index is out of range')
            def mutate():
                with self._copilot_undo_step():
                    track = song.create_return_track() if kind == 'return' else getattr(song, 'create_' + kind + '_track')(index)
                    return Track.serialize_track(track)
            return mutate
        if operation == 'create_clips_batch':
            clips = payload['clips']
            if not isinstance(clips, list) or not 1 <= len(clips) <= 128:
                raise ValueError('Supply 1–128 clips')
            def mutate():
                results = []
                for item in clips:
                    try:
                        fn = self._project_prepare('create_midi_clip', item)
                    except Exception as error:
                        results.append(dict(track_id=item.get('track_id'), status='error', applied=False, error=str(error)))
                        continue
                    try:
                        results.append(dict(track_id=item['track_id'], status='ok', clip=fn()))
                    except Exception as error:
                        results.append(dict(track_id=item['track_id'], status='error', applied='unknown', error=str(error)))
                return dict(status='ok' if all(r['status'] == 'ok' for r in results) else 'partial' if any(r['status'] == 'ok' for r in results) else 'error', results=results)
            return mutate
        track, index, is_return = self._project_track(payload['track_id'])
        if operation in ('delete_track', 'duplicate_track'):
            if operation == 'duplicate_track' and is_return:
                raise ValueError('Return tracks cannot be duplicated by this tool')
            def mutate():
                with self._copilot_undo_step():
                    if operation == 'delete_track':
                        (song.delete_return_track if is_return else song.delete_track)(index)
                        return dict(deleted=payload['track_id'])
                    song.duplicate_track(index)
                    return Track.serialize_track(song.tracks[index + 1])
            return mutate
        if operation == 'delete_device':
            device_id = payload['device_id']
            matches = [i for i, device in enumerate(track.devices) if self._project_id(device) == device_id]
            if not matches:
                raise ProjectError('PROJECT_TARGET_MISSING', 'Device is no longer a direct child of the specified track; no mutation performed.')
            def mutate():
                with self._copilot_undo_step():
                    track.delete_device(matches[0])
                    return dict(deleted=device_id)
            return mutate
        if operation == 'load_device':
            import Live
            browser = Live.Application.get_application().browser
            item = self.get_obj(payload['device_id'])
            if not item.is_loadable:
                raise ValueError('Browser item is not loadable; choose a loadable item')
            # Reject hot-swap mode: loading there can replace an existing device elsewhere.
            if browser.hotswap_target is not None:
                raise ValueError('Exit browser hot-swap mode before loading a device')
            def mutate():
                before = {self._project_id(d) for d in track.devices}
                song.view.selected_track = track
                if song.view.selected_track != track:
                    raise RuntimeError('Could not select requested track')
                with self._copilot_undo_step():
                    browser.load_item(item)
                added = [Device.serialize_device(d) for d in track.devices if self._project_id(d) not in before]
                if not added:
                    raise RuntimeError('Load returned without a new device on the target track. Inspect Live for a pending dialog or load failure; do not load again blindly.')
                return dict(track_id=payload['track_id'], devices=added)
            return mutate
        if operation in ('create_midi_clip', 'create_audio_clip', 'duplicate_clip_to_track'):
            if is_return:
                raise ValueError('Clips require a regular track')
            position = self._project_number(payload['position'] if operation == 'create_audio_clip' else payload['time'])
            if operation == 'create_midi_clip':
                length = self._project_number(payload['length'], positive=True)
                if not track.has_midi_input:
                    raise ValueError('A MIDI track is required')
                def mutate():
                    import Live
                    app = Live.Application.get_application()
                    native = (app.get_major_version(), app.get_minor_version()) >= (12, 2)
                    if native:
                        with self._copilot_undo_step():
                            return Clip.serialize_clip(track.create_midi_clip(position, length))
                    return self.copilot_create_arrangement_midi_clip(track, position, length)
                return mutate
            if operation == 'create_audio_clip':
                import os
                file_path = payload['file_path']
                if not track.has_audio_input or not os.path.isabs(file_path) or not os.path.isfile(file_path):
                    raise ValueError('An audio track and existing absolute file path are required')
                def mutate():
                    with self._copilot_undo_step():
                        return Clip.serialize_clip(track.create_audio_clip(file_path, position))
                return mutate
            clip_id = payload['clip_id']
            clips = list(track.arrangement_clips) + [s.clip for s in track.clip_slots if s.has_clip]
            # The native API duplicates clips belonging to this track.
            source = next((c for c in clips if self._project_id(c) == clip_id), None)
            if source is None:
                raise ProjectError('PROJECT_TARGET_MISSING', 'Clip does not belong to the target track; reread its current owner.')
            def mutate():
                with self._copilot_undo_step():
                    return Clip.serialize_clip(track.duplicate_clip_to_arrangement(source, position))
            return mutate
        raise ValueError('Unsupported project operation: ' + str(operation))

    def copilot_browser_list(self, ns, category, folder_id=None, query='', cursor=None, limit=25):
        """Immediate children only: no recursive full-library scan or name-key collisions."""
        import Live
        if category not in ('audio_effects', 'instruments', 'plugins', 'samples', 'drums', 'midi_effects', 'sounds', 'user_library', 'user_folders'):
            raise ValueError('Unsupported browser category')
        if not isinstance(limit, int) or not 1 <= limit <= 100 or not isinstance(query, str) or len(query) > 128:
            raise ValueError('Invalid browser limit/query')
        browser = Live.Application.get_application().browser
        if folder_id:
            folder = self.get_obj(folder_id)
            if not folder.is_folder:
                raise ValueError('Item is not a browser folder')
            children = folder.children
            folder_key = self._project_id(folder)
        elif category == 'user_folders':
            children = browser.user_folders
            folder_key = category
        else:
            children = getattr(browser, category).children
            folder_key = category
        matched = [i for i in children if query.casefold() in i.name.casefold()]
        # BrowserItem Python wrapper IDs can change between reads; fingerprint stable URIs instead.
        digest = hashlib.sha256(json.dumps([(getattr(i, 'uri', ''), i.name, bool(i.is_folder), bool(i.is_loadable)) for i in matched]).encode()).hexdigest()[:12]
        offset = 0
        if cursor:
            entries = self._project_store('_browser_cursors')
            entry = entries.get(cursor)
            if not entry or entry['folder'] != folder_key or entry['query'] != query or entry['digest'] != digest:
                raise ValueError('Browser cursor expired or listing changed. Restart this folder query without a cursor.')
            offset = entry['offset']
        page = [dict(id=self._project_id(i), name=i.name, is_folder=bool(i.is_folder), is_loadable=bool(i.is_loadable)) for i in matched[offset:offset + limit]]
        next_cursor = None
        if offset + limit < len(matched):
            next_cursor = secrets.token_urlsafe(9)
            self._project_put('_browser_cursors', next_cursor, dict(folder=folder_key, query=query, digest=digest, offset=offset + limit))
        return dict(items=page, next_cursor=next_cursor, total=len(matched), scope='folder_children')
