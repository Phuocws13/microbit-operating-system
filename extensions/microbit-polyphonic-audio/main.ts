/**
 * microbit-polyphonic-audio — MakeCode shim declarations.
 * Native implementation targets the BBC micro:bit V2 CODAL audio mixer.
 */
namespace microbitPolyAudio {
    /**
     * Select the waveform used for notes started after this call.
     * 0 = sine, 1 = triangle, 2 = square, 3 = sawtooth.
     */
    //% shim=microbitPolyAudioNative::setToneShape
    export function setToneShape(shape: number): number {
        return 0;
    }

    /**
     * Initialize exactly voiceCount independent mixer voices.
     * Supported count: 1..12. Returns 0 on success, negative on failure.
     */
    //% shim=microbitPolyAudioNative::init
    export function init(voiceCount: number): number {
        return 0;
    }

    /**
     * Play a note on voice 0..voiceCount-1.
     * frequencyHz: 20..12000, durationMs: 1..60000, velocity: 1..127.
     * Notes receive a short, smooth attack/release envelope in the native layer.
     */
    //% shim=microbitPolyAudioNative::playNote
    export function playNote(voice: number, frequencyHz: number, durationMs: number, velocity: number): number {
        return 0;
    }

    /** Set one voice's gain in thousandths (0..1000). */
    //% shim=microbitPolyAudioNative::setVoiceGain
    export function setVoiceGain(voice: number, gainPermille: number): void {
    }

    /** Stop only the selected voice. */
    //% shim=microbitPolyAudioNative::stopVoice
    export function stopVoice(voice: number): void {
    }

    /** Stop every allocated voice. */
    //% shim=microbitPolyAudioNative::stopAll
    export function stopAll(): void {
    }
}
