// ============================================================================
// BBC micro:bit V2 — MUSIC APP V3.10.1 (MONOPHONIC CHORD DOWNMIX)
// Playback engine source. Compile together with the separate root-level music.ts file.
// VISUALIZER: time-stable five-band harmonic display with incremental LED rendering.
//
// PRIORITY: TRUE MONOPHONIC PLAYBACK + LOW RUNTIME MEMORY
//   • MIDI chords are downmixed offline to one selected note at a time.
//   • The generated stream contains no overlapping note intervals.
//   • Exactly one native synthesizer voice is allocated for the onboard speaker.
//   • Songs are static MakeCode hex Buffers, not giant CSV strings.
//   • Notes are decoded on demand; no per-note objects or event arrays.
//   • A validation pass checks the complete binary before playback.
//
// BINARY FORMAT V1
//   Header (9 bytes): 4D 42 | version | eventCount UInt16LE | songTicks UInt32LE
//   Each note: deltaStartTicks VLQ | durationTicks VLQ | pitch byte | velocity byte
//   Time unit: 5 ms. Events are sorted by note start. Channel/track metadata is
//   intentionally omitted because the current synthesizer uses one timbre.
//   Pitch 0 is a valid MIDI pitch. Velocity 0 events are omitted by the converter.
//
// CONTROLS
//   Selector: tap A/B browse; long A+B confirms the pending song.
//   Visualizer: tap A/B switches tracks immediately; short A+B returns to selector
//   while audio continues; long A+B pauses/resumes. Hold A decreases volume; hold B increases it with fine-to-fast acceleration.
//
// MONOPHONIC CHORD DOWNMIX
//   The V3.10.1 converter selects a single representative from every active
//   chord. The default melody policy follows Sonicblaston62's top-note idea,
//   but evaluates full note-on/note-off intervals, preserves rests, and keeps
//   repeated-note attacks. Exactly one synthesizer voice is initialized.
//   If a hand-edited library contains overlapping notes, the later event
//   deterministically replaces the current tone; no second voice is mixed.
//
// REQUIREMENT
//   Add music.ts to this MakeCode project and import the
//   microbit-polyphonic-audio extension (`setToneShape`, `init`, `playNote`),
//   `setVoiceGain`, `stopVoice`, and `stopAll`. The app initializes exactly
//   one voice and uses a smoothed per-channel gain for user volume. Its C++ backend has
//   not been built/tested on hardware here. Keep a backup until then.
// ============================================================================

// ---------------------------------------------------------------------------
// 1. MUSIC LIBRARY — DEFINED IN music.ts
// ---------------------------------------------------------------------------
// Keep both files in the same MakeCode project. This source contains only the
// playback engine and application runtime.

// 2. CONFIGURATION
// ---------------------------------------------------------------------------

// Poll audio events faster than the 5 ms encoded time quantum so very short
// notes are less likely to be skipped by the foreground scheduler.
const MUSIC_LOOP_INTERVAL_MS: number = 4;
const MUSIC_IDLE_LOOP_INTERVAL_MS: number = 80;
const MUSIC_RENDER_INTERVAL_MS: number = 55; // Reference interval for visual envelope smoothing.

const MUSIC_BUTTON_HOLD_MS: number = 360;
const MUSIC_CHORD_LONG_MS: number = 650;

// Volume hold starts with small changes, then accelerates while the key stays held.
// This gives precise short adjustments and avoids requiring a long hold to traverse
// the full range. Each change is clamped to the integer 0..255 user level.
const MUSIC_VOLUME_STEP_FINE: number = 4;
const MUSIC_VOLUME_STEP_MEDIUM: number = 8;
const MUSIC_VOLUME_STEP_FAST: number = 16;
const MUSIC_VOLUME_MEDIUM_AFTER_MS: number = 1100;
const MUSIC_VOLUME_FAST_AFTER_MS: number = 2000;
const MUSIC_VOLUME_REPEAT_MS: number = 110;
const MUSIC_VOLUME_OVERLAY_MS: number = 800;
// A 64 ms smoothstep ramp provides 16 update opportunities at the 4 ms loop rate.
const MUSIC_VOLUME_RAMP_MS: number = 64;
// Linear position in dB provides an intuitive logarithmic loudness adjustment.
// A 36 dB range provides quieter usable levels while retaining practical
// gain resolution at the low end; 255 is unity gain.
const MUSIC_VOLUME_RANGE_DB: number = 36;

const MUSIC_EMPTY_ERROR_MS: number = 650;
const MUSIC_PARSE_ERROR_MS: number = 1100;
const MUSIC_FINISHED_DISPLAY_MS: number = 850;

const MUSIC_INITIAL_VOLUME: number = 176;
const MUSIC_MIN_VOLUME: number = 0;
const MUSIC_MAX_VOLUME: number = 255;

const MUSIC_MAX_SONGS: number = 25;
const MUSIC_SELECTOR_BLINK_MS: number = 260;
const MUSIC_LIBRARY_IDLE_BRIGHTNESS: number = 28;
const MUSIC_DISPLAY_SELECTOR: number = 0;
const MUSIC_DISPLAY_VISUALIZER: number = 1;
// Native setVoiceGain accepts a linear 0..1000 mixer-channel gain. The app's
// 0..255 user level is mapped across a 36 dB attenuation range before use.
const MUSIC_AUDIO_GAIN_PERMILLE: number = 1000;

const MUSIC_MIN_NOTE_FREQUENCY: number = 20;
const MUSIC_MAX_NOTE_FREQUENCY: number = 12000;

// Native tone profiles: 0 = sine, 1 = triangle, 2 = square, 3 = sawtooth.
// Triangle preserves the V3.3 sound. Try SINE for a softer, cleaner tone.
const MUSIC_TONE_SHAPE_SINE: number = 0;
const MUSIC_TONE_SHAPE_TRIANGLE: number = 1;
const MUSIC_TONE_SHAPE_SQUARE: number = 2;
const MUSIC_TONE_SHAPE_SAWTOOTH: number = 3;
const MUSIC_AUDIO_TONE_SHAPE: number = MUSIC_TONE_SHAPE_TRIANGLE;

// This project intentionally allocates ONE native voice. The MIDI converter
// guarantees non-overlapping events, so the onboard mono speaker never has
// to mix simultaneous musical notes.
const MUSIC_AUDIO_VOICE_COUNT: number = 1;
const MUSIC_AUDIO_ACTIVE_VOICES: number = 1;
const MUSIC_BINARY_MAGIC_0: number = 0x4D;
const MUSIC_BINARY_MAGIC_1: number = 0x42;
const MUSIC_BINARY_VERSION: number = 1;
const MUSIC_BINARY_HEADER_BYTES: number = 9;
const MUSIC_TIME_QUANTUM_MS: number = 5;
// Streaming decoder keeps event-count growth out of runtime RAM. The binary
// header stores a UInt16 count; 8192 is a conservative application ceiling.
const MUSIC_MAX_EVENTS: number = 8192;
const MUSIC_MAX_SONG_TICKS: number = 720000; // 60 minutes / 5 ms
const MUSIC_MAX_NOTE_TICKS: number = 12000; // 60 seconds / 5 ms
const MUSIC_MAX_VLQ_BYTES: number = 3;

// Five logarithmically-inspired display bands. With one active tone, the
// visualizer estimates its fundamental/harmonic energy. It is not an FFT or
// a physical speaker measurement.
const MUSIC_SPECTRUM_BASS_MAX_HZ: number = 130;
const MUSIC_SPECTRUM_LOW_MID_MAX_HZ: number = 350;
const MUSIC_SPECTRUM_MID_MAX_HZ: number = 900;
const MUSIC_SPECTRUM_HIGH_MID_MAX_HZ: number = 2500;
// Smoothing coefficients are defined per MUSIC_RENDER_INTERVAL_MS, then
// exponentiated by elapsed time so rendering remains frame-rate independent.
const MUSIC_SPECTRUM_ATTACK: number = 0.45;
const MUSIC_SPECTRUM_DECAY: number = 0.55;
const MUSIC_SPECTRUM_MIN_LEVEL: number = 2;
const MUSIC_SPECTRUM_REFERENCE_VELOCITY: number = 127;
const MUSIC_SPECTRUM_MIN_BRIGHTNESS: number = 65;
const MUSIC_SPECTRUM_MAX_BRIGHTNESS: number = 255;

// Static 5x5 bitmaps are stored once. Keeping them as flat strings avoids
// allocating nested string arrays during repeated display refreshes.
// Empty/error uses a framed center marker; mute uses a clear X so the
// two overlay states remain visually distinguishable on the 5x5 display.
const MUSIC_BITMAP_EMPTY: string = "1111110001101011000111111";
const MUSIC_BITMAP_MUTED: string = "1000101010001000101010001";
const MUSIC_BITMAP_FINISHED: string = "0000000001000101010001000";

// Playback states.
const MUSIC_STOPPED: number = 0;
const MUSIC_PLAYING: number = 1;
const MUSIC_PAUSED: number = 2;
const MUSIC_FINISHED: number = 3;

// Input states.
const MUSIC_INPUT_IDLE: number = 0;
const MUSIC_INPUT_SINGLE_A: number = 1;
const MUSIC_INPUT_SINGLE_B: number = 2;
const MUSIC_INPUT_CHORD: number = 3;

// ---------------------------------------------------------------------------
// 3. RUNTIME STATE — FIXED-SIZE STORAGE ONLY
// ---------------------------------------------------------------------------

let musicAppActive: boolean = false;
let musicLoopInstalled: boolean = false;
let musicAudioReady: boolean = false;
let musicAppExitHandlerRegistered: boolean = false;

let musicAppExitHandler: () => void = function (): void { };

let musicSongIndex: number = -1; // Actual audio/decoder song, -1 when none.
let musicSelectedIndex: number = 0; // Pending selector cursor.
let musicState: number = MUSIC_STOPPED;
let musicDisplayMode: number = MUSIC_DISPLAY_SELECTOR;
let musicMasterVolume: number = MUSIC_INITIAL_VOLUME;
// User volume is stored as a stable 0..255 level. The actual mixer gain is a
// separately smoothed 0..1000 value so live changes do not jump abruptly.
let musicVolumeCurrentGainPermille: number = 0;
let musicVolumeRampFromPermille: number = 0;
let musicVolumeRampToPermille: number = 0;
let musicVolumeRampStartedAt: number = 0;
let musicAppliedVoiceGainPermille: number = -1;

// Streaming binary reader. No MusicNoteEvent objects are created.
let musicReaderBuffer: Buffer;
let musicReaderCursor: number = MUSIC_BINARY_HEADER_BYTES;
let musicReaderEventsRemaining: number = 0;
let musicReaderAbsoluteStartTicks: number = 0;
let musicReaderSongDurationTicks: number = 0;
let musicParseError: boolean = false;

// Single decoded look-ahead event.
let musicNextEventReady: boolean = false;
let musicNextStartMs: number = 0;
let musicNextDurationMs: number = 0;
let musicNextPitch: number = 0;
let musicNextVelocity: number = 0;
let musicSongEndMs: number = 0;

// The converter serializes all active chord tones into one selected note.
// The runtime stores only one active voice as a defensive fallback for any
// manually edited library; generated libraries are strictly non-overlapping.

// Song timeline; position freezes while paused.
let musicPositionOffsetMs: number = 0;
let musicTimelineStartedAt: number = 0;

// Single-speaker metadata. There is deliberately no second voice slot.
let musicVoiceActive: boolean[] = [false];
let musicVoiceEndMs: number[] = [0];
let musicVoicePitch: number[] = [0];
let musicVoiceVelocity: number[] = [0];

// Reused five-band energy envelope. This single fixed array smooths bar
// movement and lets the display decay briefly after a note ends.
let musicSpectrumLevel: number[] = [0, 0, 0, 0, 0];
let musicSpectrumTarget: number[] = [0, 0, 0, 0, 0];
// Short notes can start and end between 55 ms display frames. Keep a decaying
// per-band note-on impulse so those attacks remain visible for a brief moment.
let musicSpectrumImpulse: number[] = [0, 0, 0, 0, 0];
let musicSpectrumImpulseAt: number[] = [0, 0, 0, 0, 0];
let musicSpectrumLastUpdateAt: number = 0;
let musicSpectrumClockStarted: boolean = false;

// Fixed 5x5 framebuffer. Rendering only writes LEDs whose brightness changed;
// the display is not cleared and redrawn on every visualizer frame.
let musicRenderFrame: number[] = [
    0, 0, 0, 0, 0,
    0, 0, 0, 0, 0,
    0, 0, 0, 0, 0,
    0, 0, 0, 0, 0,
    0, 0, 0, 0, 0
];
let musicPresentedFrame: number[] = [
    -1, -1, -1, -1, -1,
    -1, -1, -1, -1, -1,
    -1, -1, -1, -1, -1,
    -1, -1, -1, -1, -1,
    -1, -1, -1, -1, -1
];

// Input state machine.
let musicInputMode: number = MUSIC_INPUT_IDLE;
let musicInputStartedAt: number = 0;
let musicInputVolumeHold: boolean = false;
let musicInputNextVolumeAt: number = 0;
let musicChordLongHandled: boolean = false;
let musicChordStartedInSelector: boolean = true;
let musicInputRequireRelease: boolean = true;

// Display state.
let musicLastRenderAt: number = 0;
let musicSelectorBlinkVisible: boolean = true;
let musicSelectorNextBlinkAt: number = 0;
let musicVolumeOverlayActive: boolean = false;
let musicVolumeOverlayAt: number = 0;
let musicErrorOverlayActive: boolean = false;
let musicErrorOverlayAt: number = 0;
let musicErrorOverlayDuration: number = MUSIC_EMPTY_ERROR_MS;
let musicFinishedAt: number = 0;
let musicFinishedOverlayActive: boolean = false;

// ---------------------------------------------------------------------------
// 4. TIME AND GENERAL UTILITIES
// ---------------------------------------------------------------------------

// MakeCode's TypeScript target does not expose the standard global finite-number helper.
// Keep the same fail-closed validation without relying on an unavailable API:
// finite numbers equal themselves and subtracting a number from itself yields
// zero; NaN fails the self-equality check and infinities produce NaN on subtract.
function musicIsFinite(value: number): boolean {
    return typeof value === "number" && value === value && value - value === 0;
}

function musicElapsed(now: number, earlier: number): number {
    return (now - earlier) >>> 0;
}

function musicDeadlineReached(now: number, deadline: number): boolean {
    return musicElapsed(now, deadline) < 0x80000000;
}

function musicClamp(value: number, minimum: number, maximum: number): number {
    return Math.max(minimum, Math.min(maximum, value));
}

// ---------------------------------------------------------------------------
// 5. BINARY DECODER AND VALIDATOR
// ---------------------------------------------------------------------------


function musicSongIsAvailable(index: number): boolean {
    if (index < 0 || index >= musicSongs.length) return false;
    const data: Buffer | null = musicSongs[index].data;
    return data !== null && data.length >= MUSIC_BINARY_HEADER_BYTES;
}

function musicShowError(now: number, duration: number): void {
    musicErrorOverlayActive = true;
    musicErrorOverlayAt = now;
    musicErrorOverlayDuration = duration;
}

function musicReadByte(offset: number): number {
    return musicReaderBuffer.getNumber(NumberFormat.UInt8LE, offset);
}

function musicReadUInt16LE(offset: number): number {
    return musicReadByte(offset) + musicReadByte(offset + 1) * 256;
}

function musicReadUInt32LE(offset: number): number {
    return musicReadByte(offset) +
        musicReadByte(offset + 1) * 256 +
        musicReadByte(offset + 2) * 65536 +
        musicReadByte(offset + 3) * 16777216;
}

function musicResetReader(): void {
    musicReaderCursor = MUSIC_BINARY_HEADER_BYTES;
    musicReaderEventsRemaining = 0;
    musicReaderAbsoluteStartTicks = 0;
    musicReaderSongDurationTicks = 0;
    musicParseError = false;
    musicNextEventReady = false;
    musicNextStartMs = 0;
    musicNextDurationMs = 0;
    musicNextPitch = 0;
    musicNextVelocity = 0;
}

function musicOpenReader(): boolean {
    if (!musicSongIsAvailable(musicSongIndex)) {
        musicParseError = true;
        return false;
    }
    const song: MusicSong = musicSongs[musicSongIndex];
    if (song.data === null) {
        musicParseError = true;
        return false;
    }

    musicReaderBuffer = song.data;

    if (musicReaderBuffer.length < MUSIC_BINARY_HEADER_BYTES) {
        musicParseError = true;
        return false;
    }

    if (
        musicReadByte(0) !== MUSIC_BINARY_MAGIC_0 ||
        musicReadByte(1) !== MUSIC_BINARY_MAGIC_1 ||
        musicReadByte(2) !== MUSIC_BINARY_VERSION
    ) {
        musicParseError = true;
        return false;
    }

    const eventCount: number = musicReadUInt16LE(3);
    const durationTicks: number = musicReadUInt32LE(5);

    if (
        eventCount < 1 || eventCount > MUSIC_MAX_EVENTS ||
        durationTicks < 1 || durationTicks > MUSIC_MAX_SONG_TICKS
    ) {
        musicParseError = true;
        return false;
    }

    // Every event needs at least four bytes: delta, duration, pitch, velocity.
    // This early lower-bound check rejects truncated data before decoding.
    if (musicReaderBuffer.length < MUSIC_BINARY_HEADER_BYTES + eventCount * 4) {
        musicParseError = true;
        return false;
    }

    // A legal start delta can use 3 VLQ bytes. Note duration is capped at
    // 12,000 ticks, so it uses at most 2 VLQ bytes. Pitch and velocity add 2:
    // the exact maximum legal event record is therefore 7 bytes.
    if (musicReaderBuffer.length > MUSIC_BINARY_HEADER_BYTES + eventCount * 7) {
        musicParseError = true;
        return false;
    }

    musicReaderCursor = MUSIC_BINARY_HEADER_BYTES;
    musicReaderEventsRemaining = eventCount;
    musicReaderAbsoluteStartTicks = 0;
    musicReaderSongDurationTicks = durationTicks;
    musicSongEndMs = durationTicks * MUSIC_TIME_QUANTUM_MS;
    return true;
}

// Read unsigned base-128 variable-length integer, maximum three bytes.
// Returns -1 and sets musicParseError on malformed/truncated data.
function musicReadVarUInt(): number {
    let value: number = 0;

    for (let i = 0; i < MUSIC_MAX_VLQ_BYTES; i++) {
        if (musicReaderCursor >= musicReaderBuffer.length) {
            musicParseError = true;
            return -1;
        }

        const byteValue: number = musicReadByte(musicReaderCursor);
        musicReaderCursor++;
        value = value * 128 + (byteValue & 0x7F);

        if ((byteValue & 0x80) === 0) {
            return value;
        }
    }

    musicParseError = true;
    return -1;
}

// Decodes one event into scalar globals. No arrays, strings, or objects are
// allocated. Events are ordered by non-negative delta start time.
function musicDecodeNextEvent(): boolean {
    if (musicParseError || musicReaderEventsRemaining <= 0) return false;

    const deltaTicks: number = musicReadVarUInt();
    const durationTicks: number = musicReadVarUInt();

    if (musicParseError) return false;

    const startTicks: number = musicReaderAbsoluteStartTicks + deltaTicks;
    const endTicks: number = startTicks + durationTicks;

    if (
        deltaTicks < 0 || deltaTicks > MUSIC_MAX_SONG_TICKS ||
        durationTicks < 1 || durationTicks > MUSIC_MAX_NOTE_TICKS ||
        startTicks > musicReaderSongDurationTicks ||
        endTicks > musicReaderSongDurationTicks ||
        musicReaderCursor + 2 > musicReaderBuffer.length
    ) {
        musicParseError = true;
        return false;
    }

    const pitch: number = musicReadByte(musicReaderCursor);
    const velocity: number = musicReadByte(musicReaderCursor + 1);
    musicReaderCursor += 2;

    // The converter removes zero-velocity note events after interpreting them
    // as MIDI note-offs. A zero-velocity record in this playback format is
    // therefore malformed rather than a silent event to schedule.
    if (pitch > 127 || velocity < 1 || velocity > 127) {
        musicParseError = true;
        return false;
    }

    musicReaderAbsoluteStartTicks = startTicks;
    musicReaderEventsRemaining--;

    musicNextStartMs = startTicks * MUSIC_TIME_QUANTUM_MS;
    musicNextDurationMs = durationTicks * MUSIC_TIME_QUANTUM_MS;
    musicNextPitch = pitch;
    musicNextVelocity = velocity;
    return true;
}

function musicPrepareSong(): boolean {
    musicResetReader();
    if (!musicOpenReader()) return false;

    // Validate the entire binary stream without retaining note events or
    // allocating any additional playback state. The converter guarantees a
    // monophonic event stream; the single runtime tone is a final safety guard.
    let hasAudibleNote: boolean = false;

    while (musicReaderEventsRemaining > 0) {
        if (!musicDecodeNextEvent()) {
            musicParseError = true;
            return false;
        }

        if (musicNextVelocity > 0) {
            hasAudibleNote = true;
        }
    }

    if (
        musicParseError ||
        musicReaderCursor !== musicReaderBuffer.length ||
        !hasAudibleNote
    ) {
        musicParseError = true;
        return false;
    }

    // Reopen from the header and keep only one decoded look-ahead event.
    musicResetReader();
    if (!musicOpenReader()) return false;
    musicNextEventReady = musicDecodeNextEvent();

    return musicNextEventReady && !musicParseError;
}

// ---------------------------------------------------------------------------
// 6. MONOPHONIC PLAYBACK ENGINE
// ---------------------------------------------------------------------------

function musicGetPositionMs(now: number): number {
    if (musicState === MUSIC_PLAYING) {
        return musicPositionOffsetMs + musicElapsed(now, musicTimelineStartedAt);
    }
    return musicPositionOffsetMs;
}

function musicClearVoiceState(): void {
    for (let voice = 0; voice < MUSIC_AUDIO_ACTIVE_VOICES; voice++) {
        musicVoiceActive[voice] = false;
        musicVoiceEndMs[voice] = 0;
        musicVoicePitch[voice] = 0;
        musicVoiceVelocity[voice] = 0;
    }
}

function musicResetSpectrum(): void {
    musicSpectrumLevel[0] = 0;
    musicSpectrumLevel[1] = 0;
    musicSpectrumLevel[2] = 0;
    musicSpectrumLevel[3] = 0;
    musicSpectrumLevel[4] = 0;
    musicSpectrumTarget[0] = 0;
    musicSpectrumTarget[1] = 0;
    musicSpectrumTarget[2] = 0;
    musicSpectrumTarget[3] = 0;
    musicSpectrumTarget[4] = 0;
    musicSpectrumImpulse[0] = 0;
    musicSpectrumImpulse[1] = 0;
    musicSpectrumImpulse[2] = 0;
    musicSpectrumImpulse[3] = 0;
    musicSpectrumImpulse[4] = 0;
    musicSpectrumImpulseAt[0] = 0;
    musicSpectrumImpulseAt[1] = 0;
    musicSpectrumImpulseAt[2] = 0;
    musicSpectrumImpulseAt[3] = 0;
    musicSpectrumImpulseAt[4] = 0;
    musicSpectrumClockStarted = false;
    musicSpectrumLastUpdateAt = 0;
}

// Convert the user-facing 0..255 control into channel amplitude using a
// logarithmic (decibel-spaced) taper. A linear change in the UI therefore
// represents a constant dB change, which is more useful than a raw power curve.
// Level zero is a separate exact digital mute; level 255 is unity gain.
function musicVolumeGainForLevel(level: number): number {
    // Fail closed for NaN and infinities before they can reach the native API.
    if (!musicIsFinite(level)) return 0;
    const safeLevel: number = musicClamp(Math.round(level), MUSIC_MIN_VOLUME, MUSIC_MAX_VOLUME);
    if (safeLevel <= MUSIC_MIN_VOLUME) return 0;

    const normalized: number = safeLevel / MUSIC_MAX_VOLUME;
    const attenuationDb: number = -MUSIC_VOLUME_RANGE_DB * (1 - normalized);
    const amplitude: number = Math.pow(10, attenuationDb / 20);
    return Math.floor(musicClamp(
        Math.round(amplitude * MUSIC_AUDIO_GAIN_PERMILLE),
        0,
        MUSIC_AUDIO_GAIN_PERMILLE
    ));
}

// Evaluate the volume ramp at an arbitrary clock value. Running-time
// subtraction is unsigned so this remains correct across the 32-bit wrap.
function musicVolumeGainAt(now: number): number {
    // Invalid clock/ramp state must never propagate NaN into the mixer.
    if (!musicIsFinite(now) || !musicIsFinite(musicVolumeRampStartedAt) ||
        !musicIsFinite(musicVolumeRampFromPermille) ||
        !musicIsFinite(musicVolumeRampToPermille)) {
        return 0;
    }
    const elapsed: number = musicElapsed(now, musicVolumeRampStartedAt);
    if (elapsed >= MUSIC_VOLUME_RAMP_MS) return musicVolumeRampToPermille;

    const linear: number = elapsed / MUSIC_VOLUME_RAMP_MS;
    const eased: number = linear * linear * (3 - 2 * linear);
    return Math.round(
        musicVolumeRampFromPermille +
        (musicVolumeRampToPermille - musicVolumeRampFromPermille) * eased
    );
}

function musicSetAllVoiceGains(gainPermille: number): void {
    if (!musicAudioReady) return;
    const finiteGain: number = musicIsFinite(gainPermille) ? gainPermille : 0;
    const safeGain: number = Math.floor(musicClamp(
        finiteGain,
        0,
        MUSIC_AUDIO_GAIN_PERMILLE
    ));
    microbitPolyAudio.setVoiceGain(0, safeGain);
    musicAppliedVoiceGainPermille = safeGain;
}

function musicUpdateMixGains(): void {
    if (!musicAudioReady) return;

    // Paused/stopped states are hard-muted even if the saved note cursor still
    // points inside an active note. This prevents volume changes while paused
    // from opening the mixer channel again.
    // Do not gate on the target UI level here: level zero must still pass
    // through the 64 ms ramp so muting is click-free. Playback state and the
    // active-note flag are the hard safety gates; the interpolated gain itself
    // reaches exact zero at the end of a mute ramp.
    const shouldSound: boolean = musicState === MUSIC_PLAYING &&
        musicVoiceActive[0];
    const requestedGain: number = shouldSound ? musicVolumeCurrentGainPermille : 0;
    // Keep the native API boundary finite and in range even if future code or
    // corrupted state accidentally introduces NaN, infinity or an overshoot.
    const gain: number = musicIsFinite(requestedGain)
        ? Math.floor(musicClamp(requestedGain, 0, MUSIC_AUDIO_GAIN_PERMILLE))
        : 0;

    // Avoid redundant native calls when neither the note state nor the ramp
    // has changed the effective channel gain.
    if (gain !== musicAppliedVoiceGainPermille) {
        microbitPolyAudio.setVoiceGain(0, gain);
        musicAppliedVoiceGainPermille = gain;
    }
}

function musicStartVolumeRamp(now: number): void {
    // Start from the true interpolated current gain, not the last requested
    // target. Rapid button repeats therefore remain continuous and monotonic.
    const current: number = musicVolumeGainAt(now);
    musicVolumeCurrentGainPermille = current;
    musicVolumeRampFromPermille = current;
    musicVolumeRampToPermille = musicVolumeGainForLevel(musicMasterVolume);
    musicVolumeRampStartedAt = now;
    musicUpdateMixGains();
}

function musicUpdateVolumeRamp(now: number): void {
    const nextGain: number = musicVolumeGainAt(now);
    if (nextGain === musicVolumeCurrentGainPermille) return;

    musicVolumeCurrentGainPermille = nextGain;
    musicUpdateMixGains();
}

function musicStopAudio(): void {
    if (musicAudioReady) {
        microbitPolyAudio.stopAll();
        musicSetAllVoiceGains(0);
    }
    music.stopAllSounds();
    musicClearVoiceState();
    musicResetSpectrum();
}

function musicFrequencyForPitch(pitch: number): number {
    const rawFrequency: number = 440 * Math.pow(2, (pitch - 69) / 12);
    return Math.round(musicClamp(
        rawFrequency,
        MUSIC_MIN_NOTE_FREQUENCY,
        MUSIC_MAX_NOTE_FREQUENCY
    ));
}

function musicStartVoice(
    voice: number,
    pitch: number,
    velocity: number,
    endMs: number,
    currentPosition: number,
    now: number
): boolean {
    const remainingMs: number = endMs - currentPosition;
    if (remainingMs <= 0) return true;

    const result: number = microbitPolyAudio.playNote(
        voice,
        musicFrequencyForPitch(pitch),
        Math.max(1, Math.floor(remainingMs)),
        velocity
    );

    if (result !== 0) return false;

    musicVoiceActive[voice] = true;
    musicVoiceEndMs[voice] = endMs;
    musicVoicePitch[voice] = pitch;
    musicVoiceVelocity[voice] = velocity;
    musicSpectrumRecordNote(pitch, velocity, now);
    return true;
}

// The output stream is monophonic by construction, so note events always use
// the only allocated channel: voice zero. The runtime stops that tone before
// accepting the next event as a defensive guard for hand-edited libraries.

function musicFinishPlayback(now: number): void {
    // If the user was looking at the visualizer, briefly show the finish cue
    // and align the selector with the finished song. If the user was browsing
    // during background playback, preserve their pending selection and keep
    // the selector visible without an unsolicited finish-screen interruption.
    const wasViewingVisualizer: boolean = musicDisplayMode === MUSIC_DISPLAY_VISUALIZER;
    musicStopAudio();
    musicNextEventReady = false;
    if (wasViewingVisualizer && musicSongIndex >= 0) {
        musicSelectedIndex = musicSongIndex;
        musicFinishedOverlayActive = true;
        musicFinishedAt = now;
    } else {
        musicFinishedOverlayActive = false;
    }
    musicDisplayMode = MUSIC_DISPLAY_SELECTOR;
    musicSelectorBlinkVisible = true;
    musicSelectorNextBlinkAt = (now + MUSIC_SELECTOR_BLINK_MS) >>> 0;

    if (musicParseError) {
        musicFinishedOverlayActive = false;
        musicState = MUSIC_STOPPED;
        musicShowError(now, MUSIC_PARSE_ERROR_MS);
    } else {
        musicState = MUSIC_FINISHED;
    }
}

function musicBeginSong(now: number): void {
    musicStopAudio();
    musicResetReader();
    musicParseError = false;

    if (!musicAudioReady) {
        musicState = MUSIC_STOPPED;
        musicDisplayMode = MUSIC_DISPLAY_SELECTOR;
        musicShowError(now, MUSIC_PARSE_ERROR_MS);
        return;
    }
    if (!musicSongIsAvailable(musicSongIndex)) {
        musicState = MUSIC_STOPPED;
        musicDisplayMode = MUSIC_DISPLAY_SELECTOR;
        musicShowError(now, MUSIC_EMPTY_ERROR_MS);
        return;
    }
    if (!musicPrepareSong()) {
        musicState = MUSIC_STOPPED;
        musicDisplayMode = MUSIC_DISPLAY_SELECTOR;
        musicShowError(now, MUSIC_PARSE_ERROR_MS);
        return;
    }

    musicSelectedIndex = musicSongIndex;
    musicPositionOffsetMs = 0;
    musicTimelineStartedAt = now;
    musicFinishedAt = 0;
    musicFinishedOverlayActive = false;
    musicErrorOverlayActive = false;
    musicVolumeOverlayActive = false;
    musicState = MUSIC_PLAYING;
    musicDisplayMode = MUSIC_DISPLAY_VISUALIZER;
    musicUpdatePlayback(now);
}

function musicUpdatePlayback(now: number): void {
    if (musicState !== MUSIC_PLAYING) return;

    const position: number = musicGetPositionMs(now);
    let mixDirty: boolean = false;

    // Expire the previous monophonic tone before starting the next event.
    for (let voice = 0; voice < MUSIC_AUDIO_ACTIVE_VOICES; voice++) {
        if (musicVoiceActive[voice] && musicVoiceEndMs[voice] <= position) {
            musicVoiceActive[voice] = false;
            musicVoicePitch[voice] = 0;
            musicVoiceVelocity[voice] = 0;
            mixDirty = true;
        }
    }

    let processed: number = 0;

    while (musicNextEventReady && musicNextStartMs <= position) {
        // Copy the look-ahead scalars before the decoder overwrites them.
        const startMs: number = musicNextStartMs;
        const durationMs: number = musicNextDurationMs;
        const pitch: number = musicNextPitch;
        const velocity: number = musicNextVelocity;
        const endMs: number = startMs + durationMs;

        musicNextEventReady = musicDecodeNextEvent();
        processed++;

        if (musicParseError || processed > MUSIC_MAX_EVENTS) {
            musicParseError = true;
            musicFinishPlayback(now);
            return;
        }

        // Pitch zero is a valid MIDI note; velocities are guaranteed to be 1..127.
        if (endMs > position) {
            const selectedVoice: number = 0;
            if (musicVoiceActive[selectedVoice]) {
                // Stop the previous tone before starting the next mono note.
                microbitPolyAudio.stopVoice(selectedVoice);
                musicVoiceActive[selectedVoice] = false;
                musicVoiceEndMs[selectedVoice] = 0;
                musicVoicePitch[selectedVoice] = 0;
                musicVoiceVelocity[selectedVoice] = 0;
            }

            if (!musicStartVoice(
                selectedVoice,
                pitch,
                velocity,
                endMs,
                position,
                now
            )) {
                musicParseError = true;
                musicFinishPlayback(now);
                return;
            }
            mixDirty = true;
        }
    }

    if (musicParseError) {
        musicFinishPlayback(now);
        return;
    }

    if (mixDirty) musicUpdateMixGains();

    if (!musicNextEventReady && musicReaderEventsRemaining === 0 && position >= musicSongEndMs) {
        musicFinishPlayback(now);
    }
}

function musicPausePlayback(now: number): void {
    if (musicState !== MUSIC_PLAYING) return;

    musicPositionOffsetMs = musicGetPositionMs(now);
    if (musicAudioReady) {
        microbitPolyAudio.stopAll();
        musicSetAllVoiceGains(0);
    }

    for (let voice = 0; voice < MUSIC_AUDIO_ACTIVE_VOICES; voice++) {
        if (musicVoiceEndMs[voice] <= musicPositionOffsetMs) {
            musicVoiceActive[voice] = false;
            musicVoicePitch[voice] = 0;
            musicVoiceVelocity[voice] = 0;
        }
    }

    musicState = MUSIC_PAUSED;
    musicEnterSelector(now);
}

function musicResumePlayback(now: number): void {
    if (musicState !== MUSIC_PAUSED || !musicAudioReady) return;

    musicTimelineStartedAt = now;
    musicState = MUSIC_PLAYING;
    musicDisplayMode = MUSIC_DISPLAY_VISUALIZER;

    for (let voice = 0; voice < MUSIC_AUDIO_ACTIVE_VOICES; voice++) {
        if (musicVoiceActive[voice]) {
            const remainingMs: number = musicVoiceEndMs[voice] - musicPositionOffsetMs;
            if (remainingMs > 0) {
                const result: number = microbitPolyAudio.playNote(
                    voice,
                    musicFrequencyForPitch(musicVoicePitch[voice]),
                    Math.max(1, Math.floor(remainingMs)),
                    musicVoiceVelocity[voice]
                );
                if (result !== 0) {
                    musicParseError = true;
                    musicFinishPlayback(now);
                    return;
                }
                musicSpectrumRecordNote(
                    musicVoicePitch[voice],
                    musicVoiceVelocity[voice],
                    now
                );
            } else {
                musicVoiceActive[voice] = false;
            }
        }
    }

    musicUpdateMixGains();
    musicUpdatePlayback(now);
}

// ---------------------------------------------------------------------------
// 7. SONG SELECTION AND VOLUME
// ---------------------------------------------------------------------------

function musicSongCount(): number {
    // A later-added 26th entry cannot overrun the 5x5 interface; the first
    // 25 populated entries remain usable instead of hiding the whole library.
    return Math.min(musicSongs.length, MUSIC_MAX_SONGS);
}

function musicClampSelection(): void {
    const count: number = musicSongCount();
    if (count <= 0) {
        musicSelectedIndex = 0;
        return;
    }
    musicSelectedIndex = musicClamp(musicSelectedIndex, 0, count - 1);
}

// Selector navigation changes only the pending selection. It never interrupts
// the currently playing song, including when the selector is an overlay on top
// of background playback.
function musicBrowseSong(direction: number, now: number): void {
    const count: number = musicSongCount();
    if (count <= 0 || direction === 0) return;

    musicClampSelection();
    musicSelectedIndex = (musicSelectedIndex + (direction < 0 ? -1 : 1) + count) % count;
    musicFinishedOverlayActive = false;
    musicSelectorBlinkVisible = true;
    musicSelectorNextBlinkAt = (now + MUSIC_SELECTOR_BLINK_MS) >>> 0;
    musicVolumeOverlayActive = false;
    musicErrorOverlayActive = false;
    musicLastRenderAt = 0;
}

// Tap A/B in the visualizer is an immediate previous/next track command.
function musicPlayRelative(direction: number, now: number): void {
    const count: number = musicSongCount();
    if (count <= 0 || musicState !== MUSIC_PLAYING || direction === 0) return;

    const base: number = musicSongIndex >= 0 ? musicSongIndex : musicSelectedIndex;
    const target: number = (base + (direction < 0 ? -1 : 1) + count) % count;
    musicSelectedIndex = target;
    musicSongIndex = target;
    musicFinishedOverlayActive = false;
    musicBeginSong(now);
}

// Long A+B in the selector confirms the pending selection.
// - Playing: switch immediately, unless it is already the playing song.
// - Paused: same song resumes at its saved position; a different song is
//   prepared at position zero and remains paused.
// - Stopped/finished: start the selected song immediately.
function musicConfirmSelection(now: number): void {
    const count: number = musicSongCount();
    if (count <= 0) return;

    musicClampSelection();
    const target: number = musicSelectedIndex;
    if (!musicSongIsAvailable(target)) {
        musicShowError(now, MUSIC_EMPTY_ERROR_MS);
        return;
    }

    musicVolumeOverlayActive = false;
    musicErrorOverlayActive = false;
    musicFinishedOverlayActive = false;

    if (musicState === MUSIC_PLAYING) {
        if (target === musicSongIndex) {
            musicDisplayMode = MUSIC_DISPLAY_VISUALIZER;
            musicLastRenderAt = 0;
            return;
        }
        musicSongIndex = target;
        musicBeginSong(now);
        return;
    }

    if (musicState === MUSIC_PAUSED) {
        if (target === musicSongIndex) {
            musicResumePlayback(now);
            return;
        }

        // Selecting a different song while paused loads its first event but
        // deliberately does not start audio until the user resumes.
        musicStopAudio();
        musicResetReader();
        musicSongEndMs = 0;
        musicSongIndex = target;
        if (musicPrepareSong()) {
            musicPositionOffsetMs = 0;
            musicTimelineStartedAt = now;
            musicState = MUSIC_PAUSED;
            musicDisplayMode = MUSIC_DISPLAY_SELECTOR;
        } else {
            musicState = MUSIC_STOPPED;
            musicDisplayMode = MUSIC_DISPLAY_SELECTOR;
            musicShowError(now, MUSIC_PARSE_ERROR_MS);
        }
        musicLastRenderAt = 0;
        return;
    }

    // Stopped or naturally finished: confirmation starts from the beginning.
    musicSongIndex = target;
    musicBeginSong(now);
}

function musicHandleTap(direction: number, now: number): void {
    if (musicDisplayMode === MUSIC_DISPLAY_SELECTOR) {
        musicBrowseSong(direction, now);
    } else if (musicState === MUSIC_PLAYING) {
        musicPlayRelative(direction, now);
    } else {
        // Defensive fallback: selector is the normal display for paused/stopped.
        musicBrowseSong(direction, now);
    }
}

// Return a small increment for a short hold and progressively larger increments
// for a sustained hold. `heldMs` comes from wrap-safe runningTime subtraction.
function musicVolumeStepForHold(heldMs: number): number {
    if (!musicIsFinite(heldMs) || heldMs < 0) return MUSIC_VOLUME_STEP_FINE;
    if (heldMs >= MUSIC_VOLUME_FAST_AFTER_MS) return MUSIC_VOLUME_STEP_FAST;
    if (heldMs >= MUSIC_VOLUME_MEDIUM_AFTER_MS) return MUSIC_VOLUME_STEP_MEDIUM;
    return MUSIC_VOLUME_STEP_FINE;
}

function musicChangeVolume(amount: number, now: number): void {
    if (!musicIsFinite(amount)) return;
    const previousLevel: number = musicMasterVolume;
    musicMasterVolume = musicClamp(
        Math.round(musicMasterVolume + amount),
        MUSIC_MIN_VOLUME,
        MUSIC_MAX_VOLUME
    );

    if (musicMasterVolume !== previousLevel) {
        musicStartVolumeRamp(now);
    }

    // Keep the on-screen meter visible while a key is held, including at limits.
    musicVolumeOverlayActive = true;
    musicVolumeOverlayAt = now;
    musicLastRenderAt = 0;
}

// ---------------------------------------------------------------------------
// 8. LED DRAWING PRIMITIVES — FIXED FRAMEBUFFER + DIRTY PIXEL UPDATES
// ---------------------------------------------------------------------------

function musicBeginRenderFrame(): void {
    for (let index = 0; index < 25; index++) {
        musicRenderFrame[index] = 0;
    }
}

function musicSetRenderPixel(x: number, y: number, brightness: number): void {
    // Keep the framebuffer boundary defensive: fractional/NaN coordinates
    // must never create non-index array properties, and NaN brightness must
    // never leak into the hardware LED API. Normal renderers already pass
    // integer coordinates and finite brightness values.
    if (
        !musicIsFinite(x) || !musicIsFinite(y) ||
        x !== Math.floor(x) || y !== Math.floor(y) ||
        x < 0 || x > 4 || y < 0 || y > 4
    ) {
        return;
    }
    const index: number = y * 5 + x;
    const safeBrightness: number = musicIsFinite(brightness) ? brightness : 0;
    musicRenderFrame[index] = musicClamp(Math.floor(safeBrightness), 0, 255);
}

function musicPresentRenderFrame(): void {
    for (let index = 0; index < 25; index++) {
        const brightness: number = musicRenderFrame[index];
        if (brightness !== musicPresentedFrame[index]) {
            led.plotBrightness(index % 5, Math.floor(index / 5), brightness);
            musicPresentedFrame[index] = brightness;
        }
    }
}

function musicInvalidateRenderCache(): void {
    for (let index = 0; index < 25; index++) {
        musicPresentedFrame[index] = -1;
    }
}

function musicDrawPattern(pattern: string, brightness: number): void {
    musicBeginRenderFrame();
    for (let index = 0; index < 25; index++) {
        if (pattern.charAt(index) === "1") {
            musicRenderFrame[index] = brightness;
        }
    }
    musicPresentRenderFrame();
}

function musicRenderLibrary(): void {
    musicBeginRenderFrame();
    const count: number = musicSongCount();
    if (count <= 0) {
        musicPresentRenderFrame();
        return;
    }

    musicClampSelection();
    for (let index = 0; index < count; index++) {
        let brightness: number;
        if (index === musicSelectedIndex) {
            brightness = musicSelectorBlinkVisible ? 255 : 0;
        } else if (musicState === MUSIC_PLAYING && index === musicSongIndex) {
            // A steady dim marker identifies the background-playing song while
            // a different song is being browsed.
            brightness = 92;
        } else {
            brightness = MUSIC_LIBRARY_IDLE_BRIGHTNESS;
        }

        if (brightness > 0) {
            musicSetRenderPixel(index % 5, Math.floor(index / 5), brightness);
        }
    }
    musicPresentRenderFrame();
}

function musicUpdateSelectorBlink(now: number): void {
    if (!musicDeadlineReached(now, musicSelectorNextBlinkAt)) return;

    // Preserve the intended blink phase after a late render. Advancing from
    // `now` would make every delayed frame permanently shift the animation.
    // Count all elapsed deadlines and apply their parity in one bounded step.
    const elapsed: number = musicElapsed(now, musicSelectorNextBlinkAt);
    const intervals: number = Math.floor(elapsed / MUSIC_SELECTOR_BLINK_MS) + 1;
    if ((intervals % 2) === 1) {
        musicSelectorBlinkVisible = !musicSelectorBlinkVisible;
    }
    musicSelectorNextBlinkAt = (
        musicSelectorNextBlinkAt + intervals * MUSIC_SELECTOR_BLINK_MS
    ) >>> 0;
}

function musicRenderFinished(): void {
    musicDrawPattern(MUSIC_BITMAP_FINISHED, 220);
}

function musicRenderError(): void {
    musicDrawPattern(MUSIC_BITMAP_EMPTY, 255);
}

function musicRenderVolume(): void {
    musicBeginRenderFrame();

    if (musicMasterVolume <= MUSIC_MIN_VOLUME) {
        // A clear X distinguishes an intentional mute from an empty render.
        for (let index = 0; index < 25; index++) {
            if (MUSIC_BITMAP_MUTED.charAt(index) === "1") {
                musicSetRenderPixel(index % 5, Math.floor(index / 5), 210);
            }
        }
    } else {
        // A full-resolution 25-pixel meter. Fill bottom row first, then rise
        // through the matrix; even a low nonzero level lights one LED.
        const litPixels: number = Math.ceil(musicMasterVolume * 25 / MUSIC_MAX_VOLUME);
        for (let index = 0; index < litPixels; index++) {
            const x: number = index % 5;
            const y: number = 4 - Math.floor(index / 5);
            musicSetRenderPixel(x, y, 230);
        }
    }

    musicPresentRenderFrame();
}


// ---------------------------------------------------------------------------
// 9. INPUT MANAGER — CONTEXT-AWARE SHORT/LONG GESTURES
// ---------------------------------------------------------------------------

function musicStartChord(now: number): void {
    musicInputMode = MUSIC_INPUT_CHORD;
    musicInputStartedAt = now;
    musicChordLongHandled = false;
    musicInputVolumeHold = false;
    musicChordStartedInSelector = musicDisplayMode === MUSIC_DISPLAY_SELECTOR;
}

function musicEnterSelector(now: number): void {
    // Start browsing from the currently sounding song, not a stale cursor.
    if (musicState === MUSIC_PLAYING && musicSongIndex >= 0) {
        musicSelectedIndex = musicSongIndex;
    } else if (musicSongCount() > 0 && musicSongIndex >= 0) {
        musicSelectedIndex = musicSongIndex;
    }
    musicClampSelection();
    musicDisplayMode = MUSIC_DISPLAY_SELECTOR;
    musicSelectorBlinkVisible = true;
    musicSelectorNextBlinkAt = (now + MUSIC_SELECTOR_BLINK_MS) >>> 0;
    musicVolumeOverlayActive = false;
    musicLastRenderAt = 0;
}

function musicHandleChordShort(now: number): void {
    if (musicChordStartedInSelector) {
        // Short A+B in the selector remains the OS exit gesture.
        musicInvokeExitHandler();
    } else {
        // Short A+B from the playback visualizer only changes the display.
        // The playback scheduler, song position, and active voices keep running.
        musicEnterSelector(now);
    }
}

function musicHandleChordLong(now: number): void {
    if (musicChordStartedInSelector) {
        musicConfirmSelection(now);
    } else if (musicState === MUSIC_PLAYING) {
        musicPausePlayback(now);
    } else if (musicState === MUSIC_PAUSED) {
        musicResumePlayback(now);
    } else {
        // A visualizer should normally only be shown while playing. If state
        // changed before the chord completed, safely confirm from the selector.
        musicEnterSelector(now);
        musicConfirmSelection(now);
    }
}

function musicHandleInput(now: number): void {
    if (!musicAppActive) return;

    const aPressed: boolean = input.buttonIsPressed(Button.A);
    const bPressed: boolean = input.buttonIsPressed(Button.B);

    // Ignore the OS-entry A+B chord until both physical buttons are released.
    if (musicInputRequireRelease) {
        if (!aPressed && !bPressed) musicInputRequireRelease = false;
        return;
    }

    if (musicInputMode === MUSIC_INPUT_IDLE) {
        if (aPressed && bPressed) {
            musicStartChord(now);
        } else if (aPressed) {
            musicInputMode = MUSIC_INPUT_SINGLE_A;
            musicInputStartedAt = now;
            musicInputVolumeHold = false;
        } else if (bPressed) {
            musicInputMode = MUSIC_INPUT_SINGLE_B;
            musicInputStartedAt = now;
            musicInputVolumeHold = false;
        }
        return;
    }

    if (musicInputMode === MUSIC_INPUT_CHORD) {
        if (aPressed && bPressed) {
            if (!musicChordLongHandled &&
                musicElapsed(now, musicInputStartedAt) >= MUSIC_CHORD_LONG_MS) {
                musicChordLongHandled = true;
                musicHandleChordLong(now);
            }
            return;
        }

        if (!musicChordLongHandled) {
            musicHandleChordShort(now);
        }

        // Do not reinterpret the other half of a chord as a single-button tap.
        musicInputMode = MUSIC_INPUT_IDLE;
        musicChordLongHandled = false;
        musicInputRequireRelease = true;
        return;
    }

    if (musicInputMode === MUSIC_INPUT_SINGLE_A) {
        // A+B has priority only before A has become a volume-hold gesture.
        if (aPressed && bPressed && !musicInputVolumeHold) {
            musicStartChord(now);
            return;
        }

        if (!aPressed) {
            if (!musicInputVolumeHold) musicHandleTap(-1, now);
            musicInputMode = MUSIC_INPUT_IDLE;
            musicInputVolumeHold = false;
            return;
        }

        if (!musicInputVolumeHold &&
            musicElapsed(now, musicInputStartedAt) >= MUSIC_BUTTON_HOLD_MS) {
            musicInputVolumeHold = true;
            musicInputNextVolumeAt = now;
        }
        if (musicInputVolumeHold && musicDeadlineReached(now, musicInputNextVolumeAt)) {
            musicChangeVolume(-musicVolumeStepForHold(musicElapsed(now, musicInputStartedAt)), now);
            musicInputNextVolumeAt = (now + MUSIC_VOLUME_REPEAT_MS) >>> 0;
        }
        return;
    }

    if (musicInputMode === MUSIC_INPUT_SINGLE_B) {
        if (aPressed && bPressed && !musicInputVolumeHold) {
            musicStartChord(now);
            return;
        }

        if (!bPressed) {
            if (!musicInputVolumeHold) musicHandleTap(1, now);
            musicInputMode = MUSIC_INPUT_IDLE;
            musicInputVolumeHold = false;
            return;
        }

        if (!musicInputVolumeHold &&
            musicElapsed(now, musicInputStartedAt) >= MUSIC_BUTTON_HOLD_MS) {
            musicInputVolumeHold = true;
            musicInputNextVolumeAt = now;
        }
        if (musicInputVolumeHold && musicDeadlineReached(now, musicInputNextVolumeAt)) {
            musicChangeVolume(musicVolumeStepForHold(musicElapsed(now, musicInputStartedAt)), now);
            musicInputNextVolumeAt = (now + MUSIC_VOLUME_REPEAT_MS) >>> 0;
        }
    }
}

// ---------------------------------------------------------------------------
// 10. FIVE-BAND HARMONIC VISUALIZER — TIME-STABLE RENDERING
// ---------------------------------------------------------------------------

// Add one frequency component to the reusable target envelope. This is an
// estimate based on the selected oscillator's harmonics, not an FFT or a
// measurement of physical speaker output.
function musicSpectrumAccumulate(frequency: number, strength: number): void {
    if (frequency < MUSIC_MIN_NOTE_FREQUENCY ||
        frequency > MUSIC_MAX_NOTE_FREQUENCY || strength <= 0) {
        return;
    }

    if (frequency < MUSIC_SPECTRUM_BASS_MAX_HZ) {
        musicSpectrumTarget[0] += strength;
    } else if (frequency < MUSIC_SPECTRUM_LOW_MID_MAX_HZ) {
        musicSpectrumTarget[1] += strength;
    } else if (frequency < MUSIC_SPECTRUM_MID_MAX_HZ) {
        musicSpectrumTarget[2] += strength;
    } else if (frequency < MUSIC_SPECTRUM_HIGH_MID_MAX_HZ) {
        musicSpectrumTarget[3] += strength;
    } else {
        musicSpectrumTarget[4] += strength;
    }
}

function musicSpectrumAddNote(pitch: number, velocity: number, volumeScale: number): void {
    const frequency: number = musicFrequencyForPitch(pitch);
    const strength: number = velocity * volumeScale;

    if (MUSIC_AUDIO_TONE_SHAPE === MUSIC_TONE_SHAPE_SINE) {
        musicSpectrumAccumulate(frequency, strength);
    } else if (MUSIC_AUDIO_TONE_SHAPE === MUSIC_TONE_SHAPE_TRIANGLE) {
        // Triangle: odd harmonics fall approximately as 1/n².
        musicSpectrumAccumulate(frequency, strength);
        musicSpectrumAccumulate(frequency * 3, strength / 9);
        musicSpectrumAccumulate(frequency * 5, strength / 25);
        musicSpectrumAccumulate(frequency * 7, strength / 49);
    } else if (MUSIC_AUDIO_TONE_SHAPE === MUSIC_TONE_SHAPE_SQUARE) {
        // Square: odd harmonics fall approximately as 1/n.
        musicSpectrumAccumulate(frequency, strength);
        musicSpectrumAccumulate(frequency * 3, strength / 3);
        musicSpectrumAccumulate(frequency * 5, strength / 5);
        musicSpectrumAccumulate(frequency * 7, strength / 7);
    } else {
        // Sawtooth: both even and odd harmonics are present.
        musicSpectrumAccumulate(frequency, strength);
        musicSpectrumAccumulate(frequency * 2, strength / 2);
        musicSpectrumAccumulate(frequency * 3, strength / 3);
        musicSpectrumAccumulate(frequency * 4, strength / 4);
        musicSpectrumAccumulate(frequency * 5, strength / 5);
    }
}

function musicSpectrumRecordNote(pitch: number, velocity: number, now: number): void {
    // Browsing the selector intentionally hides the visualizer; do not queue
    // stale attacks that would appear later when the user changes the view.
    if (musicDisplayMode !== MUSIC_DISPLAY_VISUALIZER) return;

    musicSpectrumTarget[0] = 0;
    musicSpectrumTarget[1] = 0;
    musicSpectrumTarget[2] = 0;
    musicSpectrumTarget[3] = 0;
    musicSpectrumTarget[4] = 0;
    musicSpectrumAddNote(pitch, velocity, musicVolumeCurrentGainPermille / MUSIC_AUDIO_GAIN_PERMILLE);

    for (let band = 0; band < 5; band++) {
        let previous: number = musicSpectrumImpulse[band];
        if (previous > 0) {
            const age: number = musicElapsed(now, musicSpectrumImpulseAt[band]);
            previous *= Math.pow(MUSIC_SPECTRUM_DECAY, age / MUSIC_RENDER_INTERVAL_MS);
        }
        if (previous < MUSIC_SPECTRUM_MIN_LEVEL) previous = 0;

        // Keep the strongest recent attack in each band. This avoids both
        // losing short notes and summing repeated events into runaway levels.
        if (musicSpectrumTarget[band] > previous) {
            previous = musicSpectrumTarget[band];
        }
        musicSpectrumImpulse[band] = previous;
        musicSpectrumImpulseAt[band] = now;
    }
}

function musicSpectrumAddRecentAttacks(now: number): void {
    for (let band = 0; band < 5; band++) {
        let impulse: number = musicSpectrumImpulse[band];
        if (impulse <= 0) continue;

        const age: number = musicElapsed(now, musicSpectrumImpulseAt[band]);
        impulse *= Math.pow(MUSIC_SPECTRUM_DECAY, age / MUSIC_RENDER_INTERVAL_MS);
        if (impulse < MUSIC_SPECTRUM_MIN_LEVEL) {
            musicSpectrumImpulse[band] = 0;
            continue;
        }

        musicSpectrumImpulse[band] = impulse;
        musicSpectrumImpulseAt[band] = now;
        // This is an event-time impulse, not a sustained target. It is applied
        // to the display level after the regular smoother has advanced to now.
        if (impulse > musicSpectrumLevel[band]) {
            musicSpectrumLevel[band] = impulse;
        }
    }
}

function musicSpectrumSmooth(now: number): void {
    const elapsed: number = musicSpectrumClockStarted
        ? musicElapsed(now, musicSpectrumLastUpdateAt)
        : MUSIC_RENDER_INTERVAL_MS;
    musicSpectrumLastUpdateAt = now;
    musicSpectrumClockStarted = true;

    // Exponential smoothing normalised to elapsed time. Splitting one 110 ms
    // pause into two 55 ms frames now produces the same decay/attack result.
    const intervalScale: number = elapsed / MUSIC_RENDER_INTERVAL_MS;
    const attackAmount: number = 1 - Math.pow(
        1 - MUSIC_SPECTRUM_ATTACK,
        intervalScale
    );
    const decayAmount: number = Math.pow(
        MUSIC_SPECTRUM_DECAY,
        intervalScale
    );

    for (let band = 0; band < 5; band++) {
        const current: number = musicSpectrumLevel[band];
        const target: number = musicSpectrumTarget[band];
        if (target > current) {
            musicSpectrumLevel[band] = current + (target - current) * attackAmount;
        } else {
            musicSpectrumLevel[band] = target + (current - target) * decayAmount;
        }
    }
}

function musicSpectrumHeight(level: number): number {
    // Square-root scaling makes upper harmonics visible on the five-pixel display.
    const normalized: number = Math.sqrt(
        Math.max(0, level) / MUSIC_SPECTRUM_REFERENCE_VELOCITY
    );
    return musicClamp(Math.ceil(normalized * 5), 0, 5);
}

function musicRenderVisualizer(now: number): void {
    const position: number = musicGetPositionMs(now);
    const volumeScale: number = musicVolumeCurrentGainPermille / MUSIC_AUDIO_GAIN_PERMILLE;

    // Rebuild the target spectrum from the single active tone each frame.
    musicSpectrumTarget[0] = 0;
    musicSpectrumTarget[1] = 0;
    musicSpectrumTarget[2] = 0;
    musicSpectrumTarget[3] = 0;
    musicSpectrumTarget[4] = 0;

    for (let voice = 0; voice < MUSIC_AUDIO_ACTIVE_VOICES; voice++) {
        if (!musicVoiceActive[voice] || musicVoiceEndMs[voice] <= position) {
            continue;
        }

        musicSpectrumAddNote(
            musicVoicePitch[voice],
            musicVoiceVelocity[voice],
            volumeScale
        );
    }

    // First advance the continuous envelope from the last rendered frame,
    // then layer in any note-on impulses age-decayed from their real event time.
    musicSpectrumSmooth(now);
    musicSpectrumAddRecentAttacks(now);

    let maxLevel: number = Math.max(
        musicSpectrumLevel[0],
        musicSpectrumLevel[1]
    );
    maxLevel = Math.max(maxLevel, musicSpectrumLevel[2]);
    maxLevel = Math.max(maxLevel, musicSpectrumLevel[3]);
    maxLevel = Math.max(maxLevel, musicSpectrumLevel[4]);

    if (maxLevel < MUSIC_SPECTRUM_MIN_LEVEL) {
        musicResetSpectrum();
        musicRenderRest(now);
        return;
    }

    musicBeginRenderFrame();

    // Five vertical columns: bass at the left, treble at the right. The cap is
    // brightest and the lower bar pixels form a softer body. The frame buffer
    // commits only changed pixels, preventing a full-screen clear/flicker.
    for (let x = 0; x < 5; x++) {
        const level: number = musicSpectrumLevel[x];
        const height: number = musicSpectrumHeight(level);

        for (let segment = 0; segment < height; segment++) {
            const y: number = 4 - segment;
            const isCap: boolean = segment === height - 1;
            const bodyBrightness: number = MUSIC_SPECTRUM_MIN_BRIGHTNESS +
                segment * 26 + Math.min(35, Math.floor(level / 8));
            const brightness: number = isCap
                ? MUSIC_SPECTRUM_MAX_BRIGHTNESS
                : musicClamp(bodyBrightness, MUSIC_SPECTRUM_MIN_BRIGHTNESS, 220);
            musicSetRenderPixel(x, y, brightness);
        }
    }

    musicPresentRenderFrame();
}

function musicRenderRest(now: number): void {
    musicBeginRenderFrame();
    const pulse: number = Math.sin(now / 145);
    const brightness: number = Math.floor(65 + (pulse + 1) * 45);
    musicSetRenderPixel(2, 2, brightness);
    musicPresentRenderFrame();
}

// ---------------------------------------------------------------------------
// 11. AUTOMATIC SELECTOR / VISUALIZER DISPLAY MANAGER
// ---------------------------------------------------------------------------

function musicRender(now: number): void {
    if (musicErrorOverlayActive) {
        if (musicElapsed(now, musicErrorOverlayAt) < musicErrorOverlayDuration) {
            musicRenderError();
            return;
        }
        musicErrorOverlayActive = false;
    }

    if (musicVolumeOverlayActive) {
        if (musicElapsed(now, musicVolumeOverlayAt) < MUSIC_VOLUME_OVERLAY_MS) {
            musicRenderVolume();
            return;
        }
        musicVolumeOverlayActive = false;
    }

    if (musicFinishedOverlayActive) {
        if (musicElapsed(now, musicFinishedAt) < MUSIC_FINISHED_DISPLAY_MS) {
            musicRenderFinished();
            return;
        }
        musicFinishedOverlayActive = false;
    }

    if (musicDisplayMode === MUSIC_DISPLAY_VISUALIZER && musicState === MUSIC_PLAYING) {
        musicRenderVisualizer(now);
        return;
    }

    // Selector is also the paused/stopped view. It can coexist with background
    // playback because display state is deliberately independent of audio state.
    musicUpdateSelectorBlink(now);
    musicRenderLibrary();
}

// 12. PUBLIC APP LIFECYCLE
// ---------------------------------------------------------------------------

function musicAppSetExitHandler(handler: () => void): void {
    if (typeof handler === "function") {
        musicAppExitHandler = handler;
        musicAppExitHandlerRegistered = true;
    }
}

// Standalone mode has no registered OS callback, so short A+B does nothing.
// When the OS registers a callback, this function closes Music cleanly first.
function musicInvokeExitHandler(): void {
    if (!musicAppExitHandlerRegistered) return;

    const handler: () => void = musicAppExitHandler;
    musicAppStop();
    handler();
}

function musicAppStop(): void {
    musicAppActive = false;
    musicDisplayMode = MUSIC_DISPLAY_SELECTOR;
    musicInputMode = MUSIC_INPUT_IDLE;
    musicInputRequireRelease = true;

    musicStopAudio();
    musicState = MUSIC_STOPPED;
    musicPositionOffsetMs = 0;
    musicResetReader();
    musicResetSpectrum();
    basic.clearScreen();
    musicInvalidateRenderCache();
}

function musicAppStart(): void {
    musicAppActive = true;
    musicSongIndex = -1;
    musicSelectedIndex = 0;
    musicState = MUSIC_STOPPED;
    musicDisplayMode = MUSIC_DISPLAY_SELECTOR;

    musicStopAudio();
    musicResetReader();
    musicSongEndMs = 0;
    musicPositionOffsetMs = 0;
    musicTimelineStartedAt = 0;

    musicMasterVolume = Math.round(musicClamp(
        musicIsFinite(musicMasterVolume) ? musicMasterVolume : MUSIC_INITIAL_VOLUME,
        MUSIC_MIN_VOLUME,
        MUSIC_MAX_VOLUME
    ));

    // Enable the onboard speaker before registering the one mono mixer source.
    music.setBuiltInSpeakerEnabled(true);
    const toneShapeReady: boolean =
        microbitPolyAudio.setToneShape(MUSIC_AUDIO_TONE_SHAPE) === 0;
    musicAudioReady = toneShapeReady &&
        MUSIC_AUDIO_ACTIVE_VOICES === 1 &&
        microbitPolyAudio.init(MUSIC_AUDIO_VOICE_COUNT) === 0;

    // Pin CODAL's global output master to unity. The app's own volume control is
    // applied only to voice 0 through the extension's per-channel mixer gain.
    music.setVolume(MUSIC_MAX_VOLUME);

    musicInputMode = MUSIC_INPUT_IDLE;
    musicInputVolumeHold = false;
    musicChordLongHandled = false;
    musicInputRequireRelease = true;

    const now: number = input.runningTime();
    musicVolumeCurrentGainPermille = musicVolumeGainForLevel(musicMasterVolume);
    musicVolumeRampFromPermille = musicVolumeCurrentGainPermille;
    musicVolumeRampToPermille = musicVolumeCurrentGainPermille;
    musicVolumeRampStartedAt = now;
    musicAppliedVoiceGainPermille = 0; // Newly initialized mixer channels start muted.
    musicClampSelection();
    musicSelectorBlinkVisible = true;
    musicSelectorNextBlinkAt = (now + MUSIC_SELECTOR_BLINK_MS) >>> 0;

    musicVolumeOverlayActive = false;
    musicErrorOverlayActive = false;
    musicFinishedAt = 0;
    musicLastRenderAt = 0;

    musicResetSpectrum();
    basic.clearScreen();
    musicInvalidateRenderCache();

    if (!musicAudioReady) {
        musicShowError(now, MUSIC_PARSE_ERROR_MS);
    }

    // Install exactly one persistent loop, even after repeated OS app entries.
    if (!musicLoopInstalled) {
        musicLoopInstalled = true;

        basic.forever(function (): void {
            if (musicAppActive) {
                const tickNow: number = input.runningTime();

                musicHandleInput(tickNow);
                musicUpdateVolumeRamp(tickNow);
                musicUpdatePlayback(tickNow);

                if (
                    musicAppActive &&
                    musicElapsed(tickNow, musicLastRenderAt) >= MUSIC_RENDER_INTERVAL_MS
                ) {
                    musicLastRenderAt = tickNow;
                    musicRender(tickNow);
                }

                basic.pause(MUSIC_LOOP_INTERVAL_MS);
            } else {
                basic.pause(MUSIC_IDLE_LOOP_INTERVAL_MS);
            }
        });
    }
}


// ---------------------------------------------------------------------------
// 13. STANDALONE START
// For OS integration, remove this line; let the OS register the exit handler
// and call musicAppStart() when opening Music.
// ---------------------------------------------------------------------------

musicAppStart();
