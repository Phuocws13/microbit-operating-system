// ============================================================================
// BBC micro:bit V2 — FOUR-APP OPERATING SYSTEM
// One scheduler, one foreground application, shared power and clock services.
// All application modules are compiled into the same MakeCode TypeScript scope.
// ============================================================================

const OS_STATE_BOOT_WAIT = 0
const OS_STATE_MENU = 1
const OS_STATE_APP = 2
const OS_STATE_SLEEP = 3

const OS_APP_GAMES = 0
const OS_APP_CLOCK = 1
const OS_APP_SENSORS = 2
const OS_APP_MUSIC = 3
const OS_MENU_APP_COUNT = 4
const OS_MENU_MARKER_X: number[] = [0, 1, 3, 4]

const OS_TICK_MS = 20
const OS_LONG_PRESS_MS = 850
const OS_MENU_CHORD_GRACE_MS = 120
const OS_LED_BRIGHTNESS = 56

const OS_MENU_ICONS: string[] = [
    "01010111111010111111", // Games — controller
    "01110100011010101110", // Clock — dial and hands
    "00100011101010100100", // Sensors — signal
    "00010001100111011100"  // Music — note
]

const OS_BOOT_FRAMES: string[] = [
    "0000000100011100010000000",
    "0000001110010100111000000",
    "0010001110111110111000100",
    "0111011011100011101101110",
    "1111110001101011000111111",
    "1111110001100011000111111",
    "0111011011100011101101110",
    "0010001110111110111000100"
]

const OS_MENU_IDLE = 0
const OS_MENU_A = 1
const OS_MENU_B = 2
const OS_MENU_CHORD = 3
const OS_MENU_WAIT_RELEASE = 4

let osInitialized = false
let osState = OS_STATE_BOOT_WAIT
let osCurrentApplication = -1
let osSelectedApplication = 0
let osBootChordStartedAt = -1
let osSleepChordStartedAt = -1
let osMenuMode = OS_MENU_IDLE
let osMenuGestureStartedAt = 0

function osElapsed(now: number, then: number): number {
    return (now - then) >>> 0
}

function osDrawBootFrame(pattern: string, frameIndex: number): void {
    basic.clearScreen()
    for (let pixel = 0; pixel < 25; pixel++) {
        let on = pattern.charAt(pixel) == "1"
        if (pixel == 12) on = (frameIndex & 1) == 0
        if (on) led.plotBrightness(pixel % 5, Math.idiv(pixel, 5), 105)
    }
}

function osPlayBootAnimation(): void {
    led.setBrightness(OS_LED_BRIGHTNESS)
    for (let frame = 0; frame < OS_BOOT_FRAMES.length; frame++) {
        osDrawBootFrame(OS_BOOT_FRAMES[frame], frame)
        basic.pause(78)
    }
    basic.clearScreen()
}

function osRenderMenu(): void {
    led.setBrightness(OS_LED_BRIGHTNESS)
    basic.clearScreen()
    const pattern = OS_MENU_ICONS[osSelectedApplication]
    for (let pixel = 0; pixel < 20; pixel++) {
        if (pattern.charAt(pixel) == "1") {
            led.plotBrightness(pixel % 5, Math.idiv(pixel, 5), 115)
        }
    }
    for (let i = 0; i < OS_MENU_APP_COUNT; i++) {
        led.plotBrightness(OS_MENU_MARKER_X[i], 4, i == osSelectedApplication ? 145 : 22)
    }
}

function osReturnToMenu(): void {
    osCurrentApplication = -1
    osState = OS_STATE_MENU
    osMenuMode = OS_MENU_WAIT_RELEASE
    osBootChordStartedAt = -1
    osSleepChordStartedAt = -1
    basic.clearScreen()
    osRenderMenu()
}

function osLaunchApplication(index: number): void {
    if (index < 0 || index >= OS_MENU_APP_COUNT) return
    osCurrentApplication = index
    osState = OS_STATE_APP
    osMenuMode = OS_MENU_WAIT_RELEASE
    basic.clearScreen()

    if (index == OS_APP_GAMES) {
        led.setBrightness(OS_LED_BRIGHTNESS)
        gamesAppStart()
    } else if (index == OS_APP_CLOCK) {
        clockAppStart()
    } else if (index == OS_APP_SENSORS) {
        led.setBrightness(OS_LED_BRIGHTNESS)
        sensorsAppStart()
    } else if (index == OS_APP_MUSIC) {
        led.setBrightness(OS_LED_BRIGHTNESS)
        musicAppStart()
    }
}

function osEnterSleep(): void {
    clockSystemSetAwake(false)
    osState = OS_STATE_SLEEP
    osSleepChordStartedAt = -1
    osMenuMode = OS_MENU_WAIT_RELEASE
    basic.clearScreen()
}

function osUpdateBootWait(now: number): void {
    const aDown = input.buttonIsPressed(Button.A)
    const bDown = input.buttonIsPressed(Button.B)
    if (aDown && bDown) {
        if (osBootChordStartedAt < 0) osBootChordStartedAt = now
        else if (osElapsed(now, osBootChordStartedAt) >= OS_LONG_PRESS_MS) {
            osState = OS_STATE_MENU
            osMenuMode = OS_MENU_WAIT_RELEASE
            osBootChordStartedAt = -1
            osRenderMenu()
        }
    } else {
        osBootChordStartedAt = -1
    }
}

function osUpdateSleep(now: number): void {
    const aDown = input.buttonIsPressed(Button.A)
    const bDown = input.buttonIsPressed(Button.B)
    if (aDown && bDown) {
        if (osSleepChordStartedAt < 0) osSleepChordStartedAt = now
        else if (osElapsed(now, osSleepChordStartedAt) >= OS_LONG_PRESS_MS) {
            osSleepChordStartedAt = -1
            clockSystemSetAwake(true)
            osState = OS_STATE_MENU
            osMenuMode = OS_MENU_WAIT_RELEASE
            osRenderMenu()
        }
    } else {
        osSleepChordStartedAt = -1
    }
}

function osUpdateMenu(now: number): void {
    const aDown = input.buttonIsPressed(Button.A)
    const bDown = input.buttonIsPressed(Button.B)

    if (osMenuMode == OS_MENU_WAIT_RELEASE) {
        if (!aDown && !bDown) osMenuMode = OS_MENU_IDLE
        return
    }

    if (osMenuMode == OS_MENU_IDLE) {
        if (aDown && bDown) {
            osMenuMode = OS_MENU_CHORD
            osMenuGestureStartedAt = now
        } else if (aDown) {
            osMenuMode = OS_MENU_A
            osMenuGestureStartedAt = now
        } else if (bDown) {
            osMenuMode = OS_MENU_B
            osMenuGestureStartedAt = now
        }
        return
    }

    if (osMenuMode == OS_MENU_A) {
        if (aDown && bDown) {
            if (osElapsed(now, osMenuGestureStartedAt) <= OS_MENU_CHORD_GRACE_MS) {
                osMenuMode = OS_MENU_CHORD
                osMenuGestureStartedAt = now
            } else {
                osSelectedApplication = (osSelectedApplication + OS_MENU_APP_COUNT - 1) % OS_MENU_APP_COUNT
                osRenderMenu()
                osMenuMode = OS_MENU_WAIT_RELEASE
            }
        } else if (!aDown) {
            if (!bDown) {
                osSelectedApplication = (osSelectedApplication + OS_MENU_APP_COUNT - 1) % OS_MENU_APP_COUNT
                osRenderMenu()
            }
            osMenuMode = OS_MENU_WAIT_RELEASE
        }
        return
    }

    if (osMenuMode == OS_MENU_B) {
        if (aDown && bDown) {
            if (osElapsed(now, osMenuGestureStartedAt) <= OS_MENU_CHORD_GRACE_MS) {
                osMenuMode = OS_MENU_CHORD
                osMenuGestureStartedAt = now
            } else {
                osSelectedApplication = (osSelectedApplication + 1) % OS_MENU_APP_COUNT
                osRenderMenu()
                osMenuMode = OS_MENU_WAIT_RELEASE
            }
        } else if (!bDown) {
            if (!aDown) {
                osSelectedApplication = (osSelectedApplication + 1) % OS_MENU_APP_COUNT
                osRenderMenu()
            }
            osMenuMode = OS_MENU_WAIT_RELEASE
        }
        return
    }

    if (osMenuMode == OS_MENU_CHORD) {
        if (aDown && bDown) {
            if (osElapsed(now, osMenuGestureStartedAt) >= OS_LONG_PRESS_MS) {
                osLaunchApplication(osSelectedApplication)
            }
        } else {
            osEnterSleep()
        }
    }
}

function osUpdateForegroundApplication(now: number): void {
    if (osCurrentApplication == OS_APP_GAMES) gamesAppUpdate(control.millis())
    else if (osCurrentApplication == OS_APP_CLOCK) clockAppUpdate(now)
    else if (osCurrentApplication == OS_APP_SENSORS) sensorsAppUpdate(now)
    else if (osCurrentApplication == OS_APP_MUSIC) musicAppUpdate(now)
}

function osInitialize(): void {
    if (osInitialized) return
    osInitialized = true
    power.fullPowerOn(FullPowerSource.A)
    power.fullPowerOn(FullPowerSource.B)

    gamesAppSetExitHandler(osReturnToMenu)
    clockAppSetExitHandler(osReturnToMenu)
    sensorsAppSetExitHandler(osReturnToMenu)
    musicAppSetExitHandler(osReturnToMenu)

    clockSystemInit()
    osPlayBootAnimation()
    osState = OS_STATE_BOOT_WAIT
    osBootChordStartedAt = -1
}

// The sole forever loop. Inactive applications have no running update loops.
basic.forever(function (): void {
    if (!osInitialized) osInitialize()

    const now = input.runningTime()
    const allowClockStorageWrites =
        !(osState == OS_STATE_APP && osCurrentApplication == OS_APP_MUSIC)
    clockSystemUpdate(now, allowClockStorageWrites)

    if (osState == OS_STATE_BOOT_WAIT) osUpdateBootWait(now)
    else if (osState == OS_STATE_MENU) osUpdateMenu(now)
    else if (osState == OS_STATE_SLEEP) osUpdateSleep(now)
    else if (osState == OS_STATE_APP) osUpdateForegroundApplication(now)

    if (osState == OS_STATE_BOOT_WAIT || osState == OS_STATE_SLEEP) {
        const aDown = input.buttonIsPressed(Button.A)
        const bDown = input.buttonIsPressed(Button.B)
        if (!aDown && !bDown) power.lowPowerRequest(LowPowerMode.Wait)
        else basic.pause(OS_TICK_MS)
    } else if (osState == OS_STATE_APP && osCurrentApplication == OS_APP_MUSIC) {
        basic.pause(MUSIC_LOOP_INTERVAL_MS)
    } else {
        basic.pause(OS_TICK_MS)
    }
})
