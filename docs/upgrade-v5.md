# ableton-js 5.x integration

The integration branch adapts PR #18 and PR #19 to the published `ableton-js@5.0.2` API. It does not merge or publish the existing release PR #22. Package version remains 0.9.0 until Release Please prepares the final release.

## Requirements and installation

- Node.js 22.16+ and Live 11/12. Live 10 is excluded because upstream v5 dropped its Python 2 transport.
- Reinstall the **matching v5 Remote Script**, then restart Live. A Node dependency upgrade alone is insufficient.
- `node bin/cli.js --install-scripts` installs from a built checkout. Use `ABLETON_USER_LIBRARY` for a non-default library location.
- Existing scripts are backed up as `AbletonJS.backup-<timestamp>`. To roll back, restore the old script and old Node dependency together.
- v5 `Config.py` is preserved. v4 configuration is retained in the backup; the new script uses WebSocket defaults.
- `ABLETON_HOST` / `ABLETON_PORT` / `ABLETON_PASSWORD` configure the client; defaults are localhost / 39031 / no password. These must match the Remote Script configuration.

## Automated checks

Run `yarn install --immutable`, `yarn build`, `yarn test:run`, `yarn test:smoke`, and `yarn lint`.

Regression coverage includes existing Session clip preservation, concurrent creation on one track, staging cleanup, failed writes, duplicate cue positions, restoration failures, recording guards, rack/chain/pad serialization, connection options, recording count-in/manual-stop cleanup, and script installation backups. The smoke test starts the built server over real MCP stdio and checks all 48 tools without connecting to a Live instance.

`yarn test:integration` is separate and explicitly connects to Live. Its current tests only read tempo and check MCP connectivity. They do not replace the manual acceptance checks below.

## Live acceptance — Live 12.4.6 passed

Validated on macOS with Live 12 Suite **12.4.6**, Node.js **24.19.0**, and matching **5.0.2** Node client/Remote Script on 2026-09-19. Live 11 has not been tested on hardware. Version routing for Live 11, 12.0, 12.1, 12.2, 12.4 and a future major version is covered by unit tests.

- Build, 38 unit tests, 48-tool offline MCP smoke, lint and whitespace checks passed.
- All 3 read-only integration tests passed.
- All 9 groups in `tests/live-acceptance.mjs` passed: track enumeration; same-track arrangement batch creation and occupied Session clip preservation; native creation with full Session slots while preserving every Session clip; MIDI note add/read/modify/replace and snapshot rollback; cue naming/duplicate protection/deletion with stopped and playing transport; recording guard; populated 505 Core Kit pads/chains/devices/mixer controls; audio clips and enum writes; timed recording and manual-stop cleanup. Some related checks share a group.
- `tests/live-reconnect.mjs` observed Live quit and restart while keeping the same MCP process alive. Offline errors remained responsive and tempo reads recovered automatically.
- Temporary tracks and cues were cleaned up. The disposable Set was discarded; Live was reopened with a fresh empty Set. The previous 4.1.0 script remains backed up alongside the installation as `AbletonJS.backup-1789822736577`.

To repeat, open an empty disposable Set with the Core Library's `505 Core Kit.adg` installed. Close other automation clients and avoid editing during the test. The write test refuses Sets containing clips or cues and only deletes fixture tracks it creates. It changes the transport and marks the Set dirty; discard the Set afterwards.

```sh
npm run test:integration
ABLETON_EMPTY_SET_TEST=1 npm run test:live
npm run test:reconnect
# After READY appears, quit and reopen Live within three minutes.
```

`test:live` verifies recording transport, count-in and stopping without arming an input. Actual audio capture/routing and sample-accurate recording boundaries are not covered. Timed stop polls every 100 ms plus API latency.

## Remaining boundaries

- Cue edits are serialized against other cue edits from this process. Live UI actions and other clients can still alter the playhead during an operation; avoid concurrent editing during acceptance.
- Arrangement creation uses `Track.createMidiClip(startTime, length)` on Live 12.2+. Live 11 and Live 12.0–12.1 use an empty Session slot as staging space. Both paths serialize same-track requests. Native errors propagate without falling back to staging, avoiding duplicate writes after uncertain failures.
- The batch-note snapshot/rollback expansion is a follow-up, not included here.
- Repeat acceptance on Live 11 before advertising that version as tested. Windows, older Live 12 versions, and non-drum racks still need hardware acceptance.
- Upstream 5.0.2 returns numeric strings for some enum reads on Live 12.4.6 (for example monitoring `"2"` = OFF), although writes require names such as `OFF`, `stereo_split`, `trigger`, and `beats`. Do not pass numeric readback values directly into write tools.
- Live links pad/chain mute and solo behavior; enabling/disabling solo can override mute. Acceptance toggles each control separately.
- Timed recording and cue edits serialize transport changes from this process; external clients and UI actions can still interfere.

## Release order

1. Complete automated checks and Live acceptance.
2. Review and merge the integration changes into `main`.
3. Let Release Please refresh the release PR from the final `main`; include the breaking runtime/protocol requirements.
4. Review the generated version/changelog and merge the release PR only when ready to publish.

Upstream references: [5.0.0 protocol change](https://github.com/leolabs/ableton-js/releases/tag/v5.0.0), [Chain/DrumPad support](https://github.com/leolabs/ableton-js/pull/139), [CuePoint name support](https://github.com/leolabs/ableton-js/pull/141).
