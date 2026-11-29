
// ============================================================================
// BBC micro:bit V2 — STANDALONE ICT CLOCK
// ============================================================================
//
// FEATURES
// - 24-hour clock: HH:MM
// - Date: DD/MM/YYYY
// - Indochina Time (UTC+07:00), supplied by the Windows host
// - BLE UART time synchronization
// - Automatic synchronization retries after connection
// - Accepts periodic time corrections while connected
// - TIME_OK acknowledgement after applying a valid timestamp
// - SYNC: FAILED indication after an unsuccessful synchronization
// - Persistent flash checkpoint every five minutes
// - Immediate flash save after successful synchronization
// - Read-back verification and delayed storage retries
// - Restores the last saved time after restart
// - BLE advertising automatically stops after five minutes
// - Long A+B press toggles BLE mode
// - Radar animation while BLE mode is enabled
// - A: Display time
// - B: Display date
// - Short A+B: Reserved
//
// REQUIRED EXTENSIONS
// - Bluetooth
// - https://github.com/bsiever/microbit-pxt-flashstorage
//
// FLASH STORAGE
// This project uses the verified extension API:
// flashstorage.put(key, value)
// flashstorage.get(key)
//
// BLE UART PROTOCOL
// micro:bit -> Windows: GET_TIME\n
// Windows -> micro:bit: TIME:YYYY-MM-DDTHH:MM:SS\n
// micro:bit -> Windows: TIME_OK:YYYY-MM-DDTHH:MM:SS\n
// micro:bit -> Windows: TIME_ERROR:INVALID_TIMESTAMP\n
// micro:bit -> Windows: STORAGE_ERROR:WRITE_VERIFY_FAILED\n
//
// The timestamp represents ICT (UTC+07:00).
// No timezone suffix is included in the protocol.
//
// ============================================================================


// ============================================================================
// 1. CONFIGURATION
// ============================================================================

const BLE_ADVERTISING_TIMEOUT_MS = 5 * 60 * 1000

const SYNC_TIMEOUT_MS = 15 * 1000
const SYNC_REQUEST_INTERVAL_MS = 2 * 1000

const LONG_PRESS_MS = 1000

const RADAR_INTERVAL_MS = 250

const FLASH_SAVE_INTERVAL_MS = 5 * 60 * 1000
const FLASH_RETRY_INTERVAL_MS = 30 * 1000

const MAIN_LOOP_INTERVAL_MS = 20

const DISPLAY_SCROLL_INTERVAL_MS = 100
const LED_BRIGHTNESS = 18

// Keep the storage key short and stable.
const CLOCK_STORAGE_KEY = "clock_ict"


// ============================================================================
// 2. CLOCK STATE
// ============================================================================

let clockValid = false
let clockDirty = false

let clockYear = 2026
let clockMonth = 1
let clockDay = 1

let clockHour = 0
let clockMinute = 0
let clockSecond = 0

let subSecondMs = 0
let millisecondsSinceCheckpoint = 0


// ============================================================================
// 3. STORAGE STATE
// ============================================================================

let storageWriteFailed = false
let lastStorageAttemptAt = 0


// ============================================================================
// 4. BLUETOOTH STATE
// ============================================================================

let bleEnabled = false
let bleAdvertisingStopped = false
let bleActivatedAt = 0

let bluetoothConnected = false

let syncPending = false
let syncStartedAt = 0
let lastSyncRequestAt = 0


// ============================================================================
// 5. DISPLAY STATE
// ============================================================================

let displayBusy = false
let syncFailureQueued = false

let radarPhase = 0
let lastRadarDrawAt = 0


// ============================================================================
// 6. BUTTON STATE
// ============================================================================

// 0 = idle
// 1 = A held
// 2 = B held
// 3 = A+B chord
// 4 = wait for all buttons to be released

const BUTTON_IDLE = 0
const BUTTON_A_HELD = 1
const BUTTON_B_HELD = 2
const BUTTON_CHORD = 3
const BUTTON_WAIT_RELEASE = 4

let buttonMode = BUTTON_IDLE
let buttonHoldStartedAt = 0
let chordHandled = false


// ============================================================================
// 7. TIME UTILITIES
// ============================================================================

function elapsedMilliseconds(start: number, now: number): number {
    let difference = now - start

    // Handle the wrapping 32-bit running-time counter.
    if (difference < 0) {
        difference += 4294967296
    }

    return difference
}


function isLeapYear(year: number): boolean {
    return year % 4 == 0 &&
        (year % 100 != 0 || year % 400 == 0)
}


function daysInMonth(month: number, year: number): number {
    if (month == 2) {
        return isLeapYear(year) ? 29 : 28
    }

    if (month == 4 || month == 6 ||
        month == 9 || month == 11) {
        return 30
    }

    return 31
}


function twoDigits(value: number): string {
    if (value < 10) {
        return "0" + value
    }

    return "" + value
}


function readDigits(
    value: string,
    position: number,
    count: number
): number {

    let result = 0

    for (let i = 0; i < count; i++) {
        let character = value.charCodeAt(position + i)

        if (character < 48 || character > 57) {
            return -1
        }

        result = result * 10 + character - 48
    }

    return result
}


// ============================================================================
// 8. TIMESTAMP VALIDATION AND PARSING
// ============================================================================
//
// Accepted formats:
//
// Stored: YYYY-MM-DDTHH:MM:SS
// UART:   TIME:YYYY-MM-DDTHH:MM:SS
//
// offset = 0 for stored timestamps.
// offset = 5 for UART timestamps.
//
// No clock field is modified until every field passes validation.
//

function setClockFromText(
    value: string,
    offset: number
): boolean {

    if (offset != 0 && offset != 5) {
        return false
    }

    if (value.length != offset + 19) {
        return false
    }

    if (offset == 5 && value.substr(0, 5) != "TIME:") {
        return false
    }

    if (value.charAt(offset + 4) != "-" ||
        value.charAt(offset + 7) != "-" ||
        value.charAt(offset + 10) != "T" ||
        value.charAt(offset + 13) != ":" ||
        value.charAt(offset + 16) != ":") {
        return false
    }

    let year = readDigits(value, offset, 4)
    let month = readDigits(value, offset + 5, 2)
    let day = readDigits(value, offset + 8, 2)

    let hour = readDigits(value, offset + 11, 2)
    let minute = readDigits(value, offset + 14, 2)
    let second = readDigits(value, offset + 17, 2)

    // Supported calendar range.
    if (year < 2000 || year > 9999) {
        return false
    }

    if (month < 1 || month > 12) {
        return false
    }

    if (day < 1 || day > daysInMonth(month, year)) {
        return false
    }

    if (hour < 0 || hour > 23) {
        return false
    }

    if (minute < 0 || minute > 59) {
        return false
    }

    if (second < 0 || second > 59) {
        return false
    }

    // Commit the validated timestamp atomically.
    clockYear = year
    clockMonth = month
    clockDay = day

    clockHour = hour
    clockMinute = minute
    clockSecond = second

    subSecondMs = 0
    millisecondsSinceCheckpoint = 0

    clockValid = true
    clockDirty = true

    return true
}


// ============================================================================
// 9. CLOCK FORMATTING
// ============================================================================

function formatTime(): string {
    if (!clockValid) {
        return "--:--"
    }

    return twoDigits(clockHour) + ":" +
        twoDigits(clockMinute)
}


function formatDate(): string {
    if (!clockValid) {
        return "--/--/----"
    }

    return twoDigits(clockDay) + "/" +
        twoDigits(clockMonth) + "/" +
        clockYear
}


function formatStoredTime(): string {
    return clockYear + "-" +
        twoDigits(clockMonth) + "-" +
        twoDigits(clockDay) + "T" +
        twoDigits(clockHour) + ":" +
        twoDigits(clockMinute) + ":" +
        twoDigits(clockSecond)
}


// ============================================================================
// 10. FLASH STORAGE
// ============================================================================

function saveClock(force: boolean = false): boolean {

    if (!clockValid) {
        return false
    }

    if (!force && !clockDirty) {
        return true
    }

    let now = input.runningTime()

    // Avoid repeatedly attempting a failed write.
    // A forced save, such as a new synchronization, bypasses this delay.
    if (!force && storageWriteFailed &&
        elapsedMilliseconds(lastStorageAttemptAt, now) <
        FLASH_RETRY_INTERVAL_MS) {

        return false
    }

    let snapshot = formatStoredTime()

    lastStorageAttemptAt = now

    // Write the checkpoint.
    flashstorage.put(CLOCK_STORAGE_KEY, snapshot)

    // Verify the actual stored value.
    let verification = flashstorage.get(CLOCK_STORAGE_KEY)

    if (verification == snapshot) {
        clockDirty = false
        storageWriteFailed = false
        millisecondsSinceCheckpoint = 0

        return true
    }

    // Keep the clock marked dirty so a later retry can recover.
    storageWriteFailed = true

    return false
}


function loadClock(): void {

    let savedTime = flashstorage.get(CLOCK_STORAGE_KEY)

    if (savedTime.length == 0) {
        return
    }

    if (setClockFromText(savedTime, 0)) {

        // The restored value is a holdover checkpoint.
        // It is not guaranteed to be the current real-world time.
        clockDirty = false

        storageWriteFailed = false
        millisecondsSinceCheckpoint = 0

    } else {

        // Discard a corrupted or outdated stored timestamp.
        flashstorage.remove(CLOCK_STORAGE_KEY)
    }
}


// ============================================================================
// 11. CLOCK TICKING
// ============================================================================

function advanceOneSecond(): void {

    // Never let the supported year range overflow.
    if (clockYear == 9999 &&
        clockMonth == 12 &&
        clockDay == 31 &&
        clockHour == 23 &&
        clockMinute == 59 &&
        clockSecond == 59) {

        return
    }

    clockSecond++

    if (clockSecond >= 60) {
        clockSecond = 0
        clockMinute++
    }

    if (clockMinute >= 60) {
        clockMinute = 0
        clockHour++
    }

    if (clockHour >= 24) {
        clockHour = 0
        clockDay++
    }

    if (clockDay > daysInMonth(clockMonth, clockYear)) {
        clockDay = 1
        clockMonth++
    }

    if (clockMonth > 12) {
        clockMonth = 1
        clockYear++
    }

    clockDirty = true
}


// ============================================================================
// 12. DISPLAY FUNCTIONS
// ============================================================================

function displayTemporaryText(value: string): void {

    if (displayBusy) {
        return
    }

    displayBusy = true

    basic.showString(value, DISPLAY_SCROLL_INTERVAL_MS)
    basic.clearScreen()

    displayBusy = false

    // Give the radar animation a fresh interval after scrolling.
    lastRadarDrawAt = input.runningTime()
}


function displayTime(): void {
    displayTemporaryText(formatTime())
}


function displayDate(): void {
    displayTemporaryText(formatDate())
}


function displaySyncFailure(): void {

    if (displayBusy) {
        syncFailureQueued = true
        return
    }

    displayBusy = true
    syncFailureQueued = false

    basic.clearScreen()

    // Draw an X as an immediate failure indicator.
    for (let i = 0; i < 5; i++) {
        led.plot(i, i)
        led.plot(4 - i, i)
    }

    basic.pause(300)

    basic.clearScreen()
    basic.showString("SYNC: FAILED", 90)
    basic.clearScreen()

    displayBusy = false
    lastRadarDrawAt = input.runningTime()
}


// ============================================================================
// 13. RADAR ANIMATION
// ============================================================================

function drawRadarFrame(): void {

    if (!bleEnabled || displayBusy) {
        return
    }

    let targetDistance = 0

    if (radarPhase == 0) {
        targetDistance = 0
    } else if (radarPhase == 1) {
        targetDistance = 1
    } else if (radarPhase == 2) {
        targetDistance = 2
    } else if (radarPhase == 3) {
        targetDistance = 4
    } else if (radarPhase == 4) {
        targetDistance = 5
    } else {
        targetDistance = 8
    }

    basic.clearScreen()

    for (let x = 0; x < 5; x++) {
        for (let y = 0; y < 5; y++) {

            let dx = x - 2
            let dy = y - 2

            let distance = dx * dx + dy * dy

            if (distance == targetDistance) {
                led.plot(x, y)
            }
        }
    }

    radarPhase++

    if (radarPhase > 5) {
        radarPhase = 0
    }

    lastRadarDrawAt = input.runningTime()
}


// ============================================================================
// 14. SYNCHRONIZATION
// ============================================================================

function sendSyncRequest(): void {

    if (!bleEnabled ||
        !bluetoothConnected ||
        !syncPending) {

        return
    }

    bluetooth.uartWriteLine("GET_TIME")

    lastSyncRequestAt = input.runningTime()
}


function beginTimeSynchronization(): void {

    if (!bleEnabled || !bluetoothConnected) {
        return
    }

    syncPending = true

    syncStartedAt = input.runningTime()
    lastSyncRequestAt = syncStartedAt

    // First request is immediate.
    // Additional requests are sent by the main loop.
    sendSyncRequest()
}


function handleTimeMessage(message: string): void {

    if (!bleEnabled || !bluetoothConnected) {
        return
    }

    // Ignore unrelated UART messages.
    if (message.length < 5 ||
        message.substr(0, 5) != "TIME:") {

        return
    }

    if (setClockFromText(message, 5)) {

        syncPending = false

        // A successful update supersedes any queued failure indication.
        syncFailureQueued = false

        // Persist the new time immediately and verify the stored value.
        let storageVerified = saveClock(true)

        // TIME_OK confirms that the timestamp was validated and applied.
        bluetooth.uartWriteLine(
            "TIME_OK:" + formatStoredTime()
        )

        // Report storage trouble separately from clock synchronization.
        if (!storageVerified) {
            bluetooth.uartWriteLine(
                "STORAGE_ERROR:WRITE_VERIFY_FAILED"
            )
        }

        lastRadarDrawAt = input.runningTime()

    } else {

        syncPending = false

        bluetooth.uartWriteLine(
            "TIME_ERROR:INVALID_TIMESTAMP"
        )

        syncFailureQueued = true
    }
}


// ============================================================================
// 15. BLUETOOTH CONTROL
// ============================================================================

function enableBluetooth(): void {

    if (bleEnabled) {
        return
    }

    bleEnabled = true
    bleAdvertisingStopped = false

    bleActivatedAt = input.runningTime()

    radarPhase = 0
    lastRadarDrawAt = bleActivatedAt

    // Start the micro:bit UART service and advertising.
    bluetooth.startUartService()

    // A connection may have remained active while advertising was stopped.
    if (bluetoothConnected) {
        beginTimeSynchronization()
    }

    drawRadarFrame()
}


function disableBluetooth(): void {

    if (!bleEnabled) {
        return
    }

    // Save the latest clock checkpoint before disabling app BLE mode.
    saveClock()

    bleEnabled = false

    syncPending = false
    syncFailureQueued = false

    bluetooth.stopAdvertising()

    basic.clearScreen()
}


function toggleBluetooth(): void {

    if (bleEnabled) {
        disableBluetooth()
    } else {
        enableBluetooth()
    }
}


// ============================================================================
// 16. BLUETOOTH CONNECTION EVENTS
// ============================================================================

bluetooth.onBluetoothConnected(function () {

    bluetoothConnected = true

    if (bleEnabled) {
        beginTimeSynchronization()
    }
})


bluetooth.onBluetoothDisconnected(function () {

    bluetoothConnected = false

    if (syncPending) {
        syncPending = false
        syncFailureQueued = true
    }
})


// ============================================================================
// 17. BLUETOOTH UART RECEIVER
// ============================================================================

bluetooth.onUartDataReceived("\n", function () {

    let message = bluetooth.uartReadUntil("\n")

    // Support both LF and CRLF line endings.
    if (message.length > 0 &&
        message.charCodeAt(message.length - 1) == 13) {

        message = message.substr(0, message.length - 1)
    }

    if (message.length > 0) {
        handleTimeMessage(message)
    }
})


// ============================================================================
// 18. BUTTON INPUT
// ============================================================================

function handleButtonInput(now: number): void {

    let aPressed = input.buttonIsPressed(Button.A)
    let bPressed = input.buttonIsPressed(Button.B)

    // ------------------------------------------------------------------------
    // IDLE
    // ------------------------------------------------------------------------

    if (buttonMode == BUTTON_IDLE) {

        if (aPressed && bPressed) {

            buttonMode = BUTTON_CHORD
            buttonHoldStartedAt = now
            chordHandled = false

        } else if (aPressed) {

            buttonMode = BUTTON_A_HELD

        } else if (bPressed) {

            buttonMode = BUTTON_B_HELD
        }

        return
    }

    // ------------------------------------------------------------------------
    // A HELD
    // ------------------------------------------------------------------------

    if (buttonMode == BUTTON_A_HELD) {

        if (aPressed && bPressed) {

            // Start chord timing when both buttons are actually held.
            buttonMode = BUTTON_CHORD
            buttonHoldStartedAt = now
            chordHandled = false

        } else if (!aPressed) {

            if (bPressed) {

                // Ambiguous overlapping gesture: consume it safely.
                buttonMode = BUTTON_WAIT_RELEASE

            } else {

                buttonMode = BUTTON_IDLE
                displayTime()
            }
        }

        return
    }

    // ------------------------------------------------------------------------
    // B HELD
    // ------------------------------------------------------------------------

    if (buttonMode == BUTTON_B_HELD) {

        if (aPressed && bPressed) {

            buttonMode = BUTTON_CHORD
            buttonHoldStartedAt = now
            chordHandled = false

        } else if (!bPressed) {

            if (aPressed) {

                buttonMode = BUTTON_WAIT_RELEASE

            } else {

                buttonMode = BUTTON_IDLE
                displayDate()
            }
        }

        return
    }

    // ------------------------------------------------------------------------
    // A+B CHORD
    // ------------------------------------------------------------------------

    if (buttonMode == BUTTON_CHORD) {

        if (aPressed && bPressed &&
            !chordHandled &&
            elapsedMilliseconds(buttonHoldStartedAt, now) >=
            LONG_PRESS_MS) {

            toggleBluetooth()
            chordHandled = true
        }

        // Any release ends the chord.
        // A short chord never triggers A or B individually.
        if (!aPressed || !bPressed) {
            buttonMode = BUTTON_WAIT_RELEASE
        }

        return
    }

    // ------------------------------------------------------------------------
    // WAIT FOR ALL BUTTONS TO BE RELEASED
    // ------------------------------------------------------------------------

    if (buttonMode == BUTTON_WAIT_RELEASE) {

        if (!aPressed && !bPressed) {
            buttonMode = BUTTON_IDLE
        }
    }
}


// ============================================================================
// 19. INITIALIZATION
// ============================================================================

led.setBrightness(LED_BRIGHTNESS)

basic.clearScreen()

// Recover the previous checkpoint, if available.
loadClock()

basic.clearScreen()


// ============================================================================
// 20. MAIN LOOP
// ============================================================================

let previousLoopTime = input.runningTime()


basic.forever(function () {

    let now = input.runningTime()

    let elapsed = elapsedMilliseconds(
        previousLoopTime,
        now
    )

    previousLoopTime = now


    // ========================================================================
    // CLOCK TICKING
    // ========================================================================

    if (clockValid) {

        subSecondMs += elapsed

        // Catch up accurately if the display temporarily occupied the CPU.
        while (subSecondMs >= 1000) {

            subSecondMs -= 1000

            advanceOneSecond()
        }

        millisecondsSinceCheckpoint += elapsed


        // ====================================================================
        // FLASH CHECKPOINTING AND RETRIES
        // ====================================================================

        if (clockDirty) {

            if (storageWriteFailed) {

                // Retry a failed write only after the backoff interval.
                if (elapsedMilliseconds(
                    lastStorageAttemptAt,
                    now
                ) >= FLASH_RETRY_INTERVAL_MS) {

                    saveClock()
                }

            } else if (
                millisecondsSinceCheckpoint >=
                FLASH_SAVE_INTERVAL_MS
            ) {

                saveClock()
            }
        }
    }


    // ========================================================================
    // FIVE-MINUTE BLE ADVERTISING TIMEOUT
    // ========================================================================

    if (bleEnabled &&
        !bleAdvertisingStopped &&
        elapsedMilliseconds(bleActivatedAt, now) >=
        BLE_ADVERTISING_TIMEOUT_MS) {

        bluetooth.stopAdvertising()

        bleAdvertisingStopped = true
    }


    // ========================================================================
    // SYNCHRONIZATION RETRIES AND TIMEOUT
    // ========================================================================

    if (syncPending && bleEnabled && bluetoothConnected) {

        let syncElapsed = elapsedMilliseconds(
            syncStartedAt,
            now
        )

        if (syncElapsed >= SYNC_TIMEOUT_MS) {

            syncPending = false
            syncFailureQueued = true

        } else if (
            elapsedMilliseconds(lastSyncRequestAt, now) >=
            SYNC_REQUEST_INTERVAL_MS
        ) {

            sendSyncRequest()
        }
    }


    // ========================================================================
    // DEFERRED SYNCHRONIZATION FAILURE DISPLAY
    // ========================================================================

    if (syncFailureQueued && !displayBusy) {
        displaySyncFailure()
    }


    // ========================================================================
    // BUTTON PROCESSING
    // ========================================================================

    if (!displayBusy) {
        handleButtonInput(now)
    }


    // ========================================================================
    // RADAR ANIMATION
    // ========================================================================

    if (bleEnabled &&
        !displayBusy &&
        elapsedMilliseconds(lastRadarDrawAt, now) >=
        RADAR_INTERVAL_MS) {

        drawRadarFrame()
    }


    // ========================================================================
    // MAIN LOOP INTERVAL
    // ========================================================================

    basic.pause(MAIN_LOOP_INTERVAL_MS)
})
