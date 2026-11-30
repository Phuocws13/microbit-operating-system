# Integration status

## Branch

`os/four-app-kernel` — integration work based on the OS repository's four standalone application sources.

## Completed in this integration pass

- Added the single OS scheduler and four-entry menu.
- Added the short boot animation and A+B startup gate.
- Added menu navigation and long-A+B application launch.
- Added short-A+B menu idle and long-A+B wake using the micro:bit V2 Power extension.
- Added lifecycle entry/update/stop functions to all four apps.
- Removed all four app-owned `basic.forever` loops so the OS owns foreground scheduling.
- Kept Clock's timekeeping/checkpoint logic running as an OS service while another app is foregrounded.
- Kept the canonical Music V3.10.1 source and added its separately maintained song library and native extension.
- Limited native Music voice initialization to one app-lifetime allocation and shut off speaker output when Music exits.
- Changed Sensors' two microphone-buffer resets to in-place element resets.
- Added source-structure checks and a GitHub Actions workflow.

## Important constraints and pending verification

- Games, Clock, Sensors and Music remain the only user-facing applications.
- The source changes preserve the existing Games engine configuration, sensor feature set, Clock BLE protocol and Music monophonic engine.
- Clock has no battery-backed RTC. The flash value is only a holdover checkpoint.
- Exact Clock time catch-up across Power-extension wait mode needs physical verification.
- The micro:bit V2 Power extension is pinned at v0.2.7; low-power entry and wake must be confirmed on the physical board.
- CI is restricted to the `mbcodal` variant because the OS and native audio backend use V2 CODAL-only interfaces; the V1 DAL build is intentionally excluded.
- The Sensors `microphone` package is declared explicitly to avoid relying on MakeCode's automatic migration.
- The Music native C++ extension compiled successfully in the hosted MakeCode/PXT V2 build on commit `5f24306b44d1e89904ccf1dc0d228c802c394e61`.
- No firmware flash or physical micro:bit V2 test has been performed as part of this change.

## Required next validation

1. Flash the generated `mbcodal-binary.hex` on the actual micro:bit V2.
2. Test boot/menu input timing and repeated application entry/exit.
3. Test Clock BLE synchronization, flash checkpoint behavior, and timekeeping across low-power wait.
4. Test Sensors sampling, Music playback/visualizer timing, and speaker shutdown/re-entry.
5. Measure idle current and verify button-based wake behavior on the physical board.


## Follow-up refinement

- Deferred Games application shutdown until after the current game-engine tick completes. This prevents the engine renderer from overwriting the OS menu during an app-exit transition.
- Made Music return immediately from its scheduler tick after an exit gesture has stopped audio.
- Hoisted the OS menu marker coordinates out of the renderer to avoid allocating a new array on every menu redraw.
- Added regression assertions for the Games display-transition race and Music's post-exit scheduler behavior.


## MakeCode build packaging correction

- The first automated MakeCode build resolved the pinned Flash Storage and Power packages, then failed because the nested local audio package was not materialized by the project builder.
- The root MakeCode manifest now lists the Music audio TypeScript shim and native C++ implementation directly as root-project source files. The original extension manifest is retained for provenance; the redundant local-package dependency is removed.
- The MakeCode V2 build now passes TypeScript and native C++ compilation; the V2 CODAL firmware artifact is uploaded by the workflow.


## Root shim declaration

- The MakeCode compiler's next validation pass requested a root-level `shims.d.ts` because the native C++ source is compiled in the main project.
- Added both root generated-metadata files to the manifest. They remain empty in source control so MakeCode can generate declarations without ambient/non-ambient conflicts.
- The successful MakeCode V2 build validates this packaging approach.


## Companion C++ enum metadata

- The subsequent MakeCode pass requested `enums.d.ts` after accepting the root `shims.d.ts`.
- Added the companion file and manifest entry. Both root generated metadata files are intentionally empty in source control and populated by the MakeCode build when required.


## Native shim namespace correction

- The V2 native C++ build reached firmware-hex generation, but TypeScript compilation then reported TS2384 overload-signature conflicts in generated `shims.d.ts`.
- Root cause: the public TypeScript wrapper namespace and the native C++ namespace had the same name. PXT generates ambient declarations from C++ and they collided with non-ambient TypeScript wrapper implementations.
- Kept the public TypeScript namespace `microbitPolyAudio` unchanged for Music compatibility.
- Renamed the native C++ namespace to `microbitPolyAudioNative` and redirected all six TypeScript `//% shim=` annotations to it.
- Added structural regression assertions that the two namespaces remain distinct and all six mappings remain connected.
- The MakeCode V2 build passed on commit `f7b6ee1910a1cfcf20f35b8257ba71e94b52e083` after the namespace split and empty generated-metadata files. The build log records creation of `built/mbcodal-binary.hex`.
- The successful build on commit `5f24306b44d1e89904ccf1dc0d228c802c394e61` uploaded `microbit-v2-os-5f24306b44d1e89904ccf1dc0d228c802c394e61` (457,115 bytes). The artifact expires on December 30, 2026. [Open the successful build](https://github.com/Phuocws13/microbit-operating-system/actions/runs/46412698739).
