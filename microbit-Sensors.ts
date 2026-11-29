// ============================================================================
// BBC micro:bit V2 — Sensors Explorer V1.6
// Standalone MakeCode JavaScript / TypeScript application
//
// Supported sensors:
//   1. Accelerometer — 5x5 digital level
//   2. Compass       — calibration + North arrow + magnetic visualization
//   3. Temperature   — on-demand Celsius/Fahrenheit reading
//   4. Microphone    — symmetric five-column rising volume meter
//
// Controls:
//   Sensor selector: A = previous, B = next, long A+B = open
//   Sensor pages:    short A+B = return to sensor selector
//   Compass page:    A/B = previous/next compass mode
//   Temperature:     A = Celsius reading, B = Fahrenheit reading
//   Compass mode 1:  long A+B = run built-in compass calibration
//   Compass arrow mode: long A+B = show N/E/S/W without scrolling
//   Compass magnetic visualization: long A+B = continuously scroll live µT
//
// Notes:
// - This is a standalone app; it does not depend on the future OS launcher.
// - The logo touch sensor is intentionally not used.
// - Sensor sampling is performed only on the active sensor page.
// - Text scrolling is non-blocking, so the controls remain responsive.
// - Timers are wrap-safe, and unchanged LED frames are not redrawn.
// - The level bubble and mirrored sound meter use hysteresis/cached rendering.
// - Sensor icons use per-LED brightness for clearer visual hierarchy.
// - Magnetic visualization uses exactly two dots: a fixed centre and a
//   direction dot on an inner or outer ring selected by field magnitude.
// - Compass has three modes: calibration, north arrow, magnetic visualization.
// - Long A+B temporarily changes the active compass visualization to a reading.
// - Unavailable/invalid sensor readings show a small centered X, then return.
// - The built-in calibrateCompass() routine temporarily owns the display/input
//   while its calibration pattern is running. The app resumes after it returns.
// ============================================================================

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
let LOOP_INTERVAL_MS = 20
let BUTTON_CHORD_GRACE_MS = 150
let LONG_AB_MS = 850

let ACCEL_SAMPLE_MS = 100       // 10 Hz
let COMPASS_SAMPLE_MS = 200     // 5 Hz
let MICROPHONE_SAMPLE_MS = 100  // 10 Hz
let TEMPERATURE_SAMPLE_MS = 60  // three on-demand samples

let SCROLL_STEP_MS = 115
let LEVEL_DEADZONE_DEGREES = 5
let LEVEL_EXIT_DEADZONE_DEGREES = 3
let LEVEL_DEGREES_PER_STEP = 15
// The physical micro:bit orientation showed the horizontal/roll axis reversed.
// A negative multiplier makes the bubble move toward the uphill side.
let LEVEL_ROLL_POLARITY = -1
let LEVEL_PITCH_POLARITY = -1

// Full-scale microphone reading lights all 25 LEDs. Lower this value to make
// the meter more sensitive in a quiet room; 255 uses the sensor's full range.
let MICROPHONE_FULL_SCALE = 255

// Magnetic visualization uses the outer ring at or above this magnitude.
// Adjust this single threshold after observing the local baseline on hardware.
let MAGNETIC_OUTER_THRESHOLD_UT = 50
let MAGNETIC_DIRECTION_X: number[] = [1, 1, 0, -1, -1, -1, 0, 1]
let MAGNETIC_DIRECTION_Y: number[] = [0, -1, -1, -1, 0, 1, 1, 1]

// Screen states
let SCREEN_SELECTOR = 0
let SCREEN_ACCELEROMETER = 1
let SCREEN_COMPASS = 2
let SCREEN_TEMPERATURE = 3
let SCREEN_MICROPHONE = 4
let SCREEN_ERROR = 5

// Compass modes (zero-based internally)
// 1. Calibration, 2. North arrow, 3. Magnetic field visualization.
let COMPASS_CALIBRATION = 0
let COMPASS_DIRECTION_ARROW = 1
let COMPASS_FIELD_VISUAL = 2

// Scroll completion actions
let SCROLL_ACTION_NONE = 0
let SCROLL_ACTION_CLEAR_SCREEN = 1

// ---------------------------------------------------------------------------
// Application state
// ---------------------------------------------------------------------------
let currentScreen = SCREEN_SELECTOR
let selectedSensor = 0
let compassMode = COMPASS_CALIBRATION
let sensorsAppActive = false
let sensorsExitHandler: () => void = function () { }
let sensorsExitHandlerRegistered = false

// Compass calibration is deliberately required once per program run before
// heading-based modes are enabled. The micro:bit stores its calibration, but
// MakeCode does not expose a reliable API to ask whether stored calibration is
// valid after a new program has been flashed.
let compassReadyThisRun = false

// Button state machine. It recognizes an A+B chord before dispatching either
// individual button, preventing accidental A/B navigation during a chord.
let pendingButton = 0       // 0 = none, 1 = A, 2 = B
let pendingButtonSince = 0
let chordActive = false
let chordStartedAt = 0
let chordLongActionFired = false
let inputLockedUntilRelease = false

// Non-blocking text scroller
let scrollMessage = ""
let scrollPosition = 0
let scrollLastStep = 0
let scrollActive = false
let scrollCompletionAction = SCROLL_ACTION_NONE

// Accelerometer moving-average buffers
let accelRollBuffer: number[] = [0, 0, 0]
let accelPitchBuffer: number[] = [0, 0, 0]
let accelBufferIndex = 0
let accelBufferCount = 0
let lastAccelSample = 0
let lastRenderedLevelX = -1
let lastRenderedLevelY = -1
let lastLevelXOffset = 0
let lastLevelYOffset = 0

// Compass heading circular moving-average buffers
let headingSinBuffer: number[] = [0, 0, 0]
let headingCosBuffer: number[] = [0, 0, 0]
let headingBufferIndex = 0
let headingBufferCount = 0
let lastCompassSample = 0
let smoothedHeading = 0
let lastCompassArrowDirection = -1
let lastCompassDisplayedCardinal = ""

// Magnetometer moving-average buffers
let magneticXBuffer: number[] = [0, 0, 0]
let magneticYBuffer: number[] = [0, 0, 0]
let magneticZBuffer: number[] = [0, 0, 0]
let magneticBufferIndex = 0
let magneticBufferCount = 0
let averagedMagneticX = 0
let averagedMagneticY = 0
let averagedMagneticZ = 0
let magneticMagnitude = 0
let lastMagneticVisualX = -1
let lastMagneticVisualY = -1
let compassDirectionHoldActive = false
let compassMagneticNumberHoldActive = false

// Temperature on-demand sampling
let temperatureQueuedUnit = "C"
let temperatureSamplingUnit = "C"
let temperatureSampling = false
let temperatureSampleCount = 0
let temperatureSampleSum = 0
let temperatureLastSample = 0
let temperatureQueued = false

// Microphone moving-average buffers and symmetric five-column meter
let microphoneBuffer: number[] = [0, 0, 0]
let microphoneBufferIndex = 0
let microphoneBufferCount = 0
let microphoneMeterLevel = 0
let lastMicrophoneSample = 0
let lastRenderedMicrophoneLevel = -1

// Error screen
let errorStartedAt = 0
let ERROR_DISPLAY_MS = 1000

// ---------------------------------------------------------------------------
// Small utility functions
// ---------------------------------------------------------------------------
function clampNumber(value: number, minimum: number, maximum: number): number {
    if (value < minimum) return minimum
    if (value > maximum) return maximum
    return value
}

function isFiniteReading(value: number): boolean {
    return value == value && value < 100000 && value > -100000
}

function average3(values: number[], count: number): number {
    if (count <= 0) return 0
    let total = 0
    for (let i = 0; i < count; i++) total += values[i]
    return total / count
}

// input.runningTime() is a wrapping millisecond counter. This helper keeps
// button, sampling, scrolling, and error timers correct across its rollover.
function elapsedSince(now: number, then: number): number {
    let elapsed = now - then
    if (elapsed < 0) elapsed += 4294967296
    return elapsed
}

function resetAccelerometerFilter() {
    accelRollBuffer = [0, 0, 0]
    accelPitchBuffer = [0, 0, 0]
    accelBufferIndex = 0
    accelBufferCount = 0
    lastAccelSample = 0
    lastRenderedLevelX = -1
    lastRenderedLevelY = -1
    lastLevelXOffset = 0
    lastLevelYOffset = 0
}

function resetHeadingFilter() {
    headingSinBuffer = [0, 0, 0]
    headingCosBuffer = [0, 0, 0]
    headingBufferIndex = 0
    headingBufferCount = 0
    smoothedHeading = 0
    lastCompassSample = 0
    lastCompassArrowDirection = -1
    lastCompassDisplayedCardinal = ""
}

function resetMagneticFilter() {
    magneticXBuffer = [0, 0, 0]
    magneticYBuffer = [0, 0, 0]
    magneticZBuffer = [0, 0, 0]
    magneticBufferIndex = 0
    magneticBufferCount = 0
    averagedMagneticX = 0
    averagedMagneticY = 0
    averagedMagneticZ = 0
    magneticMagnitude = 0
    lastMagneticVisualX = -1
    lastMagneticVisualY = -1
}

function stopScrolling() {
    scrollActive = false
    scrollMessage = ""
    scrollPosition = 0
    scrollCompletionAction = SCROLL_ACTION_NONE
}

// ---------------------------------------------------------------------------
// 3x5 font for non-blocking LED scrolling
// ---------------------------------------------------------------------------
function glyph3x5(character: string): string {
    switch (character) {
        case "A": return "010101111101101"
        case "B": return "110101110101110"
        case "C": return "011100100100011"
        case "D": return "110101101101110"
        case "E": return "111100110100111"
        case "F": return "111100110100100"
        case "G": return "011100101101011"
        case "H": return "101101111101101"
        case "I": return "111010010010111"
        case "J": return "001001001101010"
        case "K": return "101101110101101"
        case "L": return "100100100100111"
        case "M": return "101111111101101"
        case "N": return "110101101101101"
        case "O": return "010101101101010"
        case "P": return "110101110100100"
        case "Q": return "010101101111011"
        case "R": return "110101110101101"
        case "S": return "011100010001110"
        case "T": return "111010010010010"
        case "U": return "101101101101111"
        case "V": return "101101101101010"
        case "W": return "101101111111101"
        case "X": return "101101010101101"
        case "Y": return "101101010010010"
        case "Z": return "111001010100111"
        case "0": return "111101101101111"
        case "1": return "010110010010111"
        case "2": return "111001111100111"
        case "3": return "111001111001111"
        case "4": return "101101111001001"
        case "5": return "111100111001111"
        case "6": return "111100111101111"
        case "7": return "111001001001001"
        case "8": return "111101111101111"
        case "9": return "111101111001111"
        case "-": return "000000111000000"
        case ".": return "000000000000010"
        case "°": return "010101010000000"
        case " ": return "000000000000000"
        default: return "111001010000010"
    }
}

function drawScrollFrame() {
    basic.clearScreen()
    for (let x = 0; x < 5; x++) {
        let absoluteColumn = scrollPosition + x
        let characterIndex = Math.floor(absoluteColumn / 4)
        let characterColumn = absoluteColumn % 4
        if (characterIndex < scrollMessage.length && characterColumn < 3) {
            let glyph = glyph3x5(scrollMessage.charAt(characterIndex))
            for (let y = 0; y < 5; y++) {
                if (glyph.charAt(y * 3 + characterColumn) == "1") {
                    led.plot(x, y)
                }
            }
        }
    }
}

function startScrolling(message: string, completionAction: number) {
    scrollMessage = "  " + message.toUpperCase() + "  "
    scrollPosition = 0
    scrollLastStep = input.runningTime()
    scrollCompletionAction = completionAction
    scrollActive = true
    drawScrollFrame()
}

function finishScrolling() {
    scrollActive = false
    let action = scrollCompletionAction
    scrollCompletionAction = SCROLL_ACTION_NONE

    if (action == SCROLL_ACTION_CLEAR_SCREEN) {
        basic.clearScreen()
    } else if (currentScreen == SCREEN_COMPASS &&
        compassMode == COMPASS_FIELD_VISUAL && compassMagneticNumberHoldActive) {
        // Keep the long-press numeric mode continuous: immediately begin the
        // next reading using the latest sample instead of leaving a blank gap.
        startScrolling(Math.round(magneticMagnitude) + "uT", SCROLL_ACTION_NONE)
    } else {
        basic.clearScreen()
    }
}

function updateScrolling(now: number) {
    if (!scrollActive) return
    if (elapsedSince(now, scrollLastStep) >= SCROLL_STEP_MS) {
        scrollLastStep = now
        scrollPosition++
        if (scrollPosition > scrollMessage.length * 4 + 4) {
            finishScrolling()
        } else {
            drawScrollFrame()
        }
    }
}

// ---------------------------------------------------------------------------
// Brightness-aware icons
// ---------------------------------------------------------------------------
// Pattern characters control each LED independently:
//   . = off, : = dim accent, + = medium, # = bright, @ = full brightness.
// plotBrightness() is supported by the micro:bit MakeCode LED API. Using a
// few brightness levels adds depth without extra LEDs or animation overhead.
function drawLedPattern(rows: string[]) {
    basic.clearScreen()

    for (let y = 0; y < 5; y++) {
        for (let x = 0; x < 5; x++) {
            let pixel = rows[y].charAt(x)
            if (pixel == ':') {
                led.plotBrightness(x, y, 64)
            } else if (pixel == '+') {
                led.plotBrightness(x, y, 128)
            } else if (pixel == '#') {
                led.plotBrightness(x, y, 192)
            } else if (pixel == '@') {
                led.plotBrightness(x, y, 255)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Sensor and status icons
// ---------------------------------------------------------------------------
function drawAccelerometerIcon() {
    // A spirit-level vial: dim glass, bright end caps, and a glowing bubble.
    drawLedPattern([
        ".....",
        ":###:",
        "#..@#",
        ":###:",
        "....."
    ])
}

function drawCompassIcon() {
    // Four-point compass rose with a high-brightness centre and north tip.
    drawLedPattern([
        "..@..",
        ".+#..",
        "+#@#+",
        "..#..",
        "..+.."
    ])
}

function drawThermometerIcon() {
    // Distinct stem, graduated side highlights, and a bright reservoir.
    drawLedPattern([
        "..@..",
        ".:#:.",
        ".:#:.",
        ".+#+.",
        ".#@#."
    ])
}

function drawMicrophoneIcon() {
    // Rounded capsule, bright pickup centre, stem, and stable base.
    drawLedPattern([
        ".###.",
        "#.@.#",
        ".###.",
        "..#..",
        ".+#+."
    ])
}

function drawCalibrationPromptIcon() {
    // Static calibration target; bright centre with progressively dimmer rings.
    drawLedPattern([
        "..:..",
        ".+#+.",
        ":#@#:",
        ".+#+.",
        "..:.."
    ])
}

function drawCalibrationDoneIcon() {
    // Use MakeCode's native Yes/check icon instead of a hand-built fragile glyph.
    basic.showIcon(IconNames.Yes, 0)
}

function drawErrorX() {
    // Small, centered 3x3 X.
    basic.showLeds(`
        . . . . .
        . # . # .
        . . # . .
        . # . # .
        . . . . .
    `, 0)
}

function renderSensorSelector() {
    if (selectedSensor == 0) {
        drawAccelerometerIcon()
    } else if (selectedSensor == 1) {
        drawCompassIcon()
    } else if (selectedSensor == 2) {
        drawThermometerIcon()
    } else {
        drawMicrophoneIcon()
    }
}

// ---------------------------------------------------------------------------
// Navigation and screen lifecycle
// ---------------------------------------------------------------------------
function returnToSensorSelector() {
    // Stop every page-specific task before making the selector visible.
    stopScrolling()
    currentScreen = SCREEN_SELECTOR

    temperatureSampling = false
    temperatureQueued = false
    temperatureSampleCount = 0
    temperatureSampleSum = 0

    compassDirectionHoldActive = false
    compassMagneticNumberHoldActive = false
    resetAccelerometerFilter()
    resetHeadingFilter()
    resetMagneticFilter()

    microphoneBuffer[0] = 0
    microphoneBuffer[1] = 0
    microphoneBuffer[2] = 0
    microphoneBufferIndex = 0
    microphoneBufferCount = 0
    microphoneMeterLevel = 0
    lastMicrophoneSample = 0
    lastRenderedMicrophoneLevel = -1

    renderSensorSelector()
}

function openSelectedSensor() {
    stopScrolling()

    if (selectedSensor == 0) {
        currentScreen = SCREEN_ACCELEROMETER
        resetAccelerometerFilter()
        basic.clearScreen()
    } else if (selectedSensor == 1) {
        currentScreen = SCREEN_COMPASS
        compassMode = COMPASS_CALIBRATION
        compassDirectionHoldActive = false
        compassMagneticNumberHoldActive = false
        resetHeadingFilter()
        resetMagneticFilter()
        renderCompassMode()
    } else if (selectedSensor == 2) {
        currentScreen = SCREEN_TEMPERATURE
        temperatureSampling = false
        temperatureSampleCount = 0
        temperatureSampleSum = 0
        temperatureQueued = false
        basic.clearScreen()
    } else {
        currentScreen = SCREEN_MICROPHONE
        microphoneBuffer[0] = 0
        microphoneBuffer[1] = 0
        microphoneBuffer[2] = 0
        microphoneBufferIndex = 0
        microphoneBufferCount = 0
        microphoneMeterLevel = 0
        lastMicrophoneSample = 0
        lastRenderedMicrophoneLevel = -1
        basic.clearScreen()
    }
}

function sensorsAppSetExitHandler(handler: () => void) {
    if (typeof handler == "function") {
        sensorsExitHandler = handler
        sensorsExitHandlerRegistered = true
    }
}

function sensorsInvokeExitHandler() {
    if (!sensorsExitHandlerRegistered) return
    const handler: () => void = sensorsExitHandler
    sensorsAppStop()
    handler()
}

function handleShortAB() {
    if (currentScreen != SCREEN_SELECTOR) returnToSensorSelector()
    else sensorsInvokeExitHandler()
}

function handleLongAB() {
    if (currentScreen == SCREEN_SELECTOR) {
        openSelectedSensor()
    } else if (currentScreen == SCREEN_COMPASS && compassMode == COMPASS_CALIBRATION) {
        runCompassCalibration()
    } else if (currentScreen == SCREEN_COMPASS && compassMode == COMPASS_DIRECTION_ARROW) {
        // Temporarily replace the north arrow with the board's cardinal heading.
        compassDirectionHoldActive = true
        stopScrolling()
        resetHeadingFilter()
        basic.clearScreen()
    } else if (currentScreen == SCREEN_COMPASS && compassMode == COMPASS_FIELD_VISUAL) {
        // Temporarily replace the magnetic visualization with its numeric value.
        compassMagneticNumberHoldActive = true
        stopScrolling()
        resetMagneticFilter()
        lastCompassSample = 0
        basic.clearScreen()
    }
    // Long A+B has no action on the accelerometer, temperature, or microphone.
}

function handleLongABReleased() {
    if (currentScreen == SCREEN_COMPASS &&
        (compassDirectionHoldActive || compassMagneticNumberHoldActive)) {
        compassDirectionHoldActive = false
        compassMagneticNumberHoldActive = false
        // Restore the normal visualization when the chord is released.
        renderCompassMode()
    }
}

function handleSingleButton(button: number) {
    if (currentScreen == SCREEN_SELECTOR) {
        if (button == 1) {
            selectedSensor = (selectedSensor + 3) % 4
        } else {
            selectedSensor = (selectedSensor + 1) % 4
        }
        renderSensorSelector()
    } else if (currentScreen == SCREEN_COMPASS) {
        if (button == 1) {
            compassMode = (compassMode + 2) % 3
        } else {
            compassMode = (compassMode + 1) % 3
        }
        renderCompassMode()
    } else if (currentScreen == SCREEN_TEMPERATURE) {
        // A requests Celsius; B requests Fahrenheit. The sensor itself returns
        // Celsius, so Fahrenheit is calculated after the averaged reading.
        temperatureQueuedUnit = button == 1 ? "C" : "F"
        temperatureQueued = true
    }
    // Accelerometer and microphone pages have no A/B single-button action.
}

// ---------------------------------------------------------------------------
// Reliable A/B and A+B gesture recognition
// ---------------------------------------------------------------------------
function updateButtonControls(now: number) {
    let aDown = input.buttonIsPressed(Button.A)
    let bDown = input.buttonIsPressed(Button.B)

    if (inputLockedUntilRelease) {
        if (!aDown && !bDown) {
            inputLockedUntilRelease = false
        }
        return
    }

    if (chordActive) {
        if (aDown && bDown) {
            if (!chordLongActionFired && elapsedSince(now, chordStartedAt) >= LONG_AB_MS) {
                chordLongActionFired = true
                handleLongAB()
            }
        } else {
            if (!chordLongActionFired) {
                handleShortAB()
            } else {
                handleLongABReleased()
            }
            chordActive = false
            pendingButton = 0
            inputLockedUntilRelease = true
        }
        return
    }

    // A pending single button was released before a chord could form.
    if (pendingButton == 1 && !aDown) {
        handleSingleButton(1)
        pendingButton = 0
        inputLockedUntilRelease = true
        return
    }
    if (pendingButton == 2 && !bDown) {
        handleSingleButton(2)
        pendingButton = 0
        inputLockedUntilRelease = true
        return
    }

    // Both buttons detected together, or the second button joined quickly.
    if (aDown && bDown) {
        if (pendingButton == 0 || elapsedSince(now, pendingButtonSince) <= BUTTON_CHORD_GRACE_MS) {
            chordActive = true
            chordStartedAt = now
            chordLongActionFired = false
            pendingButton = 0
        }
        return
    }

    if (aDown) {
        if (pendingButton == 0) {
            pendingButton = 1
            pendingButtonSince = now
        }
        if (pendingButton == 1 && elapsedSince(now, pendingButtonSince) >= BUTTON_CHORD_GRACE_MS) {
            handleSingleButton(1)
            pendingButton = 0
            inputLockedUntilRelease = true
        }
    } else if (bDown) {
        if (pendingButton == 0) {
            pendingButton = 2
            pendingButtonSince = now
        }
        if (pendingButton == 2 && elapsedSince(now, pendingButtonSince) >= BUTTON_CHORD_GRACE_MS) {
            handleSingleButton(2)
            pendingButton = 0
            inputLockedUntilRelease = true
        }
    } else {
        pendingButton = 0
    }
}

// ---------------------------------------------------------------------------
// Accelerometer — digital level
// ---------------------------------------------------------------------------
function levelOffsetForAngle(angle: number, previousOffset: number): number {
    let magnitude = Math.abs(angle)

    // Enter the first off-centre position at 5 degrees, but do not snap back
    // to centre until the angle falls below 3 degrees. This prevents jitter.
    if (previousOffset == 0) {
        if (magnitude <= LEVEL_DEADZONE_DEGREES) return 0
    } else {
        if (magnitude <= LEVEL_EXIT_DEADZONE_DEGREES) return 0
    }

    let offset = Math.round(angle / LEVEL_DEGREES_PER_STEP)
    if (offset == 0) offset = angle > 0 ? 1 : -1
    return clampNumber(offset, -2, 2)
}

function updateAccelerometer(now: number) {
    if (elapsedSince(now, lastAccelSample) < ACCEL_SAMPLE_MS) return
    lastAccelSample = now

    let roll = input.rotation(Rotation.Roll)
    let pitch = input.rotation(Rotation.Pitch)

    if (!isFiniteReading(roll) || !isFiniteReading(pitch) ||
        Math.abs(roll) > 180 || Math.abs(pitch) > 180) {
        raiseSensorFailure()
        return
    }

    accelRollBuffer[accelBufferIndex] = roll
    accelPitchBuffer[accelBufferIndex] = pitch
    accelBufferIndex = (accelBufferIndex + 1) % 3
    if (accelBufferCount < 3) accelBufferCount++

    let averageRoll = average3(accelRollBuffer, accelBufferCount)
    let averagePitch = average3(accelPitchBuffer, accelBufferCount)

    // The polarity values are intentionally kept separate: the two physical
    // axes can have different signs depending on how the board is oriented.
    // The bubble moves toward the high side of the tilted board.
    let bubbleRoll = averageRoll * LEVEL_ROLL_POLARITY
    let bubblePitch = averagePitch * LEVEL_PITCH_POLARITY

    lastLevelXOffset = levelOffsetForAngle(bubbleRoll, lastLevelXOffset)
    lastLevelYOffset = levelOffsetForAngle(bubblePitch, lastLevelYOffset)

    let x = clampNumber(2 + lastLevelXOffset, 0, 4)
    let y = clampNumber(2 + lastLevelYOffset, 0, 4)

    // Avoid rewriting the LED matrix if the bubble has not moved.
    if (x != lastRenderedLevelX || y != lastRenderedLevelY) {
        basic.clearScreen()
        led.plot(x, y)
        lastRenderedLevelX = x
        lastRenderedLevelY = y
    }
}

// ---------------------------------------------------------------------------
// Compass — calibration, North arrow, and magnetic field visualization
// ---------------------------------------------------------------------------
function renderCompassMode() {
    stopScrolling()
    resetHeadingFilter()
    resetMagneticFilter()
    compassDirectionHoldActive = false
    compassMagneticNumberHoldActive = false

    if (compassMode == COMPASS_CALIBRATION) {
        if (compassReadyThisRun) drawCalibrationDoneIcon()
        else drawCalibrationPromptIcon()
    } else if (compassMode == COMPASS_DIRECTION_ARROW) {
        if (!compassReadyThisRun) {
            raiseSensorFailure()
        } else {
            basic.clearScreen()
        }
    } else if (compassMode == COMPASS_FIELD_VISUAL) {
        // Start with the same two-dot visual while the first field sample arrives.
        // Raw magnetic-field measurements do not require heading calibration.
        drawMagneticFieldVector()
    }
}

function runCompassCalibration() {
    stopScrolling()
    drawCalibrationPromptIcon()

    // MakeCode runs its built-in guided LED calibration sequence here.
    input.calibrateCompass()

    let testHeading = input.compassHeading()
    if (!isFiniteReading(testHeading) || testHeading < 0 || testHeading > 359) {
        compassReadyThisRun = false
        raiseSensorFailure()
        return
    }

    compassReadyThisRun = true
    resetHeadingFilter()
    drawCalibrationDoneIcon()
}

function pushCompassHeading(sample: number) {
    let radians = sample * Math.PI / 180
    headingSinBuffer[headingBufferIndex] = Math.sin(radians)
    headingCosBuffer[headingBufferIndex] = Math.cos(radians)
    headingBufferIndex = (headingBufferIndex + 1) % 3
    if (headingBufferCount < 3) headingBufferCount++

    let sinTotal = 0
    let cosTotal = 0
    for (let i = 0; i < headingBufferCount; i++) {
        sinTotal += headingSinBuffer[i]
        cosTotal += headingCosBuffer[i]
    }

    // If samples are almost evenly opposed, the circular mean is undefined.
    // Keep the previous stable heading instead of jumping unpredictably.
    if (Math.abs(sinTotal) + Math.abs(cosTotal) < 0.0001) return

    let averageRadians = Math.atan2(sinTotal, cosTotal)
    smoothedHeading = averageRadians * 180 / Math.PI
    if (smoothedHeading < 0) smoothedHeading += 360
    if (smoothedHeading >= 360) smoothedHeading -= 360
}

function cardinalDirection(heading: number): string {
    let directions: string[] = ["N", "E", "S", "W"]
    let directionIndex = Math.floor((heading + 45) / 90) % 4
    return directions[directionIndex]
}

function northArrowDirectionIndex(heading: number): number {
    // Compass headings increase clockwise. The North arrow therefore rotates
    // counter-clockwise relative to the board as the board turns clockwise.
    return Math.round((360 - heading) / 45) % 8
}

function drawNorthArrow(directionIndex: number) {
    // A clear arrow (↑) with a pointed head and a two-pixel shaft.
    let directionsX: number[] = [0, 1, 1, 1, 0, -1, -1, -1]
    let directionsY: number[] = [-1, -1, 0, 1, 1, 1, 0, -1]
    let dx = directionsX[directionIndex]
    let dy = directionsY[directionIndex]
    let px = -dy
    let py = dx

    let tipX = 2 + 2 * dx
    let tipY = 2 + 2 * dy
    let headBaseX = 2 + dx
    let headBaseY = 2 + dy

    basic.clearScreen()
    led.plot(tipX, tipY)
    led.plot(headBaseX + px, headBaseY + py)
    led.plot(headBaseX - px, headBaseY - py)
    led.plot(headBaseX, headBaseY)
    led.plot(2, 2)
    led.plot(2 - dx, 2 - dy)
}

function drawCenteredCompassLetter(character: string) {
    // Single cardinal letters use the full 5x5 matrix; they never scroll.
    let rows: string[] = []
    if (character == "N") {
        rows = ["#...#", "##..#", "#.#.#", "#..##", "#...#"]
    } else if (character == "E") {
        rows = ["#####", "#....", "####.", "#....", "#####"]
    } else if (character == "S") {
        rows = [".####", "#....", ".###.", "....#", "####."]
    } else if (character == "W") {
        rows = ["#...#", "#...#", "#.#.#", "##.##", "#...#"]
    } else {
        rows = ["#####", "#...#", "..#..", "#...#", "#####"]
    }

    basic.clearScreen()
    for (let y = 0; y < 5; y++) {
        for (let x = 0; x < 5; x++) {
            if (rows[y].charAt(x) == "#") led.plot(x, y)
        }
    }
}

function updateCompassHeadingMode(now: number) {
    if (!compassReadyThisRun) {
        raiseSensorFailure()
        return
    }

    if (elapsedSince(now, lastCompassSample) < COMPASS_SAMPLE_MS) return
    lastCompassSample = now

    let heading = input.compassHeading()
    if (!isFiniteReading(heading) || heading < 0 || heading > 359) {
        compassReadyThisRun = false
        raiseSensorFailure()
        return
    }

    pushCompassHeading(heading)

    if (compassDirectionHoldActive) {
        // Long A+B shows one full-screen N/E/S/W letter, never a scroll.
        let direction = cardinalDirection(smoothedHeading)
        if (direction != lastCompassDisplayedCardinal) {
            drawCenteredCompassLetter(direction)
            lastCompassDisplayedCardinal = direction
        }
    } else {
        let directionIndex = northArrowDirectionIndex(smoothedHeading)
        if (directionIndex != lastCompassArrowDirection) {
            drawNorthArrow(directionIndex)
            lastCompassArrowDirection = directionIndex
        }
    }
}

function updateMagneticFilter() {
    let mx = input.magneticForce(Dimension.X)
    let my = input.magneticForce(Dimension.Y)
    let mz = input.magneticForce(Dimension.Z)

    if (!isFiniteReading(mx) || !isFiniteReading(my) || !isFiniteReading(mz)) {
        compassReadyThisRun = false
        raiseSensorFailure()
        return
    }

    magneticXBuffer[magneticBufferIndex] = mx
    magneticYBuffer[magneticBufferIndex] = my
    magneticZBuffer[magneticBufferIndex] = mz
    magneticBufferIndex = (magneticBufferIndex + 1) % 3
    if (magneticBufferCount < 3) magneticBufferCount++

    averagedMagneticX = average3(magneticXBuffer, magneticBufferCount)
    averagedMagneticY = average3(magneticYBuffer, magneticBufferCount)
    averagedMagneticZ = average3(magneticZBuffer, magneticBufferCount)
    magneticMagnitude = Math.sqrt(
        averagedMagneticX * averagedMagneticX +
        averagedMagneticY * averagedMagneticY +
        averagedMagneticZ * averagedMagneticZ
    )
}

function drawMagneticFieldVector() {
    // The visual deliberately contains exactly TWO pixels:
    //   1) a fixed centre reference dot;
    //   2) a direction dot on either the inner or outer ring.
    // The dot's direction follows the horizontal magnetic-field vector.
    // Its radius represents total measured field strength.
    let horizontalMagnitude = Math.sqrt(
        averagedMagneticX * averagedMagneticX +
        averagedMagneticY * averagedMagneticY
    )

    // Convert the measured X/Y vector into one of eight compass directions.
    // The direction table maps mathematical positive Y to screen-up.
    let directionIndex = 0
    if (horizontalMagnitude > 0.5) {
        let angle = Math.atan2(averagedMagneticY, averagedMagneticX)
        directionIndex = Math.round(angle / (Math.PI / 4))
        directionIndex = (directionIndex + 8) % 8
    }

    let radius = magneticMagnitude >= MAGNETIC_OUTER_THRESHOLD_UT ? 2 : 1
    let x = 2 + MAGNETIC_DIRECTION_X[directionIndex] * radius
    let y = 2 + MAGNETIC_DIRECTION_Y[directionIndex] * radius

    // Only redraw when the moving dot changes position or ring.
    if (x == lastMagneticVisualX && y == lastMagneticVisualY) return

    basic.clearScreen()
    led.plotBrightness(2, 2, 160) // Fixed reference dot.
    led.plotBrightness(x, y, 255) // Moving magnetic-field dot.

    lastMagneticVisualX = x
    lastMagneticVisualY = y
}

function updateCompassMagneticMode(now: number) {
    if (elapsedSince(now, lastCompassSample) < COMPASS_SAMPLE_MS) return
    lastCompassSample = now

    updateMagneticFilter()
    if (currentScreen != SCREEN_COMPASS) return

    if (compassMagneticNumberHoldActive) {
        // Repeatedly scroll the latest magnitude while long A+B remains held.
        // The number is expressed in microteslas (uT).
        if (!scrollActive) {
            startScrolling(Math.round(magneticMagnitude) + "uT", SCROLL_ACTION_NONE)
        }
    } else {
        drawMagneticFieldVector()
    }
}

function updateCompass(now: number) {
    if (currentScreen != SCREEN_COMPASS) return
    if (compassMode == COMPASS_CALIBRATION) return

    if (compassMode == COMPASS_DIRECTION_ARROW) {
        updateCompassHeadingMode(now)
    } else if (compassMode == COMPASS_FIELD_VISUAL) {
        updateCompassMagneticMode(now)
    }
}

// ---------------------------------------------------------------------------
// Temperature — on-demand Celsius/Fahrenheit measurement
// ---------------------------------------------------------------------------
function beginTemperatureSampling(now: number) {
    temperatureSampling = true
    temperatureSamplingUnit = temperatureQueuedUnit
    temperatureSampleCount = 0
    temperatureSampleSum = 0
    temperatureLastSample = now - TEMPERATURE_SAMPLE_MS
    temperatureQueued = false
}

function updateTemperature(now: number) {
    if (currentScreen != SCREEN_TEMPERATURE) return

    if (temperatureQueued && !temperatureSampling && !scrollActive) {
        beginTemperatureSampling(now)
    }

    if (!temperatureSampling) return
    if (elapsedSince(now, temperatureLastSample) < TEMPERATURE_SAMPLE_MS) return
    temperatureLastSample = now

    let reading = input.temperature()
    if (!isFiniteReading(reading) || reading < -40 || reading > 125) {
        temperatureSampling = false
        raiseSensorFailure()
        return
    }

    temperatureSampleSum += reading
    temperatureSampleCount++

    if (temperatureSampleCount >= 3) {
        temperatureSampling = false
        let averageCelsius = temperatureSampleSum / 3
        let displayedTemperature = averageCelsius
        if (temperatureSamplingUnit == "F") {
            displayedTemperature = averageCelsius * 9 / 5 + 32
        }
        let roundedTemperature = Math.round(displayedTemperature)
        startScrolling(roundedTemperature + "°" + temperatureSamplingUnit, SCROLL_ACTION_CLEAR_SCREEN)
    }
}

// ---------------------------------------------------------------------------
// Microphone — mirrored five-column rising volume meter
// ---------------------------------------------------------------------------
function renderMicrophoneMeter() {
    if (microphoneMeterLevel == lastRenderedMicrophoneLevel) return
    basic.clearScreen()

    // A true mirrored five-column meter:
    //   1) the centre column rises first,
    //   2) columns immediately beside it (x=1 and x=3) rise together,
    //   3) the outer columns (x=0 and x=4) rise together.
    // The left/right columns therefore always have exactly equal heights.
    // Level 15 lights all 25 LEDs.
    let centerHeight = clampNumber(microphoneMeterLevel, 0, 5)
    let innerSideHeight = clampNumber(microphoneMeterLevel - 5, 0, 5)
    let outerSideHeight = clampNumber(microphoneMeterLevel - 10, 0, 5)

    for (let row = 0; row < 5; row++) {
        let y = 4 - row
        if (row < centerHeight) led.plot(2, y)
        if (row < innerSideHeight) {
            led.plot(1, y)
            led.plot(3, y)
        }
        if (row < outerSideHeight) {
            led.plot(0, y)
            led.plot(4, y)
        }
    }
    lastRenderedMicrophoneLevel = microphoneMeterLevel
}

function updateMicrophone(now: number) {
    if (currentScreen != SCREEN_MICROPHONE) return
    if (elapsedSince(now, lastMicrophoneSample) < MICROPHONE_SAMPLE_MS) return
    lastMicrophoneSample = now

    let reading = input.soundLevel()
    if (!isFiniteReading(reading) || reading < 0 || reading > 255) {
        raiseSensorFailure()
        return
    }

    microphoneBuffer[microphoneBufferIndex] = reading
    microphoneBufferIndex = (microphoneBufferIndex + 1) % 3
    if (microphoneBufferCount < 3) microphoneBufferCount++

    let averagedLevel = average3(microphoneBuffer, microphoneBufferCount)
    let normalizedLevel = clampNumber(averagedLevel / MICROPHONE_FULL_SCALE, 0, 1)
    microphoneMeterLevel = clampNumber(Math.round(normalizedLevel * 15), 0, 15)
    renderMicrophoneMeter()
}

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------
function raiseSensorFailure() {
    if (currentScreen == SCREEN_ERROR) return
    stopScrolling()
    currentScreen = SCREEN_ERROR

    temperatureSampling = false
    temperatureQueued = false
    compassDirectionHoldActive = false
    compassMagneticNumberHoldActive = false

    errorStartedAt = input.runningTime()
    drawErrorX()
}

function updateErrorScreen(now: number) {
    if (currentScreen != SCREEN_ERROR) return
    // Briefly show only the small centered X, then return to sensor selection.
    if (elapsedSince(now, errorStartedAt) >= ERROR_DISPLAY_MS) {
        returnToSensorSelector()
    }
}

// ---------------------------------------------------------------------------
// Operating-system application lifecycle
// ---------------------------------------------------------------------------
function sensorsAppStart() {
    sensorsAppActive = true
    currentScreen = SCREEN_SELECTOR
    selectedSensor = clampNumber(selectedSensor, 0, 3)
    stopScrolling()
    temperatureSampling = false
    temperatureQueued = false
    compassDirectionHoldActive = false
    compassMagneticNumberHoldActive = false
    inputLockedUntilRelease = true
    pendingButton = 0
    chordActive = false
    chordLongActionFired = false
    basic.clearScreen()
    renderSensorSelector()
}

function sensorsAppUpdate(now: number) {
    if (!sensorsAppActive) return
    updateButtonControls(now)
    if (currentScreen == SCREEN_ACCELEROMETER) updateAccelerometer(now)
    else if (currentScreen == SCREEN_COMPASS) updateCompass(now)
    else if (currentScreen == SCREEN_TEMPERATURE) updateTemperature(now)
    else if (currentScreen == SCREEN_MICROPHONE) updateMicrophone(now)
    else if (currentScreen == SCREEN_ERROR) updateErrorScreen(now)
    updateScrolling(now)
}

function sensorsAppStop() {
    if (!sensorsAppActive) return
    sensorsAppActive = false
    stopScrolling()
    temperatureSampling = false
    temperatureQueued = false
    compassDirectionHoldActive = false
    compassMagneticNumberHoldActive = false
    pendingButton = 0
    chordActive = false
    inputLockedUntilRelease = true
    basic.clearScreen()
}
