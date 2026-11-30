/**
 * Memory-conscious polyphonic audio backend for BBC micro:bit V2 / MakeCode.
 *
 * Creates up to twelve independent SoundEmojiSynthesizer sources.
 * The first built-in MakeCode sound-expression synthesizer already uses
 * DEVICE_ID_SOUND_EMOJI_SYNTHESIZER_0 (3010), so this extension uses a private,
 * unique component-ID range (0x7F00..0x7F0B) rather than colliding with it.
 * Only the configured number of synthesizers and mixer channels are allocated
 * during init(); unused voices consume no synthesizer/channel memory.
 *
 * The active voice count is selected by TypeScript through init(voiceCount).
 * The waveform profile is selected by TypeScript before initialization.
 * Each note receives a short adaptive attack/release envelope to soften edges.
 */
#include "pxt.h"
#include "MicroBit.h"
#include "MicroBitAudio.h"
#include "SoundEmojiSynthesizer.h"
#include "Synthesizer.h"
#include <string.h>
#include <math.h>

using namespace pxt;
using namespace codal;

namespace microbitPolyAudioNative {

static const int POLY_VOICE_CAPACITY = 12;
static const int POLY_SAMPLE_RATE = 44100;

// Private component IDs, separate from the built-in synthesizer (3010),
// the system mixer (3030), and CODAL's dynamic component-ID range (64000+).
// SoundEmojiSynthesizer takes a uint16_t component ID; these are unique within
// this extension and are not additional predefined runtime device constants.
static const uint16_t POLY_VOICE_IDS[POLY_VOICE_CAPACITY] = {
    0x7F00, 0x7F01, 0x7F02, 0x7F03,
    0x7F04, 0x7F05, 0x7F06, 0x7F07,
    0x7F08, 0x7F09, 0x7F0A, 0x7F0B
};

// Fixed pointer tables; only entries [0, activeVoiceCount) are allocated.
static SoundEmojiSynthesizer *polyVoices[POLY_VOICE_CAPACITY] = {
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
};

static MixerChannel *polyChannels[POLY_VOICE_CAPACITY] = {
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
};

static int polyActiveVoiceCount = 0;
static bool polyInitialized = false;
static bool polyInitFailed = false;
static TonePrintFunction polyTonePrint = Synthesizer::TriangleTone;

/**
 * Select a waveform for notes started after the next playNote() call.
 * Existing notes keep the TonePrint pointer already stored in their descriptor.
 */
//%
int setToneShape(int shape) {
#if MICROBIT_CODAL
    switch (shape) {
        case 0:
            polyTonePrint = Synthesizer::SineTone;
            return 0;
        case 1:
            polyTonePrint = Synthesizer::TriangleTone;
            return 0;
        case 2:
            polyTonePrint = Synthesizer::SquareWaveTone;
            return 0;
        case 3:
            polyTonePrint = Synthesizer::SawtoothTone;
            return 0;
        default:
            return -1;
    }
#else
    (void)shape;
    target_panic(PANIC_VARIANT_NOT_SUPPORTED);
    return -2;
#endif
}

/**
 * Smooth note envelope to suppress hard starts and abrupt note endings.
 * ToneEffect::step is updated once per envelope segment by the CODAL renderer.
 * The segment count keeps updates near 4 ms across supported note durations.
 * CODAL places its final callback at the exact note end, so the phase mapping
 * pins that final callback to 1.0 rather than ending the fade early.
 */
static void polySoftEnvelope(SoundEmojiSynthesizer *synth, ToneEffect *context) {
    if (synth == NULL || synth->effect == NULL || context == NULL)
        return;

    const int steps = context->steps;
    if (steps <= 2) {
        // Defensive fallback. The configured player always uses at least
        // eight steps, but avoid a zero/negative phase denominator if reused.
        synth->volume = synth->effect->volume;
        return;
    }

    // CODAL invokes each effect at the start of a generated segment. The
    // final callback is special: it runs at samplesToWrite, after the last
    // audio sample has already been generated. The penultimate callback owns
    // the longer final audio segment (roughly 2x normal), so evaluate the
    // envelope at that segment's midpoint. This lets short notes receive a
    // real release ramp instead of setting volume to zero only after playback.
    float phase;
    if (context->step <= 0) {
        phase = 0.0f;
    } else if (context->step >= steps - 1) {
        phase = 1.0f; // End sentinel: no subsequent samples use this value.
    } else {
        const float segmentMidpoint = context->step == steps - 2
            ? 1.0f
            : 0.5f;
        phase = ((float)context->step + segmentMidpoint) / (float)steps;
    }
    if (phase < 0.0f) phase = 0.0f;
    if (phase > 1.0f) phase = 1.0f;

    float attack = context->parameter[0];
    float release = context->parameter[1];
    const float minimumSegment = 1.0f / (float)steps;
    if (attack < minimumSegment) attack = minimumSegment;
    if (release < minimumSegment) release = minimumSegment;
    if (attack > 0.8f) attack = 0.8f;
    if (release > 0.8f) release = 0.8f;
    // Keep a short sustain interval between attack and release. This matters
    // for notes just above the short-note threshold, where 8 ms + 20 ms is
    // nearly the entire note duration.
    const float combinedEnvelope = attack + release;
    if (combinedEnvelope > 0.9f) {
        const float scale = 0.9f / combinedEnvelope;
        attack *= scale;
        release *= scale;
    }

    float envelope = 1.0f;
    if (phase < attack) {
        float x = phase / attack;
        envelope = x * x * (3.0f - 2.0f * x);
    } else if (phase > (1.0f - release)) {
        float x = (1.0f - phase) / release;
        if (x < 0.0f) x = 0.0f;
        if (x > 1.0f) x = 1.0f;
        envelope = x * x * (3.0f - 2.0f * x);
    }

    synth->volume = synth->effect->volume * envelope;
}

/**
 * Allocate exactly voiceCount synthesizers and mixer channels.
 * Valid range: 1..12. Calling again with the same count is harmless;
 * requesting a different count after initialization is rejected.
 * Twelve is an experimental upper configuration, not a guaranteed real-time
 * performance target; each voice owns audio buffers and mixer state.
 */
//%
int init(int voiceCount) {
#if MICROBIT_CODAL
    if (voiceCount < 1 || voiceCount > POLY_VOICE_CAPACITY)
        return -1;

    if (polyInitialized)
        return voiceCount == polyActiveVoiceCount ? 0 : -5;

    if (polyInitFailed)
        return -2;

    MicroBitAudio::requestActivation();

    for (int i = 0; i < voiceCount; i++) {
        polyVoices[i] = new SoundEmojiSynthesizer(
            POLY_VOICE_IDS[i], POLY_SAMPLE_RATE
        );

        if (polyVoices[i] == NULL) {
            polyInitFailed = true;
            return -3;
        }

        // Return empty buffers while idle. This saves synthesis work, though
        // each constructed source still owns its two CODAL working buffers.
        polyVoices[i]->allowEmptyBuffers(true);
        polyVoices[i]->setSampleRange(1023);
        polyVoices[i]->setOrMask(0);

        polyChannels[i] = uBit.audio.mixer.addChannel(*polyVoices[i]);
        if (polyChannels[i] == NULL) {
            polyInitFailed = true;
            return -4;
        }

        // Muted until the TypeScript mixer normalization assigns a gain.
        polyChannels[i]->setVolume(0.0f);
    }

    polyActiveVoiceCount = voiceCount;
    polyInitialized = true;
    return 0;
#else
    (void)voiceCount;
    target_panic(PANIC_VARIANT_NOT_SUPPORTED);
    return -6;
#endif
}

/**
 * Play a note on one preallocated synthesizer.
 * A small ManagedBuffer is created for each note because CODAL's asynchronous
 * synthesizer retains the note descriptor until playback completes. Keeping
 * that descriptor independent avoids overwriting data still read by audio.
 * This deliberately favors correctness over eliminating a tiny per-note
 * allocation; reusing a descriptor before asynchronous playback releases it
 * could corrupt a note. Song events themselves remain streamed in TypeScript.
 */
//%
int playNote(int voice, int frequencyHz, int durationMs, int velocity) {
#if MICROBIT_CODAL
    if (!polyInitialized)
        return -20;

    if (voice < 0 || voice >= polyActiveVoiceCount)
        return -10;

    if (frequencyHz < 20 || frequencyHz > 12000)
        return -11;

    if (durationMs < 1 || durationMs > 60000)
        return -12;

    if (velocity < 1 || velocity > 127)
        return -13;

    SoundEmojiSynthesizer *synth = polyVoices[voice];
    if (synth == NULL)
        return -14;

    ManagedBuffer sound(sizeof(SoundEffect));
    if (sound.length() < (int)sizeof(SoundEffect))
        return -15;

    memset(&sound[0], 0, sizeof(SoundEffect));

    SoundEffect *effect = (SoundEffect *)&sound[0];
    effect->frequency = (float)frequencyHz;

    // A gentle 1.25-power velocity curve gives softer MIDI notes more nuance
    // without making the response as steep as a square-law curve.
    const float normalizedVelocity = (float)velocity / 127.0f;
    effect->volume = normalizedVelocity * sqrtf(sqrtf(normalizedVelocity));

    effect->duration = (float)durationMs;
    effect->tone.tonePrint = polyTonePrint;
    effect->tone.parameter = NULL;

    for (int i = 0; i < EMOJI_SYNTHESIZER_TONE_EFFECTS; i++) {
        effect->effects[i].effect = NULL;
        effect->effects[i].step = 0;
        effect->effects[i].steps = 1;
        effect->effects[i].parameter[0] = 0.0f;
        effect->effects[i].parameter[1] = 0.0f;
    }

    // Keep the envelope update interval near 4 ms across the full supported
    // note duration. Eight minimum steps give short notes enough points for a
    // soft edge; 15,000 is the exact ceiling for a 60,000 ms note.
    int envelopeSteps = durationMs / 4;
    if (envelopeSteps < 8) envelopeSteps = 8;
    if (envelopeSteps > 15000) envelopeSteps = 15000;

    effect->effects[0].effect = polySoftEnvelope;
    effect->effects[0].steps = envelopeSteps;

    // Very short notes use a compact proportional fade. Longer notes target
    // roughly 8 ms attack and 20 ms release; the callback clamps each to at
    // least one available envelope segment.
    effect->effects[0].parameter[0] = durationMs <= 30
        ? 0.12f : 8.0f / (float)durationMs;
    effect->effects[0].parameter[1] = durationMs <= 30
        ? 0.22f : 20.0f / (float)durationMs;

    return synth->play(sound);
#else
    (void)voice;
    (void)frequencyHz;
    (void)durationMs;
    (void)velocity;
    target_panic(PANIC_VARIANT_NOT_SUPPORTED);
    return -16;
#endif
}

/** Set one mixer's channel gain (0..1000 permille). */
//%
void setVoiceGain(int voice, int gainPermille) {
#if MICROBIT_CODAL
    if (voice < 0 || voice >= polyActiveVoiceCount || polyChannels[voice] == NULL)
        return;

    if (gainPermille < 0)
        gainPermille = 0;
    if (gainPermille > 1000)
        gainPermille = 1000;

    polyChannels[voice]->setVolume((float)gainPermille * 1023.0f / 1000.0f);
#else
    (void)voice;
    (void)gainPermille;
#endif
}

/** Stop one selected voice without disturbing the other notes. */
//%
void stopVoice(int voice) {
#if MICROBIT_CODAL
    if (voice < 0 || voice >= polyActiveVoiceCount)
        return;

    if (polyVoices[voice] != NULL)
        polyVoices[voice]->stop();
#else
    (void)voice;
    target_panic(PANIC_VARIANT_NOT_SUPPORTED);
#endif
}

/** Stop all currently allocated note voices. */
//%
void stopAll() {
#if MICROBIT_CODAL
    for (int i = 0; i < polyActiveVoiceCount; i++) {
        if (polyVoices[i] != NULL)
            polyVoices[i]->stop();
    }
#endif
}

} // namespace microbitPolyAudioNative
