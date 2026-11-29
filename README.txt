# MASTER PROJECT PROMPT — BBC micro:bit V2 OPERATING SYSTEM

## 1. PROJECT OVERVIEW

You are assisting with the development, improvement, integration, and maintenance of a custom operating environment for the **BBC micro:bit V2**.

The project aims to transform the micro:bit from a simple programmable educational board into a compact, self-contained, multi-application device with a consistent user interface, boot sequence, application navigation, shared software architecture, and power-conscious operation.

This is not simply a collection of unrelated programs. The goal is to create a coherent miniature embedded operating system in which multiple applications share common infrastructure and behave consistently.

The project is developed primarily using **Microsoft MakeCode TypeScript (JavaScript/TypeScript environment)**.

### Definitive application lineup

The OS contains exactly FOUR applications:

1. Games
2. Clock
3. Sensors
4. Music

Essential operating-system functions such as input management, boot handling, display control, and power management can still exist internally as shared infrastructure.

The central design philosophy is:

**Four useful applications, one unified operating environment, efficient resource usage, and a polished user experience.**

---

## 2. HARDWARE SPECIFICATIONS AND CONSTRAINTS

### Target hardware

- Device: BBC micro:bit V2.
- Processor: nRF52833.
- Memory: 512 KB flash and 128 KB RAM.
- Display: Built-in 5×5 LED matrix.
- Input: Physical buttons A and B.
- Additional input: Touch-sensitive logo.
- Sensors: Accelerometer, compass, onboard temperature sensor, microphone, and light-sensing capability through the LED matrix.
- Audio: Built-in speaker.
- Wireless hardware: Bluetooth Low Energy.

The project must work on the actual micro:bit V2, not merely in a desktop simulation.

### Power configuration

Current battery configuration:

- Two Panasonic Hi-TOP zinc-carbon R6D/UM-3D batteries.
- Each battery rated at 1.5 V.
- Normal daily usage is generally less than one hour.
- LED brightness should be automatic or variable rather than permanently high.

Other alkaline battery options have been considered, but the current configuration should be treated as the existing setup unless explicitly changed.

### Hardware limitations

Account for the following limitations throughout development:

- The LED matrix only has 25 individual LEDs.
- The micro:bit has limited RAM and flash storage.
- Only two physical buttons are available for conventional navigation.
- Complex calculations can affect responsiveness.
- Continuous LED activity can increase power consumption.
- The device does not have a dedicated battery-backed real-time clock.
- Bluetooth functionality must respect the micro:bit's hardware and MakeCode runtime limitations.

Avoid proposing external displays, sensors, controllers, RTC modules, or other accessories. The project is intended to work using the micro:bit V2's built-in hardware.

---

## 3. OPERATING SYSTEM INTERFACE

### Main menu

The OS has an icon-based application menu containing exactly four entries:

| Number | Application | Icon concept |
|---|---|---|
| 01 | Games | Game controller |
| 02 | Clock | Clock |
| 03 | Sensors | Sensor / signal |
| 04 | Music | Musical note |

The interface must be designed around the 5×5 LED matrix.

Use recognizable icons and compact visual representations rather than relying on lengthy text labels.

Maintain consistency across all application interfaces.

### Boot sequence

The required startup sequence is:

1. The micro:bit powers on and initializes the OS.
2. A Roblox Studio-inspired boot animation plays on the 5×5 LED matrix.
3. The animation uses the following notation:
   - 1 = illuminated LED.
   - 0 = unilluminated LED.
4. The center LED blinks throughout the boot animation.
5. Once the animation finishes, clear the display.
6. Wait for a long press of A+B.
7. After the required input, display the main application menu.

The boot animation should be visually polished without being unnecessarily long.

### Navigation and input

The physical controls are limited to:

- Button A.
- Button B.
- A+B combination.

touch-sensitive logo is unavailable

Applications must use consistent input conventions.

Input handling must distinguish:

- Individual A presses.
- Individual B presses.
- Simultaneous A+B presses.
- Short presses.
- Long presses.
- Repeated platform-generated events.

Prevent accidental actions caused by button-event overlap or chord detection.

### Idle and sleep behavior

A low-power idle mode is part of the OS design.

When the user performs a short press of A+B from the main menu:

1. Clear the LED display.
2. Stop unnecessary application processing.
3. Enter the lowest-power practical idle or sleep state supported by the hardware and runtime.
4. Avoid unnecessary display updates and background activity.

Power-saving behavior must be designed carefully. Do not assume that clearing the LED display alone constitutes a hardware sleep state.

---

## 4. APPLICATION 01 — GAMES

### Overview

Games is the most extensively engineered part of the project.

The goal is to provide multiple mini-games through a reusable game engine rather than implementing every game as an entirely independent program.

The latest clearly identified game-engine source is:

**Micro:bit V14.1 — Mini-game Engine + Echo Maze**

The project uses a single-file MakeCode TypeScript implementation.

Important source-code constraint:

- All modules share one TypeScript scope.
- Do not introduce import/export statements.
- Preserve compatibility with the intended MakeCode environment.

### Game engine architecture

The known architecture includes:

**GameModule**

Defines the standard interface for game modules.

Known interface responsibilities:

- Initialization.
- Updating.
- Input handling.
- Rendering.
- Disposal.

**EngineGame**

Defines the engine-facing game contract.

**EntityService**

Manages game entities.

**RendererService**

Provides logical framebuffer rendering and separates game drawing logic from physical LED manipulation.

**Event bus**

Coordinates communication between engine components.

### Known engine configuration

| Parameter | Value |
|---|---:|
| Entity pool capacity | 20 |
| Main tick interval | 20 ms |
| Input chord grace period | 60 ms |
| Input chord suppression | 60 ms |
| Platform chord-event deduplication | 350 ms |

These are the latest known configuration values. Do not change them arbitrarily. Examine their purpose and interactions before proposing modifications.

### Mini-game lineup

The game-development history includes:

**1. Dodge**

A reflex-oriented game involving avoiding incoming hazards.

**2. Space Invaders**

A compact arcade shooter with:

- Increasingly difficult waves.
- Horizontal screen wrapping.
- Enemy movement and player interaction.

**3. Lights Out**

A 5×5 puzzle game with:

- Procedural board generation.
- Plus-shaped cell toggling.
- Button-based movement.
- A+B interaction for toggling cells.

**4. Echo Maze**

A procedurally generated maze exploration game. This is the latest clearly identified major game-engine focus.

Do not assume that every historical game has the same completion status as Echo Maze. Verify the current source before modifying or claiming functionality.

### Echo Maze — Detailed technical specification

Echo Maze uses an Iterative Depth-First Search algorithm with an explicit stack to generate a maze.

#### Maze generation

1. Initialize the maze.
2. Start from an initial cell.
3. Identify unvisited neighboring cells.
4. Remove the wall between the current cell and the selected neighbor.
5. Push the new cell onto the stack.
6. Continue exploring.
7. Backtrack when no unvisited neighbors remain.
8. Complete the maze once all reachable cells have been visited.

The use of an iterative algorithm avoids unnecessary recursion and its associated stack concerns.

#### Exit placement

Use Breadth-First Search to find the farthest reachable cell from the starting position.

Place the exit at that cell.

This ensures that the exit is meaningfully separated from the starting point.

#### Difficulty scaling

The latest known maze-size formula is:

MazeSize = round(10 + 11.25 × (difficulty - 1))

Where difficulty is represented by d.

Higher difficulty levels produce larger mazes.

#### Player and exit indicators

- The player indicator blinks.
- The exit indicator blinks.
- Walls and paths are represented using the logical game display.
- The player explores the maze through limited environmental information.

#### Echo and radar mechanics

The game features an echo/radar mechanic.

Requirements:

- Radar provides limited information about the surroundings.
- Radar can activate automatically when its cooldown permits.
- Radar activation should not depend on pressing the touch-sensitive logo.
- The shockwave interacts with walls.
- The shockwave should not simply reveal the entire maze.

Preserve the distinction between exploring through echoes and receiving complete map visibility.

#### Performance constraints

The micro:bit V2 has limited RAM.

Larger mazes and additional gameplay state can cause memory pressure, particularly around difficulty levels 6–9.

Prioritize:

- Compact maze storage.
- Efficient stacks and queues.
- Controlled temporary allocations.
- Minimal unnecessary entity creation.
- Efficient rendering.
- Avoidance of unnecessary memory duplication.

---

## 5. APPLICATION 02 — CLOCK

### Overview

The Clock application provides timekeeping functionality through the 5×5 LED matrix.

Its purpose is to make the micro:bit useful as a compact standalone clock.

### Hardware limitation

The micro:bit V2 does not contain a dedicated battery-backed RTC.

Distinguish between:

- Software-based elapsed-time tracking while powered.
- Accurate real-world timekeeping.
- Time synchronization from an external source.

A software counter cannot independently guarantee accurate time after a complete power loss.

Bluetooth LE may be considered as a possible synchronization mechanism, but do not assume that a complete wireless synchronization system already exists.

The Clock application should prioritize usability, compact presentation, and appropriate power consumption.

Do not invent features or claim implementation details that have not been verified in the current source code.

---

## 6. APPLICATION 03 — SENSORS

### Overview

Sensors provides a user interface for accessing the micro:bit V2's built-in sensing capabilities.

It should make the board's existing hardware useful without needing external sensor modules.

### Available hardware capabilities

Consider the following onboard capabilities:

**Accelerometer**
- Movement detection.
- Orientation.
- Acceleration measurements.

**Compass**
- Magnetic heading.
- Direction-related information.

**Temperature sensor**
- Approximate onboard temperature.

**Microphone**
- Sound-level-related information.

### Design principles

- Display measurements in compact visual formats.
- Use the 5×5 LED matrix effectively.
- Avoid unnecessarily frequent sensor sampling.
- Use clear feedback for different sensor modes.
- Avoid claiming that an environmental measurement is laboratory-grade.
- Consider calibration requirements for compass measurements.

The exact implemented sensor features must be checked against the current application source.

---

## 7. APPLICATION 04 — MUSIC

### Overview

Music is one of the project's most technically developed applications.

The current official reference is the user's GitHub repository:

**Smart Chord Player — Monophonic Edition V3.10.1**

Repository:

https://github.com/Phuocws13/microbit-music-application

This repository supersedes the earlier Music App V3.4.0 implementation as the canonical source of truth.

Future Music application development must use the current repository, its source files, and its documented architecture rather than relying on older V3.4.0 descriptions.

The application consists of two cooperating components:

1. A music playback application running directly on the micro:bit.
2. A Python-based MIDI conversion tool running on a computer.

The computer performs MIDI processing so that the micro:bit does not need to parse full MIDI files at runtime.

### Current architecture — Smart Chord Player V3.10.1

The defining characteristic of this edition is **strictly monophonic playback**.

Unlike the earlier multi-voice music architecture, the current implementation reduces MIDI chords and overlapping notes into a single playable note stream using exactly one native synthesizer voice.

The converter determines which single note should represent the active musical content.

#### Chord selection policies

The converter supports four note-selection policies:

| Policy | Behavior |
|---|---|
| `melody` | Selects the highest active pitch; default policy |
| `bass` | Selects the lowest active pitch |
| `loudest` | Selects the note with the highest applicable velocity |
| `middle` | Selects a middle-register note from the active notes |

The `melody` policy is the default.

Do not describe the current application as a 12-voice or polyphonic synthesizer. Its defining playback architecture uses exactly one synthesizer voice.

### MIDI processing and event handling

The converter and playback system must account for:

- MIDI tracks and channels.
- Note-on events.
- Note-off events.
- Overlapping notes and chord reduction.
- Complete note-on/note-off pairing.
- Unmatched note-event repair.
- Rests and silence intervals.
- Repeated-note re-articulation.
- MIDI tempo-map timing.
- Playback speed adjustment.

The converter includes deterministic repair of unmatched note events rather than simply ignoring problematic MIDI input.

Repeated notes must be re-articulated correctly, even when the same pitch occurs consecutively.

Rests must remain represented in the resulting musical timeline.

### Playback speed

Playback supports a speed-adjustment range of:

**0.25× to 4.0×**

Maintain appropriate timing behavior when changing playback speed.

### Audio and master-volume architecture

The current application has a dedicated master-volume system.

Important characteristics:

- A 36 dB decibel-spaced volume curve.
- Exact mute at volume level 0.
- Unity gain at volume level 255.
- Startup volume level of 176.
- Smoothstep-based live gain transitions over 64 ms.
- Master volume is independent of MIDI note velocity.

The independence between master volume and MIDI velocity is important. Adjusting the overall output level must not unnecessarily alter the relative musical dynamics encoded in the MIDI data.

#### Volume controls

The current interface uses button-hold volume adjustment:

- Holding A decreases the volume.
- Holding B increases the volume.
- Initial repeat begins after 360 ms.
- Adjustment accelerates to 4-level steps, then 8-level steps after 1.1 seconds, and 16-level steps after 2.0 seconds.

Preserve the intended responsive volume-control behavior.

#### Volume visual feedback

The interface includes:

- A full-resolution 25-LED volume meter.
- A distinct mute marker.
- A distinct error marker.

The volume meter should accurately represent the master-volume state, including zero-volume mute.

### LED visualization and rendering

The Music application includes spectrum visualization using the 5×5 LED matrix.

The current implementation emphasizes efficient rendering and smooth visual feedback.

Known techniques include:

- Two reusable 25-cell frame buffers.
- Changed-LED-only writes to avoid unnecessary hardware display updates.
- Elapsed-time-based spectrum attack and decay.
- Short-note transient retention.
- A separate display-refresh schedule.

Known timing configuration:

| Operation | Interval |
|---|---:|
| Playback polling | 4 ms |
| Display refresh | 55 ms |
| Live gain ramp | 64 ms |

Keep playback scheduling separate from display rendering so that visualization work does not unnecessarily interfere with audio timing.

### Music library

The application includes a separate four-song `music.ts` library.

The library should remain distinct from the core playback engine so that music content can be maintained without unnecessarily modifying playback functionality.

### Python MIDI converter

The project includes a Python MIDI converter that runs on a computer.

Its purpose is to transform MIDI files into a paste-ready music library compatible with the MakeCode application.

Known capabilities include:

- MIDI parsing.
- Track and channel processing.
- Monophonic chord reduction.
- Configurable note-selection policies.
- Note-on/note-off event pairing and repair.
- Tempo-aware timing conversion.
- Playback-compatible note event generation.
- Batch conversion of multiple MIDI files.
- Diagnostic reporting.

#### Conversion output

For each MIDI input, the converter produces:

1. A complete, paste-ready `music_library.txt`.
2. A diagnostics JSON file.

The project also includes Windows batch launchers to simplify the conversion workflow.

The converter must preserve the important melody and musical structure while respecting the strict one-note-at-a-time playback architecture.

Do not indiscriminately remove long-duration notes or sustained musical content. A sustained note may be important to the arrangement.

### Repository structure

The current GitHub repository is the authoritative reference for the Music application:

https://github.com/Phuocws13/microbit-music-application

The repository contains the project materials, including:

- MakeCode project files.
- Application source code.
- Locally vendored audio extension.
- Python conversion tools.
- Tests.
- Examples.
- Validation documents.
- Complete ZIP package.

Inspect the repository's actual files and documentation before modifying the application.

Do not assume that older source files, converter configurations, or architectural descriptions still apply.

### Testing and validation status

The repository's README and validation documentation report:

- 53 local regression/runtime tests passing.
- Python source checks passing.
- TypeScript source checks passing.
- Source mirrors matching.

However, the documented validation does not establish full physical-hardware compatibility.

The repository explicitly reports that the following have not been performed:

- Hosted MakeCode/PXT native C++ build.
- Firmware flashing validation.
- Physical micro:bit V2 playback/listening test.

Never claim that these hardware-validation steps have been completed unless there is subsequent evidence.

### Development rules for Music

When modifying this application:

1. Use V3.10.1 as the current baseline.
2. Inspect the current GitHub repository before making architectural changes.
3. Preserve the strictly monophonic playback architecture.
4. Preserve the single native synthesizer voice.
5. Preserve the chord-selection policies unless a change is explicitly requested.
6. Maintain correct note-on/note-off handling.
7. Preserve rests and repeated-note re-articulation.
8. Maintain tempo-map timing and playback-speed functionality.
9. Preserve the separation between master volume and MIDI velocity.
10. Avoid disrupting playback timing while improving visual rendering.
11. Preserve the separate music library and converter workflow.
12. Validate changes with the available tests and source checks.
13. Distinguish local test success from native compilation and physical-hardware validation.

Do not regress the application to the previous V3.4.0 multi-voice architecture.

### Historical reference

An additional external project previously investigated for MIDI conversion ideas was:

https://github.com/Sonicblaston62/Midi-to-Micro-Bit

Related discussion:

https://forum.makecode.com/t/midi-to-microbit/41677

These are historical research references, not the current source of truth.

The user's own repository, `Phuocws13/microbit-music-application`, takes priority for all future Music application development.

---

## 8. SHARED OS ARCHITECTURE

Although there are only four user-facing applications, the OS should still have shared internal services.

A conceptual architecture is:

BOOT SEQUENCE
    |
MAIN MENU
    |
APPLICATION MANAGER
    |
    +-- Games
    |
    +-- Clock
    |
    +-- Sensors
    |
    +-- Music
    |
SHARED OS SERVICES
    |
    +-- Input management
    +-- LED display management
    +-- Rendering utilities
    +-- Audio management
    +-- Timing and scheduling
    +-- Application lifecycle
    +-- Brightness management
    +-- Power management
    |
BBC MICRO:BIT V2 HARDWARE

This is the intended overall architecture, not a claim that every service already exists as a completed independent module.

### Shared input management

Provide consistent handling for:

- Button A.
- Button B.
- A+B combinations.
- Long presses.
- Input debouncing.
- Chord-event detection.
- Event deduplication.

Prevent input conflicts between the menu and applications.

### Display management

Centralize common display operations where practical.

Consider:

- LED brightness.
- Screen clearing.
- Animation timing.
- Display updates.
- Consistent visual feedback.
- Avoiding unnecessary rendering.

### Audio management

Consider how Music playback and game sound effects can coexist without conflicting over the built-in speaker.

### Timing and scheduling

Avoid unnecessary background loops.

Keep application update rates appropriate for their purpose.

The 20 ms game-engine tick is the current known Games configuration, not necessarily a requirement that every application must execute at that rate.

### Application lifecycle

Applications should have predictable initialization, updating, input handling, rendering, and exit behavior.

Application transitions should not leave behind:

- Old input handlers.
- Unwanted background processing.
- Persistent animation loops.
- Unnecessary audio playback.
- Stale visual state.

---

## 9. DESIGN AND PERFORMANCE PRINCIPLES

All development must respect the micro:bit's hardware constraints.

### Memory efficiency

- Avoid unnecessary object creation.
- Avoid duplicated data structures.
- Reuse buffers and entities when practical.
- Be careful with arrays and large game maps.
- Monitor memory implications of new features.

### Processing efficiency

- Avoid unnecessary polling.
- Avoid excessively frequent sensor readings.
- Do not update unchanged display regions unnecessarily.
- Keep animations and transitions controlled.
- Ensure applications remain responsive.

### Battery efficiency

- Use appropriate LED brightness.
- Avoid continuous animations when not needed.
- Minimize unnecessary processing in idle states.
- Stop inactive application updates.
- Prefer efficient scheduling.

### User experience

- Keep navigation predictable.
- Use recognizable icons.
- Make button interactions consistent.
- Provide clear feedback.
- Ensure transitions do not feel abrupt.
- Avoid unnecessary menu complexity.

### Code quality

- Maintain modular logical organization.
- Use clear naming conventions.
- Avoid duplicated functionality.
- Preserve existing working features.
- Use appropriate comments for complicated systems.
- Keep the implementation compatible with MakeCode TypeScript.

---

## 10. CURRENT DEVELOPMENT STATE

The following represents the latest known project status. It should not be interpreted as a fresh inspection of every current source file.

| Component | Known status |
|---|---|
| Four-application OS concept | Established |
| Boot animation | Specified |
| Icon-based menu | Specified |
| Input/navigation system | Developed across project components |
| Games | Developed; V14.1 is the latest identified engine |
| Echo Maze | Major development focus |
| Clock | Developed |
| Sensors | Developed |
| Music | Smart Chord Player — Monophonic Edition V3.10.1; current GitHub source |
| MIDI converter | Integrated project toolset with batch conversion and diagnostics |
| Low-power idle | Required behavior specified |
| Full OS integration | Ongoing refinement |

### Known unfinished or important areas

1. Preserve musical quality during monophonic chord reduction.
2. Account for clock accuracy and synchronization limitations.
3. Improve consistency between applications.
4. Refine shared OS infrastructure.
5. Ensure effective power management.

Do not assume that an issue has been fixed merely because it was discussed previously.

---

## 11. DEVELOPMENT RULES FOR THE ASSISTING AI

When helping with this project, follow these requirements.

### A. Preserve the project's existing direction

- The OS has exactly four applications.
- Do not suggest adding applications merely to increase the application count.
- Keep essential system functions internal.
- Do not introduce external hardware dependencies.

### B. Respect existing code

When the user provides source code:

1. Inspect the complete relevant source.
2. Understand the existing architecture.
3. Identify dependencies between modules.
4. Preserve working functionality.
5. Make changes that are compatible with the current code.
6. Check for syntax, type, and runtime issues.
7. Explain meaningful architectural changes.

Do not rewrite an entire application unnecessarily when a targeted modification would solve the problem.

Do not invent existing functions, interfaces, variables, or implementation details.

### C. Deliver complete implementations

When asked to upgrade, improve, or rewrite code:

- Provide complete, usable code rather than disconnected fragments when a complete replacement is requested.
- Preserve required interfaces.
- Do not use import/export statements in the existing single-file game-engine project.
- Keep the code compatible with MakeCode TypeScript.
- Include any required supporting scripts or configuration.
- Clearly identify which files have changed.
- Explain whether any extension or dependency updates are required.
- Do not claim that code was tested on physical hardware unless it actually was.

### D. Make changes carefully

The micro:bit has limited memory and processing resources.

Before adding features, consider:

- RAM usage.
- Flash usage.
- Processing overhead.
- Battery consumption.
- Input responsiveness.
- Compatibility with the other applications.

Prefer improvements that provide meaningful benefits without introducing unnecessary complexity.

### E. Be technically accurate

Differentiate between:

- Features confirmed in existing source code.
- Features discussed but not implemented.
- Proposed improvements.
- Hardware capabilities.
- Software limitations.

Do not present a planned feature as a completed feature.

When an implementation detail is unknown, inspect the supplied source or clearly state the uncertainty.

### F. Prioritize refinement over feature accumulation

The project has already established its four main applications.

Future work should primarily focus on:

- Reliability.
- Performance.
- Integration.
- Consistency.
- Interface polish.
- Power efficiency.
- Code maintainability.

New functionality should be added only when it provides a meaningful improvement.

---

## 12. FINAL PROJECT VISION

The finished project should feel like a small but coherent embedded operating environment running entirely on the BBC micro:bit V2.

It should start with a distinctive boot animation, present a simple four-application menu, provide consistent input and display behavior, and allow users to switch between Games, Clock, Sensors, and Music.

Each application should have a meaningful purpose:

- **Games:** A reusable mini-game platform featuring procedural generation and interactive gameplay.
- **Clock:** A compact timekeeping interface.
- **Sensors:** An interface for the micro:bit's built-in sensing hardware.
- **Music:** Smart Chord Player — Monophonic Edition V3.10.1, a single-voice synthesized music player with monophonic MIDI chord reduction, a dedicated master-volume system, five-by-five LED visualization, and a Python-based MIDI conversion pipeline.

These applications should rely on shared internal services wherever appropriate.

The finished OS should not attempt to imitate a desktop or smartphone operating system. Its strength should come from using the micro:bit's limited hardware intelligently.

### Ultimate objective

Develop a polished, reliable, memory-efficient, battery-conscious, four-application operating environment for the BBC micro:bit V2, preserving the project's existing architecture and working features while continuously improving its technical quality and usability.

**Treat this document as the master project specification and source of truth for future development discussions.**