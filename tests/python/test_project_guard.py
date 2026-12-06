import importlib.util
import pathlib
import sys
import types
import unittest
from contextlib import contextmanager
from unittest.mock import Mock, patch

root = pathlib.Path(__file__).parents[2]
package = types.ModuleType('project_test')
package.__path__ = [str(root / 'remote-script')]
sys.modules['project_test'] = package
spec = importlib.util.spec_from_file_location('project_test.CopilotProject', root / 'remote-script/CopilotProject.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class Obj(types.SimpleNamespace):
    pass

class Handler(module.CopilotProject):
    def __init__(self):
        self.objects = {}
        self.track = Obj(devices=[], arrangement_clips=[], clip_slots=[], has_midi_input=True, name='Fixture')
        self.song = Obj(tracks=[self.track], return_tracks=[], master_track=Obj(devices=[]), view=Obj(selected_track=None))
        self.ableton = Obj(song=lambda: self.song)
        self.groups = []
        self.counter = 0
    def save_obj(self, obj):
        key = str(id(obj))
        self.objects[key] = obj
        return key
    def get_obj(self, key):
        return self.objects[key]
    @contextmanager
    def _copilot_undo_step(self):
        self.groups.append('begin')
        try:
            yield
        finally:
            self.groups.append('end')

class GuardTests(unittest.TestCase):
    def setUp(self):
        self.h = Handler()
        self.modules = {}
        for name, method in [('Track', 'serialize_track'), ('Clip', 'serialize_clip'), ('Device', 'serialize_device')]:
            m = types.ModuleType('project_test.' + name)
            setattr(m, name, Obj(**{method: lambda obj: dict(id=str(id(obj)))}))
            self.modules['project_test.' + name] = m
        self.browser = Obj(hotswap_target=None)
        self.live = Obj(Application=Obj(get_application=lambda: Obj(browser=self.browser, get_major_version=lambda: 12, get_minor_version=lambda: 4)))
        self.modules['Live'] = self.live
        self.patch = patch.dict(sys.modules, self.modules)
        self.patch.start()
        self.addCleanup(self.patch.stop)
    def rev(self):
        return self.h.copilot_project_read(None)['rev']
    def edit(self, rev, operation='fake', payload=None, operation_id=None):
        return self.h.copilot_project_edit(None, operation, payload or {}, rev, operation_id)
    def test_replay_precedes_consumed_revision_and_has_no_writable_rev(self):
        mutate = Mock(return_value={'id': 'new'})
        self.h._project_prepare = Mock(return_value=mutate)
        rev = self.rev()
        first = self.edit(rev)
        again = self.edit(rev)
        self.assertEqual(first['status'], 'ok')
        self.assertTrue(again['replayed'])
        self.assertNotIn('rev', again)
        mutate.assert_called_once()
    def test_changed_structure_rejects_before_any_write(self):
        rev = self.rev()
        self.h.track.devices.append(Obj())
        self.h._project_prepare = Mock()
        result = self.edit(rev)
        self.assertEqual(result['code'], 'PROJECT_STATE_CONFLICT')
        self.assertFalse(result['applied'])
        self.h._project_prepare.assert_not_called()
    def test_uncertain_failure_is_receipted_and_not_reexecuted(self):
        mutation = Mock(side_effect=RuntimeError('failed after mutation'))
        self.h._project_prepare = Mock(return_value=mutation)
        rev = self.rev()
        self.assertEqual(self.edit(rev)['applied'], 'unknown')
        self.assertTrue(self.edit(rev)['replayed'])
        mutation.assert_called_once()
    def test_expired_receipt_and_consumed_revision_fail_closed(self):
        self.h._project_prepare = Mock(return_value=Mock(return_value={}))
        rev = self.rev()
        self.edit(rev)
        self.h._project_receipts.clear()
        self.assertEqual(self.edit(rev)['code'], 'PROJECT_STATE_EXPIRED')
        self.h._project_prepare.assert_called_once()
    def test_id_reuse_mismatch_restart_and_song_change_rejected(self):
        self.h._project_prepare = Mock(return_value=Mock(return_value={}))
        rev = self.rev()
        self.edit(rev, operation_id='id')
        self.assertEqual(self.edit(rev, payload={'different': 1}, operation_id='id')['code'], 'PROJECT_OPERATION_ID_REUSED')
        self.assertEqual(Handler().copilot_project_edit(None, 'fake', {}, rev)['code'], 'PROJECT_STATE_EXPIRED')
        self.h.song = Obj(tracks=[], return_tracks=[], master_track=Obj(devices=[]))
        self.assertEqual(self.edit(rev)['code'], 'PROJECT_STATE_EXPIRED')
    def test_expiry_and_bounded_storage(self):
        self.h._PROJECT_LIMIT = 2
        oldest = self.rev()
        self.rev()
        newest = self.rev()
        self.assertEqual(self.edit(oldest)['code'], 'PROJECT_STATE_EXPIRED')
        self.h._project_revisions[newest]['created'] -= 1801
        self.assertEqual(self.edit(newest)['code'], 'PROJECT_STATE_EXPIRED')
    def test_delete_resolves_current_object_and_preserves_neighbors(self):
        a, b = Obj(), Obj()
        self.h.track.devices = [a, b]
        self.h.track.delete_device = Mock(side_effect=lambda i: self.h.track.devices.pop(i))
        payload = dict(track_id=self.h.save_obj(self.h.track), device_id=self.h.save_obj(b))
        self.h.track.devices.reverse()
        result = self.edit(self.rev(), 'delete_device', payload)
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(self.h.track.devices, [a])
        self.h.track.delete_device.assert_called_once_with(0)
        self.assertEqual(self.groups if hasattr(self, 'groups') else self.h.groups, ['begin', 'end'])
    def test_wrong_device_owner_and_stale_track_id_do_not_mutate(self):
        self.h.track.delete_device = Mock()
        result = self.edit(self.rev(), 'delete_device', dict(track_id=self.h.save_obj(self.h.track), device_id='missing'))
        self.assertEqual(result['code'], 'PROJECT_TARGET_MISSING')
        self.h.track.delete_device.assert_not_called()
        self.assertFalse(self.edit(self.rev(), 'delete_track', {'track_id': 'missing'})['applied'])
    def test_load_targets_requested_track_and_reports_new_devices(self):
        item = Obj(is_loadable=True)
        def load(_):
            self.assertIs(self.h.song.view.selected_track, self.h.track)
            self.h.track.devices.append(Obj())
        self.browser.load_item = Mock(side_effect=load)
        args = dict(track_id=self.h.save_obj(self.h.track), device_id=self.h.save_obj(item))
        rev = self.rev()
        result = self.edit(rev, 'load_device', args)
        self.assertEqual(len(result['data']['devices']), 1)
        self.assertTrue(self.edit(rev, 'load_device', args)['replayed'])
        self.browser.load_item.assert_called_once()
    def test_unverified_load_is_uncertain_and_hotswap_is_rejected(self):
        item = Obj(is_loadable=True)
        self.browser.load_item = Mock()
        args = dict(track_id=self.h.save_obj(self.h.track), device_id=self.h.save_obj(item))
        rev = self.rev()
        self.assertEqual(self.edit(rev, 'load_device', args)['applied'], 'unknown')
        self.edit(rev, 'load_device', args)
        self.browser.load_item.assert_called_once()
        self.browser.hotswap_target = Obj()
        self.assertFalse(self.edit(self.rev(), 'load_device', args)['applied'])
    def test_browser_pages_keep_duplicate_names_and_expire_on_change(self):
        a, b = Obj(name='Same', uri='a', is_folder=False, is_loadable=True), Obj(name='Same', uri='b', is_folder=False, is_loadable=True)
        self.browser.plugins = Obj(children=[a, b])
        page = self.h.copilot_browser_list(None, 'plugins', query='same', limit=1)
        next_page = self.h.copilot_browser_list(None, 'plugins', query='same', limit=1, cursor=page['next_cursor'])
        self.assertNotEqual(page['items'][0]['id'], next_page['items'][0]['id'])
        self.assertIsNone(next_page['next_cursor'])
        self.browser.plugins.children.reverse()
        with self.assertRaisesRegex(ValueError, 'listing changed'):
            self.h.copilot_browser_list(None, 'plugins', query='same', cursor=page['next_cursor'])
    def test_browser_supports_user_folders_and_user_library(self):
        wav = Obj(name='SHC2 - Kick 1.wav', uri='wav1', is_folder=False, is_loadable=True)
        pack = Obj(name='sample pack', uri='pack', is_folder=True, is_loadable=False, children=[wav])
        self.browser.user_folders = [pack]
        self.browser.user_library = Obj(children=[wav])
        places = self.h.copilot_browser_list(None, 'user_folders')
        self.assertEqual(places['items'][0]['name'], 'sample pack')
        nested = self.h.copilot_browser_list(None, 'user_folders', folder_id=places['items'][0]['id'], query='kick')
        self.assertEqual(nested['items'][0]['name'], 'SHC2 - Kick 1.wav')
        lib = self.h.copilot_browser_list(None, 'user_library')
        self.assertEqual(lib['total'], 1)
    def test_batch_retains_partial_outcomes_and_replays_entire_result(self):
        original = self.h._project_prepare
        write = Mock(return_value={'id': 'clip'})
        def prepare(op, payload):
            if op != 'create_midi_clip':
                return original(op, payload)
            if payload['track_id'] == 'missing':
                raise ValueError('missing track')
            return write
        self.h._project_prepare = prepare
        args = dict(clips=[dict(track_id='ok'), dict(track_id='missing')])
        rev = self.rev()
        result = self.edit(rev, 'create_clips_batch', args)
        self.assertEqual(result['data']['status'], 'partial')
        self.assertFalse(result['data']['results'][1]['applied'])
        self.assertEqual(self.edit(rev, 'create_clips_batch', args)['data'], result['data'])
        write.assert_called_once()

    def test_main_return_and_group_tracks_do_not_read_unsupported_clip_properties(self):
        class NoClips(Obj):
            @property
            def arrangement_clips(self):
                raise RuntimeError('no arrangement clips')
            @property
            def clip_slots(self):
                raise RuntimeError('no clip slots')
        self.h.song.master_track = NoClips(devices=[])
        self.h.song.return_tracks = [NoClips(devices=[])]
        self.h.song.tracks.append(NoClips(devices=[], is_foldable=True))
        self.assertIsInstance(self.rev(), str)
