# BBC micro:bit V2 — Four-Application Operating System

A MakeCode TypeScript operating environment for the BBC micro:bit V2. The project integrates exactly four applications—Games, Clock, Sensors and Music—under one scheduler and a shared startup, menu, input and power lifecycle.

## Project files

- `main.ts` — boot animation, four-entry menu, application manager, idle/sleep handling and the sole OS scheduler.
- `microbit-Games.ts` — V14.1 game engine and built-in mini-games, adapted to the OS lifecycle.
- `microbit-Clock.ts` — software clock, BLE UART synchronization and flash checkpoint service.
- `microbit-Sensors.ts` — accelerometer, compass, temperature and microphone explorer.
- `microbit-Music.ts` — Smart Chord Player V3.10.1 monophonic player, adapted to the OS scheduler.
- `music.ts` — canonical generated song library from the Music application's V3.10.1 MakeCode project.
- `extensions/microbit-polyphonic-audio/` — vendored Music native audio source; its shim and C++ implementation are listed directly in the root project manifest.
- `pxt.json` — MakeCode project manifest and pinned extension dependencies.
- `shims.d.ts` and `enums.d.ts` — empty, generated-metadata placeholders required by the MakeCode native-source build. Do not add hand-written declarations to these files.

The four application source files are kept as separate files but compile into one MakeCode TypeScript project scope. Do not add import/export statements to the Games engine.

## Startup and menu controls

1. Power on: a short Roblox Studio-inspired 5×5 boot animation plays, with the centre LED blinking.
2. Startup gate: hold A+B for approximately 850 ms to open the main menu.
3. Menu: tap A for the previous application and B for the next application.
4. Launch: hold A+B for approximately 850 ms.
5. Main-menu idle: a short A+B press enters the low-power wait state.
6. Wake: press and hold A+B for approximately 850 ms. A or B can wake the processor, but a single-button press does not leave the idle state.

There are exactly four menu entries: Games, Clock, Sensors and Music. The touch-sensitive logo is not used.

## Application controls

### Games

- A/B navigate the existing mini-game selector and game-specific actions.
- Short A+B keeps its original game action (select/start in the mini-game menu, game action during gameplay, return from results).
- Long A+B exits Games only while its mini-game selector is displayed.
- The original 20 ms engine cadence, entity pool and chord-detection tuning are retained.

### Clock

- A displays the time; B displays the date.
- Long A+B is reserved for the existing Bluetooth UART synchronization toggle.
- Short A+B exits Clock.
- Clock timekeeping and flash-checkpoint service are updated by the OS even while another application is foregrounded.
- BLE UART is an OS-level service: advertising remains available while awake across app changes, pauses during explicit sleep, and resumes on wake when BLE is enabled. Leaving Clock does not disable it; dirty clock checkpoints remain managed by the OS.

### Sensors

- A/B navigate the sensor selector.
- Long A+B opens the selected sensor.
- Short A+B on a sensor page returns to the sensor selector; short A+B on that selector exits Sensors.
- Compass-specific long-press actions remain in place.

### Music

- Uses the canonical Smart Chord Player V3.10.1 and its single native synthesizer voice.
- Song selection, note scheduling, volume control, playback speed, rests and visualizer behavior remain in the application.
- Short A+B in the song selector exits Music; short A+B in the visualizer returns to the selector.
- Long A+B confirms a selected song or pauses/resumes playback according to the current screen.
- Music is updated by the OS at its dedicated 4 ms scheduler interval. The audio voice is initialized once, not allocated again on every app entry; speaker output is disabled on exit.

## Extensions and dependencies

The MakeCode manifest references:

- Core MakeCode micro:bit APIs.
- The explicit `microphone` package for the Sensors microphone meter.
- Bluetooth UART support for Clock.
- Flash Storage `v0.1.4` from `bsiever/microbit-pxt-flashstorage`.
- Power management `v0.2.7` from `microbit-foundation/pxt-microbit-v2-power`.
- The vendored `microbit-polyphonic-audio` TypeScript shim and native C++ implementation from the Music V3.10.1 repository. Both are root-project source files in `pxt.json`.

The audio backend and power-management runtime target the BBC micro:bit V2. CI selects the `mbcodal` build variant explicitly; the V1 DAL variant is not a valid target for this OS or its native audio backend. The C++ code must be built by the MakeCode/PXT toolchain. Do not replace it with the standard multi-voice Music API or change Music to a polyphonic architecture.

## Power and timing notes

- The OS uses a 20 ms scheduler cadence for the menu and non-Music applications, and the existing 4 ms Music playback cadence while Music is active.
- Inactive application update loops have been removed. Bluetooth callbacks and the Clock timekeeping service are retained as system-level services.
- The idle state uses the micro:bit V2 Power extension's wait-mode low-power request, with buttons A and B configured as wake sources.
- The Clock has no battery-backed RTC. Its flash checkpoint is a holdover timestamp, not an accurate current time after power loss. Real-world time still needs to be synchronized from its host.
- Elapsed-time catch-up after low-power wait uses the MakeCode running-time counter; exact clock continuity and wake behavior must be verified on the physical board.

## Opening in Microsoft MakeCode

- Canonical editable source: [development branch](https://github.com/Phuocws13/microbit-operating-system/tree/os/four-app-kernel).
- In MakeCode, select **Import → Import URL** and paste the branch URL to open the source project.
- The CI-produced `built/mbcodal-binary.hex` can be loaded through **Import → Import File** as a compiled V2 project/firmware artifact. Use the source branch for ongoing code edits.
- The project requires the V2 CODAL target because the Music app includes native C++ audio code. Do not switch it to the V1 DAL target.

## Validation

Run the repository's source-structure checks with:

```sh
python tests/check_os_structure.py
```

These checks validate project structure and integration invariants. The hosted MakeCode V2 workflow separately compiles the project and uploads `built/mbcodal-binary.hex` as a downloadable artifact. Neither CI workflow replaces physical testing on a BBC micro:bit V2.

After a successful MakeCode build, the workflow uploads `built/mbcodal-binary.hex` as the `microbit-v2-os-<commit>` artifact. **Hardware validation is still outstanding:** verify boot/menu input timing, repeated app entry/exit, BLE time synchronization, flash checkpoint behavior, Music audio and LED timing, idle-current behavior and wake-from-sleep on the actual device.


## Automated source checks

The GitHub Actions workflow runs `python tests/check_os_structure.py` for pushes to this development branch and pull requests targeting `main`. It checks integration structure and invariants; it is not a PXT compile or hardware test.


### Native audio source layout

The Music audio shim and `polyphonic.cpp` are included directly in the root `pxt.json` file list. The original standalone extension manifest is retained under `extensions/microbit-polyphonic-audio/` for provenance and independent packaging. This avoids a nested local-package lookup in the project builder.


The root `shims.d.ts` and `enums.d.ts` files are included in the MakeCode manifest but remain empty in source control. MakeCode generates the native declarations during compilation; hand-written declarations in these files can conflict with generated shim signatures.


### Native audio shim namespaces

The public TypeScript API remains in the `microbitPolyAudio` namespace. The C++ implementation uses the distinct internal namespace `microbitPolyAudioNative`, and the TypeScript `//% shim=` annotations map each public function to its matching native function. PXT generates ambient declarations from the native namespace; keeping the namespaces distinct prevents TypeScript overload-signature collisions.

## Latest CI verification — November 30, 2026

- The OS-level BLE update makes UART discoverable while the OS is awake, retains BLE across application changes, and pauses advertising during explicit low-power sleep.
- The Clock app's long A+B BLE toggle and UART time synchronization protocol remain available.
- Background Clock flash checkpoints remain deferred while Music is foregrounded to protect its 4 ms playback scheduler.
- MakeCode import guidance and BLE documentation are covered by source-integrity regression checks.
- Source-integrity checks passed on commit `7441ed3929a0558872569974204b6b2940244ccd`: [run 46419646120](https://github.com/Phuocws13/microbit-operating-system/actions/runs/46419646120).
- The MakeCode V2 CODAL build and firmware artifact upload passed on the same commit: [run 46419646052](https://github.com/Phuocws13/microbit-operating-system/actions/runs/46419646052).
- Firmware artifact: `microbit-v2-os-7441ed3929a0558872569974204b6b2940244ccd`, 457,007 bytes, retained until December 30, 2026.
- No physical-board test has been performed; Windows/Android BLE discovery, reconnection, sleep/wake, app transitions, battery use and Music playback still require hands-on validation.
