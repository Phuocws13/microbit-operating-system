#!/usr/bin/env python3
"""Static integration checks for the BBC micro:bit V2 four-app OS.

These checks catch source-structure regressions. They do not replace a PXT
compile, firmware build, or hands-on micro:bit V2 validation.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

APP_FILES = {
    "microbit-Games.ts": ("gamesAppStart", "gamesAppUpdate", "gamesAppStop", "gamesAppSetExitHandler"),
    "microbit-Clock.ts": ("clockAppStart", "clockAppUpdate", "clockAppStop", "clockAppSetExitHandler"),
    "microbit-Sensors.ts": ("sensorsAppStart", "sensorsAppUpdate", "sensorsAppStop", "sensorsAppSetExitHandler"),
    "microbit-Music.ts": ("musicAppStart", "musicAppUpdate", "musicAppStop", "musicAppSetExitHandler"),
}

DECLARATION = re.compile(
    r"^(?:export\s+)?(?:const|let|var|function|class|interface|enum|type)\s+"
    r"([A-Za-z_$][A-Za-z0-9_$]*)"
)


def read(relative_path: str) -> str:
    path = ROOT / relative_path
    if not path.is_file():
        raise AssertionError(f"Required project file is missing: {relative_path}")
    return path.read_text(encoding="utf-8")


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> None:
    manifest = json.loads(read("pxt.json"))
    require(manifest.get("name") == "microbit-four-app-os", "Unexpected MakeCode project name")

    expected_files = {
        "main.ts",
        "microbit-Games.ts",
        "microbit-Clock.ts",
        "microbit-Sensors.ts",
        "microbit-Music.ts",
        "music.ts",
        "shims.d.ts",
        "enums.d.ts",
        "extensions/microbit-polyphonic-audio/main.ts",
        "extensions/microbit-polyphonic-audio/polyphonic.cpp",
    }
    require(set(manifest.get("files", [])) == expected_files, "MakeCode source file list is incomplete or contains extras")

    dependencies = manifest.get("dependencies", {})
    for name in ("bluetooth", "microbit-pxt-flashstorage", "power", "microphone"):
        require(name in dependencies, f"Missing MakeCode dependency: {name}")
    require(
        manifest.get("disablesVariants") == ["mbdal"],
        "The root project must exclude the V1 DAL variant for its V2 CODAL audio backend",
    )
    require(
        dependencies["microphone"] == "*",
        "Sensor microphone package must be explicit and reproducible",
    )

    build_workflow = read(".github/workflows/makecode-build.yml")
    source_workflow = read(".github/workflows/os-source-integrity.yml")

    # Inspect each workflow's push and pull_request sections separately.
    # This catches duplicate YAML keys or putting a branch glob under paths-ignore.
    for workflow_name, workflow_text in (
        ("MakeCode", build_workflow),
        ("Source integrity", source_workflow),
    ):
        require("\n  push:\n" in workflow_text, f"{workflow_name} workflow is missing push triggers")
        require("\n  pull_request:\n" in workflow_text, f"{workflow_name} workflow is missing pull_request triggers")
        require("\nconcurrency:\n" in workflow_text, f"{workflow_name} workflow is missing concurrency configuration")

        push_block = workflow_text.split("\n  push:\n", 1)[1].split("\n  pull_request:\n", 1)[0]
        pr_block = workflow_text.split("\n  pull_request:\n", 1)[1].split("\nconcurrency:\n", 1)[0]
        push_branches = push_block.split("paths-ignore:", 1)[0]
        push_paths = push_block.split("paths-ignore:", 1)[1] if "paths-ignore:" in push_block else ""
        pr_branches = pr_block.split("paths-ignore:", 1)[0]
        pr_paths = pr_block.split("paths-ignore:", 1)[1] if "paths-ignore:" in pr_block else ""

        require(
            'branches:\n      - main\n      - "os/**"' in push_branches,
            f"{workflow_name} push trigger must include main and os/* branches",
        )
        require(
            'README.md' in push_paths and 'INTEGRATION_STATUS.md' in push_paths,
            f"{workflow_name} push trigger must ignore documentation-only edits",
        )
        require(
            'branches:\n      - main' in pr_branches,
            f"{workflow_name} pull_request trigger must target main",
        )
        require(
            'README.md' in pr_paths and 'INTEGRATION_STATUS.md' in pr_paths,
            f"{workflow_name} pull_request trigger must ignore documentation-only edits",
        )
        require('"os/**"' not in push_paths, f"{workflow_name} must not ignore os/* branches")
        require("cancel-in-progress: true" in workflow_text, f"Superseded {workflow_name} runs should be cancelled")

    require(
        "PXT_COMPILE_SWITCHES: csv---mbcodal" in build_workflow,
        "The V2-only OS must compile the CODAL variant, not the V1 DAL variant",
    )
    require("Upload BBC micro:bit V2 firmware" in build_workflow, "V2 firmware artifact upload is missing")
    require("built/mbcodal-binary.hex" in build_workflow, "The artifact must be the V2 CODAL binary")
    require("microbit-polyphonic-audio" not in dependencies, "Audio shim should compile as root-project files")
    require(
        dependencies["microbit-pxt-flashstorage"].endswith("#v0.1.4"),
        "Flash Storage dependency must remain pinned to v0.1.4",
    )
    require(
        dependencies["power"].endswith("#v0.2.7"),
        "Power dependency must remain pinned to v0.2.7",
    )

    sources = {path: read(path) for path in expected_files}
    require(read("shims.d.ts").strip() == "", "Generated shims.d.ts must remain empty in source control")
    require(read("enums.d.ts").strip() == "", "Generated enums.d.ts must remain empty in source control")
    main_source = sources["main.ts"]

    # Exactly one foreground scheduler owns application updates.
    forever_count = sum(len(re.findall(r"basic\.forever\s*\(", source)) for source in sources.values())
    require(forever_count == 1, f"Expected one OS forever loop, found {forever_count}")
    require(len(re.findall(r"basic\.forever\s*\(", main_source)) == 1, "OS kernel must own the scheduler")

    require("OS_MENU_APP_COUNT = 4" in main_source, "The OS must expose exactly four apps")
    icon_match = re.search(r"const OS_MENU_ICONS:\s*string\[\]\s*=\s*\[(.*?)\]", main_source, re.S)
    require(icon_match is not None, "Application icon table is missing")
    icons = re.findall(r'"([01]+)"', icon_match.group(1))
    require(len(icons) == 4 and all(len(icon) == 20 for icon in icons), "Four menu icons must each use 20 pixels")

    boot_match = re.search(r"const OS_BOOT_FRAMES:\s*string\[\]\s*=\s*\[(.*?)\]", main_source, re.S)
    require(boot_match is not None, "Boot animation frames are missing")
    boot_frames = re.findall(r'"([01]+)"', boot_match.group(1))
    require(len(boot_frames) >= 4 and all(len(frame) == 25 for frame in boot_frames), "Boot frames must be 5x5")
    require("pixel == 12" in main_source, "Boot animation must keep the centre LED blinking")
    require("power.lowPowerRequest(LowPowerMode.Wait)" in main_source, "Low-power wait mode is missing")
    require("power.fullPowerOn(FullPowerSource.A)" in main_source, "Button A is not configured as a wake source")
    require("power.fullPowerOn(FullPowerSource.B)" in main_source, "Button B is not configured as a wake source")

    for filename, functions in APP_FILES.items():
        source = sources[filename]
        require(not re.search(r"basic\.forever\s*\(", source), f"{filename} still owns an application loop")
        for name in functions:
            require(re.search(rf"function\s+{name}\s*\(", source) is not None, f"{filename} is missing {name}")
        require(not re.search(r"input\.onLogo|input\.logoIsPressed", source), f"{filename} unexpectedly uses the touch logo")

    games = sources["microbit-Games.ts"]
    require("let ENTITY_POOL_CAPACITY = 20" in games, "Games entity pool capacity changed unexpectedly")
    require("_gamesExitPending = true" in games, "Games app exit must be deferred until the engine tick completes")
    require("if (_gamesExitPending)" in games, "Games deferred exit is not finalized after engineTick")
    require("let INPUT_CHORD_GRACE_MS = 60" in games, "Games chord grace tuning changed unexpectedly")
    require("let INPUT_CHORD_SUPPRESSION_MS = 60" in games, "Games chord suppression tuning changed unexpectedly")

    clock = sources["microbit-Clock.ts"]
    for api in ("bluetooth.onBluetoothConnected", "bluetooth.onBluetoothDisconnected", "bluetooth.onUartDataReceived"):
        require(api in clock, f"Clock BLE functionality is missing {api}")
    require("flashstorage.put" in clock and "flashstorage.get" in clock, "Clock flash checkpoint functionality is missing")
    require("function clockSystemUpdate" in clock, "Clock background time service is missing")
    require(
        "BLE advertising remains available while awake" in clock,
        "Clock header must describe OS-level BLE advertising accurately",
    )
    readme = read("README.md")
    require(
        "Import URL" in readme and "Import File" in readme and "os/four-app-kernel" in readme,
        "README must explain how to open editable source and compiled HEX in MakeCode",
    )
    require(
        "BLE UART is an OS service" in clock and "enableBluetooth()" in clock[clock.index("function clockSystemInit"):],
        "OS initialization must enable BLE discoverability independently of the Clock UI",
    )
    require(
        "function clockSystemSetAwake(awake: boolean)" in clock,
        "OS BLE advertising must support awake/sleep power-state transitions",
    )
    require(
        "clockSystemSetAwake(false)" in main_source and "clockSystemSetAwake(true)" in main_source,
        "OS sleep and wake transitions must pause and resume BLE advertising",
    )
    require(
        "BLE_ADVERTISING_TIMEOUT_MS" not in clock,
        "BLE advertising must not silently expire while the OS is awake",
    )
    require(
        "function clockAppStop(): void {\n    // BLE belongs to the OS" in clock,
        "Leaving Clock must not disable the OS BLE service",
    )
    require(
        "clockDirty && allowStorageWrites" in clock,
        "Clock background flash checkpoints must be deferrable during Music playback",
    )
    require(
        "clockSystemUpdate(now, allowClockStorageWrites)" in main_source,
        "OS scheduler must defer Clock flash writes while Music is foregrounded",
    )

    sensors = sources["microbit-Sensors.ts"]
    require("microphoneBuffer = [0, 0, 0]" not in sensors, "Sensor page transitions should reuse the microphone buffer")

    music = sources["microbit-Music.ts"]
    require("MUSIC_AUDIO_ACTIVE_VOICES === 1" in music, "Music must remain monophonic")
    require(music.count("microbitPolyAudio.init(MUSIC_AUDIO_VOICE_COUNT)") == 1, "Music native voice should be initialized once")
    require("music.setBuiltInSpeakerEnabled(false)" in music, "Music must turn off the speaker on exit")
    require("if (!musicAppActive) return" in music and "musicUpdateVolumeRamp(now)" in music, "Music must stop its update tick after an exit gesture")
    require(not re.search(r"^\s*musicAppStart\(\);\s*$", music, re.M), "Music standalone startup must be disabled in the OS")

    # Preserve the vendored extension manifest while compiling the shim and
    # native implementation directly as root project files.
    audio_manifest = json.loads(read("extensions/microbit-polyphonic-audio/pxt.json"))
    require("main.ts" in audio_manifest.get("files", []), "Audio extension manifest is missing its TypeScript shim")
    require("polyphonic.cpp" in audio_manifest.get("files", []), "Audio extension manifest is missing its native source")
    require("extensions/microbit-polyphonic-audio/main.ts" in manifest["files"], "Audio shim is absent from root project files")
    require("extensions/microbit-polyphonic-audio/polyphonic.cpp" in manifest["files"], "Audio C++ source is absent from root project files")

    # PXT generates ambient declarations from the C++ namespace. Keep it
    # distinct from the public TypeScript wrapper namespace to avoid TS2384.
    audio_ts = sources["extensions/microbit-polyphonic-audio/main.ts"]
    audio_cpp = sources["extensions/microbit-polyphonic-audio/polyphonic.cpp"]
    require("namespace microbitPolyAudio {" in audio_ts, "Public Music audio API namespace changed")
    require("namespace microbitPolyAudioNative {" in audio_cpp, "Native audio namespace must be private and distinct")
    require("namespace microbitPolyAudio {" not in audio_cpp, "Native and TypeScript audio namespaces must not collide")
    for native_api in ("setToneShape", "init", "playNote", "setVoiceGain", "stopVoice", "stopAll"):
        require(
            f"shim=microbitPolyAudioNative::{native_api}" in audio_ts,
            f"Public audio wrapper {native_api} is not mapped to its native implementation",
        )

    # All root TypeScript files share one PXT scope. Top-level names must be unique.
    declared: dict[str, str] = {}
    for filename, source in sources.items():
        for line_number, line in enumerate(source.splitlines(), 1):
            match = DECLARATION.match(line)
            if not match:
                continue
            name = match.group(1)
            location = f"{filename}:{line_number}"
            require(name not in declared, f"Top-level name collision for {name}: {declared.get(name)} and {location}")
            declared[name] = location

    print("PASS: four-app manifest, one scheduler, 4 app lifecycles, boot/menu geometry,")
    print("      low-power wake sources, Games tuning, Clock BLE/flash, Sensors buffer reuse,")
    print("      Music single-voice lifecycle, extension files and shared-scope symbol uniqueness.")


if __name__ == "__main__":
    main()
