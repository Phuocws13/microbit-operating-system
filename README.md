# Integration status

## Development branch

`os/four-app-kernel`

The default `main` branch has not been changed. The development branch contains the four-app integration, MakeCode project configuration, native audio backend, regression checks and build workflows.

## Implemented OS integration

- Exactly four foreground applications: Games, Clock, Sensors and Music.
- One OS-owned `basic.forever` scheduler; app-owned forever loops have been removed.
- 5×5 boot animation, centre-LED blink, A+B startup gate and four-icon menu.
- A/B menu navigation; long A+B launches the selected app.
- Short A+B from the main menu enters CODAL wait-mode low power; A and B are configured as wake sources.
- Application start/update/stop lifecycles and exit callbacks.
- Clock elapsed-time and persistence service runs as a system service; BLE UART is an OS-level service available while awake, independent of the foreground app.
- Games V14.1 engine configuration and deferred app exit are preserved.
- Sensors uses the onboard accelerometer, compass, temperature sensor and microphone; the microphone buffer is reused rather than reallocated on page transitions.
- Music remains Smart Chord Player V3.10.1 with exactly one native synthesizer voice and the existing monophonic song/converter model.
- Native audio C++ and public TypeScript wrapper namespaces are separated to prevent generated ambient declaration conflicts.

## Open the project in Microsoft MakeCode

The editable project is the complete source tree on the `os/four-app-kernel` branch. To open it in the Microsoft MakeCode micro:bit editor:

1. Open [MakeCode for micro:bit](https://makecode.microbit.org/).
2. Choose **Import** and then **Import URL**.
3. Paste this branch URL: `https://github.com/Phuocws13/microbit-operating-system/tree/os/four-app-kernel`.
4. Let MakeCode resolve the project dependencies. The native C++ audio extension requires the V2 CODAL target; this project intentionally excludes the V1 DAL variant.

The CI build also publishes `built/mbcodal-binary.hex`. In MakeCode, use **Import** → **Import File** to load a downloaded `.hex` file when you want to inspect or continue from the compiled project metadata, or use the source-branch URL above for the canonical editable source. The `.hex` is the compiled V2 firmware; it is not a substitute for the source tree when making changes.

If MakeCode reports an unsupported native extension or target, do not remove the C++ files or switch to V1. Use the V2 CODAL build and report the exact editor error.

## Build and regression validation

The following hosted checks have passed:

- Source-integrity workflow: [run 46412698318](https://github.com/Phuocws13/microbit-operating-system/actions/runs/46412698318)
- MakeCode V2 build and artifact upload: [run 46412698739](https://github.com/Phuocws13/microbit-operating-system/actions/runs/46412698739)
- Editor version: MakeCode micro:bit beta v9.1.2.
- Native V2 build produced `built/mbcodal-binary.hex`.
- Uploaded firmware artifact: `microbit-v2-os-5f24306b44d1e89904ccf1dc0d228c802c394e61`, 457,115 bytes, retained until 2026-12-30.

The artifact belongs to commit `5f24306b44d1e89904ccf1dc0d228c802c394e61`. Later changes described below affect CI workflow filtering, regression checks and documentation, not application source or firmware contents.

## Build-system fixes

- Root `pxt.json` excludes the V1 DAL variant and selects the V2 CODAL build.
- The Sensors microphone package is explicit; Flash Storage and Power dependencies remain pinned to their tested versions.
- The audio TypeScript wrappers call a distinct native C++ namespace.
- Root `shims.d.ts` and `enums.d.ts` remain empty so MakeCode can generate metadata without declaration conflicts.
- Successful MakeCode builds upload only the `mbcodal-binary.hex` V2 firmware.
- CI uses concurrency cancellation, and documentation-only changes are excluded from the expensive build and source-check workflows. Both workflow triggers still include `main`, `os/**`, and pull requests to `main`.

## Outstanding physical-device validation

No firmware flash or physical micro:bit V2 test has been performed as part of this work. The following are still required:

1. Flash the V2 CODAL artifact to the actual board.
2. Test boot, A/B/A+B timing, menu navigation, app launch and repeated app exit/re-entry.
3. Test Games controls and Echo Maze performance, especially at higher difficulty.
4. Test Clock BLE synchronization, flash checkpoint and elapsed-time behavior across low-power wait.
5. Test all four Sensors pages and compass calibration.
6. Listen to Music playback; test repeated notes, rests, volume ramp, playback speed, visualizer and speaker shutdown/re-entry.
7. Measure idle current and confirm A/B wake behavior on the physical hardware.

The hosted build proves that the project compiles for the V2 target; it does not prove runtime behavior, battery life, clock accuracy or audio quality on a physical board.
