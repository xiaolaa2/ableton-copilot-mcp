# Conditional MIDI Editing Protocol (v2)

MIDI writes require `expected_rev` from `get_clip_notes` or `read_notes_from_clips` in the same MCP process. Even an empty clip must be read first. After a conflict, reread the affected clip and replan; do not replay the stale edit with a newer revision.

## Runtime & Capability Negotiation

- Full-state reads require Ableton Live's `get_all_notes_extended` API (**Live 11.1+**). Unsupported versions fail closed with `MIDI_STATE_UNSUPPORTED`; non-MIDI v5 tools remain usable on Live 11.0.
- On every connection, the server probes `copilot_midi_protocol` for protocol version `2` and all required capabilities (`conditional_delete`, `property_guard`, `selective_undo`, `idempotency`, `delta_read`, `native_undo_group`, `project_undo_group`, `project_guard_v1`).
- Installing stock upstream `ableton-js` alone is insufficient: missing or mismatched extensions fail closed with `MIDI_GUARD_UNAVAILABLE` and instruct the user to run `--install-scripts` (or `init_ableton_js`) and restart Live.

## Read Modes & Revision Tokens

### Full and Range-Scoped Reads

Read the entire clip with `get_clip_notes({clip_id})`:

```json
{"clip_id":"live_123","mode":"full","rev":"opaque12char","notes":[],"context":{}}
```

- Notes use abbreviated keys (`id`, `p`, `t`, `d`, `v`, `m`, `pr`, `rv`, `vd`).
- Read fingerprints include notes outside clip/loop markers, negative times, and pitch `127`.
- To read a specific region, supply **all four** range fields: `from_pitch`, `pitch_span`, `from_time`, `time_span`. Supplying only some is rejected. Batch reads (`read_notes_from_clips`) return the same structure per clip.

### Incremental Delta Reads (`since_rev`)

Call `get_clip_notes({clip_id, since_rev: oldRev})` with the same range scope as the baseline:

```json
{"clip_id":"live_123","mode":"delta","since_rev":"oldRev","rev":"newRev","added":[],"removed":[42],"modified":[{"id":43,"v":80}],"context":{}}
```

- `added` contains complete notes, `removed` contains note IDs, and `modified` contains only changed fields plus `id`. Notes moving across a range boundary appear as removal/addition.
- Failed or consumed write revisions retain their read snapshot for delta calculation, though they remain unusable for writing.
- An expired, evicted, different-Set, or different-range baseline automatically falls back to `mode: "full"` with `notes` and `fallback: "baseline_unavailable"`.

### Token & Cache Bounds

`rev` is an opaque 12-character token backed by a SHA-256 state fingerprint, read scope, Clip/Set references, and timestamp inside the Remote Script. Revision snapshots, operation receipts, and selective-undo records each enforce a **2,048-entry / 30-minute / 16 MiB** in-memory budget. Oversized snapshots keep their writable revision fingerprint without retaining a delta baseline. Disconnects, reconnects, or MCP restarts invalidate client-side tokens and require a fresh read.

## Guarded Writes, Idempotency & Selective Undo

### Write Semantics

- **Sparse patches**: `modify_clip_notes({clip_id, expected_rev, notes:[{note_id:42, velocity:90}]})` modifies only supplied fields. Unknown IDs, duplicate patch IDs, and invalid fields are rejected before mutation.
- **Return payloads**: Successful `add`/`replace`/`modify`/`remove`/property calls return `{status:"ok", rev}` (`add`/`replace` also return `note_ids` in input order, plus `normalized_notes` if Live rounds floating-point values or truncates overlapping same-pitch note durations). `crop_clip` and `duplicate_clip_loop`/`duplicate_clip_region` return `{status:"ok", action:"read_notes_again"}` without a new `rev` so the client reads generated notes before further edits. Snapshot-enabled tools wrap responses as `{history_id, result}`.
- **Conflicts**: A stale single-clip write returns `isError: true` with `code: "MIDI_STATE_CONFLICT"` and `applied: false` (no replacement revision or full note dump is returned). Batch writes (`write_notes_to_clips`, `set_clips_property`) evaluate each clip independently and return per-entry outcomes.

### Scope & Concurrency Boundaries

- Covered operations: `add_notes_to_clip`, `modify_clip_notes`, `remove_clip_notes`, `remove_notes_by_ids`, `replace_clip_notes`, `write_notes_to_clips`, MIDI `crop_clip`, `duplicate_clip_loop`, `duplicate_clip_region`, MIDI `set_clips_property`, MIDI `delete_clip`, and `rollback_by_history_id`.
- Whole-clip reads are required for `replace_clip_notes`, `crop_clip`, duplication, MIDI clip property edits, MIDI `delete_clip`, and `rollback_by_history_id`. Partial-read tokens only authorize edits/deletions strictly contained within the read region.
- The state fingerprint covers all nine extended note fields plus `start_marker`, `end_marker`, `loop_start`, `loop_end`, `looping`, arrangement `start_time`/`end_time`, and time signature. Property writes and `delete_clip` additionally verify target clip metadata against the read snapshot. Clip name, color, selection, and playhead movement do not block note-only edits. MPE expression curves and automation envelopes are outside this protocol.
- Same-clip operations are serialized in Node, rechecked after SQLite snapshot persistence, and validated + mutated synchronously within a single Live command tick. Writes are refused while clip, Session, or Arrangement recording is active. Every attempted mutation invalidates prior tokens for that clip.
- Multi-step mutations are not atomic database transactions: `MIDI_WRITE_INCOMPLETE` (script error/readback mismatch) and `MIDI_WRITE_UNCERTAIN` (lost reply/disconnect) report `applied: "unknown"`, invalidate tokens, and never auto-retry or restore stale full snapshots.

### Idempotent Retries (`operation_id`)

Guarded MIDI tools accept an optional `operation_id` (or derive a deterministic internal ID when omitted, scoped per clip in batches).
- If a reply is lost, retry with the **exact original arguments, `expected_rev`, and `operation_id`**.
- The Remote Script checks retained receipts *before* checking whether `expected_rev` was consumed. Exact retries return `replayed: true` and the historical outcome without mutating Live again (`rev` is omitted; reread before the next edit). Reusing an `operation_id` with different arguments is rejected with `MIDI_OPERATION_ID_REUSED`.

### Selective Undo (`rollback_by_history_id`) & Native Undo Grouping

- **Selective undo**: Reverses only the exact before/after diff of a recorded note operation—deleting notes it added, restoring notes it deleted (with new Live note IDs), and reverting only the fields it modified on retained notes. Unrelated user-added notes and edits to other fields are preserved. If any affected note/field was modified again afterward, rollback fails closed before mutation with `MIDI_UNDO_CONFLICT`. Requires a fresh whole-clip `expected_rev` and a non-expired undo record (`MIDI_UNDO_EXPIRED` if evicted or restarted).
- **Native Live Undo (`Cmd+Z` / `Ctrl+Z`)**: Every guarded MIDI write (including multi-step `replace_clip_notes`, crop/duplicate, MIDI properties/deletion, and selective rollback) executes inside a single `Song.begin_undo_step()` / `end_undo_step()` block within one Live tick, closing in `finally`. Batch operations group each clip independently. Reads, rejected conflicts, and replayed receipts never open undo groups.

## Error Recovery Reference

| Situation | `recovery` | Required next step |
| --------- | ---------- | ------------------ |
| State conflict or expired revision | `reread_replan` | Call `get_clip_notes` for fresh notes/`rev` and replan; never replay the stale edit |
| Insufficient read scope | `read_full_clip` | Call `get_clip_notes` without range parameters |
| Recording active | `stop_recording` | Stop recording in Live, then reread |
| Invalid arguments or reused `operation_id` | `fix_arguments` | Fix arguments; use a fresh `operation_id` for a new intent |
| Missing or outdated Remote Script | `install_script` | Run `--install-scripts` (or `init_ableton_js`) and restart Live |
| Uncertain or partial write | `inspect_outcome` | Read current clip notes to inspect actual state before planning further edits |
| Selective undo conflict or expired record | `manual_review` | Read current notes and plan an explicit edit; never restore a stale full snapshot |
