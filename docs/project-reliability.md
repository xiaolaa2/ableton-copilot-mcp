# Project Edit Reliability, Native Undo & API Migration

## Structural Revision Guard (`expected_project_rev`)

### Breaking Tool Contracts

- `delete_track` and `duplicate_track` require `track_id` (replacing positional `index` / `type`).
- `delete_device` requires `track_id` and `device_id` (replacing device index) and verifies direct ownership on that track before deletion.
- `load_device` requires an explicit `track_id`, rejects active browser hot-swap mode, selects the target track and loads synchronously in one tick, and returns newly added device IDs (reporting an uncertain outcome if a plugin dialog blocks or no new device appears).
- All structural tools—`create_track`, `delete_track`, `duplicate_track`, `load_device`, `delete_device`, `create_midi_clip`, `create_audio_clip`, `duplicate_clip_to_track`, and `create_clips_batch`—require `expected_project_rev` obtained from `get_project_state` (or from the preceding successful structural edit's response).
- Structural responses return `{status, data, rev, tracks, return_tracks}`. `create_clips_batch` reports per-entry outcomes under `data.results` with overall `data.status` (`ok`, `partial`, or `error`), distinguishing rejected entries (`applied: false`) from uncertain/partial failures (`applied: "unknown"`).

Example workflow:

```json
{"name":"get_project_state","arguments":{}}
{"name":"load_device","arguments":{"device_id":"browser_item_id","track_id":"live_track_id","expected_project_rev":"returned_rev","operation_id":"load-gain-1"}}
```

Always resolve track, device, and browser IDs from current reads—Live Undo/Redo can recreate restored objects with new IDs.

### Conflict Protection & Idempotent Receipts

- **Topology fingerprint**: `get_project_state` hashes current track order, nested Rack/Chain/DrumPad device topology, Session clip slot occupancy, and Arrangement clip IDs/positions (excluding unsupported clip properties on group, return, and master tracks). Note contents, object names, and parameter values are excluded so parameter tweaks or MIDI edits do not invalidate structural revisions.
- **Single-tick check-and-mutate**: Structure comparison, target ID/ownership resolution, track selection, and native mutation execute synchronously in one Remote Script command. Prior project revisions are invalidated before mutation.
- **Retry receipts**: Project structural edits retain up to **512 revisions and 512 receipts for 30 minutes** (4 MiB payload cap). Exact retries (matching `operation_id` + arguments + original `expected_project_rev`) return the stored receipt (`replayed: true`, without a writable `rev`) *before* checking whether the revision was consumed—so retrying after a lost reply will never duplicate a track/device or recreate an item the user already undid. Reusing an explicit `operation_id` with altered arguments fails with `PROJECT_OPERATION_ID_REUSED`.
- On `PROJECT_STATE_CONFLICT`, call `get_project_state` and reread target objects before replanning. On `PROJECT_STATE_EXPIRED` or `PROJECT_WRITE_UNCERTAIN`, inspect current project state before issuing a new edit.

## Bounded Browser Pagination (`list_resources`)

`list_resources` browses one folder level at a time across built-in categories (`audio_effects`, `instruments`, `plugins`, `samples`, `drums`, `midi_effects`, `sounds`), `user_library`, and `user_folders` (Ableton sidebar **Places** for custom third-party sample packs), returning arrays so distinct items sharing a display name are preserved:

```json
{"type":"user_folders","limit":25}
{"type":"user_folders","folder_id":"places_pack_id","query":"Hardcore","limit":25}
{"type":"plugins","folder_id":"vst3_folder_id","query":"Kilohearts","limit":25}
```

Loading an audio sample (`is_loadable: true`, e.g. `.wav` / `.aif`) onto a MIDI track via `load_device` wraps it in a native `Simpler` device on that track.

- Returns `{items: [{id, name, is_folder, is_loadable}], total, next_cursor, scope: "folder_children"}`.
- `query` performs case-insensitive substring matching on immediate children only (no full-library recursive scan); descend into folders using `folder_id`.
- `limit` defaults to `25` (max `100`). Pass `cursor: next_cursor` with identical `folder_id` and `query` to fetch subsequent pages. Page state is fingerprinted via stable browser URIs; if folder contents change or the cursor expires, restart the folder query without `cursor`.

## Partial Failure Reporting

- **Property reads**: `get_*_properties` preserves readable fields and attaches `read_status: "partial"` plus a per-field `errors` map when individual properties fail. If every requested field fails (e.g. stale object ID), it returns `PROPERTY_READ_FAILED`. In `get_track_overview`, a failed MIDI note count is reported as `note_count: null` with `note_error` rather than a misleading `0`. Continuous device parameters omit unsupported `value_items` cleanly.
- **Batch & multi-field writes**: `set_tracks_property` awaits all entries and returns `{status, results}` with per-track error codes. Single-object `copilot_set_properties` validates properties up front, reports `applied_fields`, `failed_field`, and `applied` on mid-flight errors, and closes Undo groups in `finally`.

## Native Live Undo/Redo & Known API Boundaries

### Undo Grouping Coverage

Project and parameter edits execute inside `Song.begin_undo_step()` / `end_undo_step()` within a single Remote Script tick (never spanning WebSocket round trips, database I/O, or recording waits):
- Track volume, pan, panning mode, Sends, and mute; device parameters; Rack Chain and populated Drum Pad mute.
- Song content properties (such as tempo and groove amount) and audio clip properties.
- Track creation/duplication/deletion, clip creation/duplication/deletion/crop, device loading/deletion, and cue creation/deletion (renaming a newly created cue is a separate API call and undo step).
- On **Live 12.2+**, Arrangement MIDI clips are created directly via `track.create_midi_clip`. On **Live 11 and Live 12.0–12.1**, Session-slot staging, duplication to Arrangement, and temporary clip cleanup are grouped into a single native Undo step.
- Transport controls, playhead position, recording/arming, and view selection are excluded from Undo grouping.

### Non-Undoable Live API Exceptions (`undo_excluded`)

Ableton Live's Python API does **not** record native Undo entries for:
- **Track `name`**
- **Track, Chain, and Drum Pad `solo`**
- **Track `arm` / `implicit_arm` and view/fold states (`fold_state`, `is_showing_chains`)**

Tools that write these properties remain functional and include a compact `undo_excluded` list (e.g. `["live_123.name", "live_123.solo"]`) when any excluded field is set, reminding callers that pressing `Cmd+Z` / `Ctrl+Z` will revert grouped mixer/mute changes while leaving excluded fields unchanged. Note also that Live links pad/chain mute and solo states when solo is toggled.

### Additional Runtime Boundaries

- **v5 Enum Readback vs. Writes**: Upstream `ableton-js@5.0.2` may return numeric strings on some enum reads (e.g. `"2"` for monitoring `OFF`), whereas write schemas require string enum names (`IN`/`AUTO`/`OFF`, `stereo`/`stereo_split`, `trigger`/`gate`/`toggle`/`repeat`, `beats`/`tones`/`texture`/`repitch`/`complex`/`rex`/`complex_pro`). Do not feed raw numeric readback strings directly into write calls.
- **Transport Serialization**: Timed recording (`record_by_time_range`) and cue operations (`create_cue_point`, `delete_cue_point`) serialize transport access within this MCP process, but concurrent manual playhead/transport actions in Live's UI or external clients can still interfere.
