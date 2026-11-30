#!/usr/bin/env python3
"""MIDI -> complete MakeCode music.ts library converter for Smart Chord Player V3.10.0

Requirements: Python 3.9+, mido
Install:      py -m pip install mido

Run by dragging MIDI files onto this script, using a file picker, or:
  py tools/midi_to_microbit_binary.py --chords melody song.mid another.mid

The output is one complete .txt source file for the separate `music.ts` file.
It contains the MusicSong interface, every static hex Buffer declaration, and
the complete musicSongs array. Convert several MIDI files in one run to create
one paste-ready library containing all successfully converted songs.

Binary format:
  Header: 4D 42 | version=1 | eventCount UInt16LE | durationTicks UInt32LE
  Event:  delta-start VLQ | duration VLQ | pitch u8 | velocity u8
  Tick resolution: 5 ms. Track/channel metadata is omitted from playback.
"""
from __future__ import annotations
import argparse
import json
import math
import re
import sys
import zlib
from collections import defaultdict, deque
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Deque, Dict, List, Optional, Sequence, Tuple

try:
    import mido
except ImportError:
    print("Missing dependency: mido")
    print("Install with: py -m pip install mido")
    raise SystemExit(1)

TICK_MS = 5
# The app streams events and does not allocate per-event runtime objects.
# 8192 supports larger arrangements while keeping a deliberate upper bound.
VERSION = "3.10.0"
MAX_EVENTS = 8192
MAX_LIBRARY_SONGS = 25
MAX_SONG_MS = 3_600_000
MAX_NOTE_MS = 60_000
MAGIC = bytes((0x4D, 0x42, 1))
DEFAULT_TEMPO = 500_000

class ConversionError(Exception):
    pass

@dataclass(frozen=True)
class TempoSegment:
    tick: int
    elapsed_us: Fraction
    tempo: int

@dataclass(frozen=True)
class Note:
    start_tick: int
    end_tick: int
    pitch: int
    velocity: int
    channel: int
    track: int


def round_half_up(value: float) -> int:
    """Round a non-negative floating-point value using half-up semantics."""
    return int(math.floor(value + 0.5))


def round_fraction_half_up(value: Fraction) -> int:
    """Round an exact non-negative Fraction without losing timing precision."""
    if value < 0:
        raise ValueError("Timing values must be non-negative.")
    return (2 * value.numerator + value.denominator) // (2 * value.denominator)


def encode_vlq(value: int) -> bytes:
    if value < 0 or value > 0x1FFFFF:
        raise ConversionError(f"Time value {value} is outside the binary encoder's three-byte VLQ range.")
    groups = [value & 0x7F]
    value >>= 7
    while value:
        groups.append((value & 0x7F) | 0x80)
        value >>= 7
    return bytes(reversed(groups))


def choose_files() -> List[Path]:
    try:
        import tkinter as tk
        from tkinter import filedialog
        root = tk.Tk()
        root.withdraw()
        root.update()
        chosen = filedialog.askopenfilenames(
            title=f"Select MIDI files for Smart Chord Player V{VERSION}",
            filetypes=[("MIDI files", "*.mid *.midi"), ("All files", "*.*")],
        )
        root.destroy()
        return [Path(item) for item in chosen]
    except Exception as exc:
        print(f"File picker unavailable ({exc}).")
        raw = input("Enter MIDI paths separated by |: ").strip()
        return [Path(part.strip().strip('"')) for part in raw.split("|") if part.strip()]


def tempo_map(mid: mido.MidiFile) -> Tuple[List[TempoSegment], List[int], List[str], int]:
    if mid.ticks_per_beat <= 0:
        raise ConversionError("SMPTE timing is not supported. Export the MIDI using PPQN timing.")

    tempo_events: List[Tuple[int, int, int, int]] = []
    max_track_tick = 0
    warnings: List[str] = []
    for track_index, track in enumerate(mid.tracks):
        tick = 0
        for message_index, msg in enumerate(track):
            tick += int(msg.time)
            if msg.type == "set_tempo":
                if int(msg.tempo) <= 0:
                    raise ConversionError(f"Invalid tempo in track {track_index + 1}.")
                tempo_events.append((tick, track_index, message_index, int(msg.tempo)))
        max_track_tick = max(max_track_tick, tick)

    tempo_events.sort(key=lambda item: (item[0], item[1], item[2]))
    segments = [TempoSegment(0, 0, DEFAULT_TEMPO)]
    current_tick = 0
    current_us = Fraction(0, 1)
    current_tempo = DEFAULT_TEMPO
    i = 0

    while i < len(tempo_events):
        tick = tempo_events[i][0]
        same_tick = []
        while i < len(tempo_events) and tempo_events[i][0] == tick:
            same_tick.append(tempo_events[i])
            i += 1
        current_us += Fraction(
            (tick - current_tick) * current_tempo,
            mid.ticks_per_beat,
        )
        current_tick = tick
        if len({event[3] for event in same_tick}) > 1:
            warnings.append(
                f"Conflicting tempo events at tick {tick}; the final event in deterministic track order was used."
            )
        current_tempo = same_tick[-1][3]
        segment = TempoSegment(current_tick, current_us, current_tempo)
        if segments[-1].tick == current_tick:
            segments[-1] = segment
        else:
            segments.append(segment)

    return segments, [segment.tick for segment in segments], warnings, max_track_tick


def tick_to_ms(tick: int, segments: Sequence[TempoSegment], starts: Sequence[int], ppqn: int) -> int:
    lo, hi = 0, len(starts)
    while lo < hi:
        mid = (lo + hi) // 2
        if starts[mid] <= tick:
            lo = mid + 1
        else:
            hi = mid
    seg = segments[max(0, lo - 1)]
    # Keep the entire tempo map rational until final millisecond quantization.
    # Flooring every tempo segment separately can accumulate measurable drift
    # in files with many tempo changes or unusual PPQN values.
    elapsed_us = seg.elapsed_us + Fraction((tick - seg.tick) * seg.tempo, ppqn)
    return round_fraction_half_up(elapsed_us / 1000)


def extract_notes(
    tracks: Sequence[mido.MidiTrack],
    ticks_per_beat: int = 480,
) -> Tuple[List[Note], List[str]]:
    """Pair note events on one absolute MIDI timeline and repair dangling notes.

    Notes are paired FIFO by MIDI channel and pitch. Type-1 files may place
    channel messages in different tracks, so pairing is global; overlapping
    same-pitch notes are reported because MIDI note-off messages have no
    per-note identifier. Channel-mode CC 120/123 messages close every active
    note on that channel. Missing final note-offs are estimated from completed
    same-pitch durations first, then the track/channel median, then one beat.
    """
    timeline: List[Tuple[int, int, int, mido.Message]] = []
    warnings: List[str] = []
    sustain_tracks: set = set()
    program_tracks: set = set()
    pitch_bend_tracks: set = set()
    aftertouch_tracks: set = set()
    common_controller_tracks: Dict[Tuple[int, int, int], int] = defaultdict(int)
    drum_channels: set = set()
    channel_mode_counts: Dict[Tuple[int, int, int], int] = defaultdict(int)
    max_track_tick = 0

    for track_index, track in enumerate(tracks, start=1):
        tick = 0
        for message_index, msg in enumerate(track):
            tick += int(msg.time)
            channel = int(getattr(msg, "channel", 0))
            if msg.type in ("note_on", "note_off"):
                timeline.append((tick, track_index, message_index, msg))
                if msg.type == "note_on" and int(getattr(msg, "velocity", 0)) > 0 and channel == 9:
                    drum_channels.add((track_index, channel + 1))
            elif msg.type == "control_change":
                controller = int(msg.control)
                if controller in (120, 123):
                    timeline.append((tick, track_index, message_index, msg))
                    channel_mode_counts[(track_index, channel + 1, controller)] += 1
                elif controller == 64:
                    sustain_tracks.add((track_index, channel + 1))
                elif controller in (1, 7, 10, 11, 91, 93):
                    common_controller_tracks[(track_index, channel + 1, controller)] += 1
            elif msg.type == "program_change":
                program_tracks.add((track_index, channel + 1))
            elif msg.type == "pitchwheel":
                pitch_bend_tracks.add((track_index, channel + 1))
            elif msg.type in ("aftertouch", "polytouch"):
                aftertouch_tracks.add((track_index, channel + 1))
        max_track_tick = max(max_track_tick, tick)

    timeline.sort(key=lambda item: (item[0], item[1], item[2]))
    active: Dict[Tuple[int, int], Deque[Tuple[int, int, int]]] = defaultdict(deque)
    notes: List[Note] = []
    repeated = set()
    orphan_offs: Dict[int, int] = defaultdict(int)
    completed_durations: Dict[Tuple[int, int], List[int]] = defaultdict(list)
    completed_pitch_durations: Dict[Tuple[int, int, int], List[int]] = defaultdict(list)

    def close_active_note(
        key: Tuple[int, int], tick: int
    ) -> None:
        start_tick, velocity, start_track = active[key].popleft()
        end_tick = max(start_tick + 1, tick)
        duration = end_tick - start_tick
        channel, pitch = key
        completed_durations[(start_track, channel)].append(duration)
        completed_pitch_durations[(start_track, channel, pitch)].append(duration)
        notes.append(Note(start_tick, end_tick, pitch, velocity, channel + 1, start_track))

    for tick, track_number, _message_index, msg in timeline:
        channel = int(getattr(msg, "channel", 0))
        if msg.type == "control_change" and int(msg.control) in (120, 123):
            # All Sound Off and All Notes Off are channel-wide release events.
            # Stable key order keeps output deterministic across Python runs.
            for key in sorted(key for key in active if key[0] == channel and active[key]):
                while active[key]:
                    close_active_note(key, tick)
            continue

        pitch = int(msg.note)
        key = (channel, pitch)
        is_on = msg.type == "note_on" and int(getattr(msg, "velocity", 0)) > 0
        if is_on:
            if active[key]:
                repeated.add(key)
            active[key].append((tick, int(msg.velocity), track_number))
        else:
            if not active[key]:
                orphan_offs[track_number] += 1
                continue
            close_active_note(key, tick)

    if repeated:
        repeated_text = ", ".join(
            f"channel {channel + 1}/pitch {pitch}" for channel, pitch in sorted(repeated)
        )
        warnings.append(
            "Overlapping identical pitch/channel notes were FIFO-paired across the "
            f"merged track timeline ({repeated_text}); MIDI note-off events do not carry unique note IDs."
        )
    for track_number, count in sorted(orphan_offs.items()):
        warnings.append(f"Track {track_number}: ignored {count} unmatched note-off event(s).")

    for track, channel, controller in sorted(channel_mode_counts):
        label = "All Sound Off" if controller == 120 else "All Notes Off"
        count = channel_mode_counts[(track, channel, controller)]
        warnings.append(
            f"Track {track}/channel {channel}: interpreted {count} MIDI {label} controller event(s) as note releases."
        )
    for track, channel in sorted(sustain_tracks):
        warnings.append(
            f"Track {track}/channel {channel}: sustain-pedal events detected; encoded durations represent key-down time only, not pedal-held release tails."
        )
    for track, channel in sorted(program_tracks):
        warnings.append(
            f"Track {track}/channel {channel}: program changes are ignored; playback uses the app's selected waveform, not the source MIDI instrument patch."
        )
    for track, channel in sorted(pitch_bend_tracks):
        warnings.append(f"Track {track}/channel {channel}: pitch-bend messages are ignored.")
    for track, channel in sorted(aftertouch_tracks):
        warnings.append(f"Track {track}/channel {channel}: channel/polyphonic aftertouch messages are ignored.")
    for track, channel in sorted(drum_channels):
        warnings.append(
            f"Track {track}/channel {channel}: percussion-channel notes are rendered as pitched tones; no drum samples are available."
        )
    controller_names = {1: "modulation", 7: "channel volume", 10: "pan", 11: "expression", 91: "reverb send", 93: "chorus send"}
    for track, channel, controller in sorted(common_controller_tracks):
        label = controller_names[controller]
        warnings.append(
            f"Track {track}/channel {channel}: {label} controller changes are ignored by the single-voice-timbre player."
        )

    unfinished_counts: Dict[Tuple[int, int, int], int] = defaultdict(int)
    for (channel, pitch), queue in active.items():
        for _start_tick, _velocity, start_track in queue:
            unfinished_counts[(start_track, channel, pitch)] += 1
    if unfinished_counts:
        auto_closed: List[Tuple[int, int, int, int, str]] = []
        for (channel, pitch), queue in active.items():
            while queue:
                start_tick, velocity, start_track = queue.popleft()
                pitch_samples = sorted(
                    completed_pitch_durations.get((start_track, channel, pitch), [])
                )
                channel_samples = sorted(completed_durations.get((start_track, channel), []))
                if pitch_samples:
                    samples = pitch_samples
                    estimate_source = "same-pitch median"
                elif channel_samples:
                    samples = channel_samples
                    estimate_source = "track/channel median"
                else:
                    samples = []
                    estimate_source = "one-beat fallback"

                if samples:
                    middle = len(samples) // 2
                    if len(samples) % 2:
                        estimated_duration = samples[middle]
                    else:
                        estimated_duration = max(1, (samples[middle - 1] + samples[middle]) // 2)
                else:
                    estimated_duration = max(1, int(ticks_per_beat))

                estimated_end = start_tick + estimated_duration
                # A note beginning exactly at end-of-track still needs one
                # positive tick to be representable. In that single edge case
                # the encoded song duration is extended by one 5 ms tick.
                end_tick = max(start_tick + 1, min(max_track_tick, estimated_end))
                notes.append(
                    Note(start_tick, end_tick, pitch, velocity, channel + 1, start_track)
                )
                auto_closed.append((start_track, channel, pitch, end_tick - start_tick, estimate_source))

        detail = ", ".join(
            f"track {track}/channel {channel + 1}/pitch {pitch} "
            f"({duration} ticks, {source})"
            for track, channel, pitch, duration, source in sorted(auto_closed)
        )
        warnings.append(
            f"Automatically repaired {len(auto_closed)} note(s) without matching note-off: {detail}. "
            "Release times were estimated using the same-pitch median when available, "
            "otherwise the track/channel median, or one beat when no completed notes existed; "
            "repairs were clamped to end-of-track (except a one-tick minimum for a note starting exactly at end-of-track). "
            "Check or re-export the source MIDI for exact release timing."
        )

    return notes, warnings


def max_polyphony(rows: Sequence[Tuple[int, int, int, int, int, int]]) -> int:
    timeline: List[Tuple[int, int]] = []
    for start, end, _pitch, velocity, _channel, _track in rows:
        if velocity > 0:
            timeline.append((start, 1))
            timeline.append((end, -1))
    timeline.sort(key=lambda item: (item[0], item[1]))
    active = maximum = 0
    for _, delta in timeline:
        active += delta
        maximum = max(maximum, active)
    return maximum


def reduce_to_monophonic(
    rows: Sequence[Tuple[int, int, int, int, int, int]],
    policy: str = "melody",
) -> Tuple[List[Tuple[int, int, int, int, int, int]], dict]:
    """Downmix overlapping MIDI notes to one continuous monophonic line.

    The default `melody` policy follows Sonicblaston62's useful core idea:
    simultaneous notes are represented by one pitch, normally the highest
    active note. Unlike a note-on-only implementation, this uses the complete
    note intervals, so a selected pitch ends at its real note-off, gaps remain
    silent, and newly attacked repeated notes are re-articulated.

    The output intervals are disjoint by construction. Where one selected
    note ends and another source note is still active, the active-note winner
    takes over at that exact boundary. A source note can therefore resume after
    being temporarily masked by a higher-priority note.
    """
    aliases = {"highest": "melody", "top": "melody", "lowest": "bass", "center": "middle"}
    policy = aliases.get(policy, policy)
    valid = {"melody", "bass", "loudest", "middle"}
    if policy not in valid:
        raise ConversionError(
            f"Chord policy must be one of: {', '.join(sorted(valid))}."
        )

    source = [
        tuple(row) for row in rows
        if len(row) == 6 and row[1] > row[0] and 1 <= row[3] <= 127
    ]
    if not source:
        return [], {
            "policy": policy,
            "sourceMaximumSimultaneousNotes": 0,
            "maximumChordSize": 0,
            "chordSlices": 0,
            "unisonSlices": 0,
            "sourceNotesSelected": 0,
            "sourceNotesNotSelected": 0,
            "rearticulations": 0,
        }

    # Assign stable IDs after sorting; the IDs are used only inside this pass.
    source.sort(key=lambda row: (row[0], row[2], row[5], row[4], row[1], -row[3]))
    events: Dict[int, Tuple[List[int], List[int]]] = {}
    for note_id, row in enumerate(source):
        start_list, _ = events.setdefault(row[0], ([], []))
        start_list.append(note_id)
        _start_list, end_list = events.setdefault(row[1], ([], []))
        end_list.append(note_id)

    boundaries = sorted(events)
    active = set()
    selected_source_ids = set()
    output: List[Tuple[int, int, int, int, int, int]] = []
    current: Optional[List[int]] = None
    current_source_id: Optional[int] = None
    chord_slices = 0
    unison_slices = 0
    maximum_chord_size = 0
    rearticulations = 0

    def choose(active_ids: set, starts_here: set) -> int:
        candidates = [source[note_id] for note_id in active_ids]
        if policy == "melody":
            # This matches the reference converter's top-note preference.
            # New attacks win exact pitch ties so repeated notes are audible.
            return max(
                active_ids,
                key=lambda note_id: (
                    source[note_id][2],
                    note_id in starts_here,
                    source[note_id][3],
                    source[note_id][1] - source[note_id][0],
                    -source[note_id][5],
                    -source[note_id][4],
                    -note_id,
                ),
            )
        if policy == "bass":
            return min(
                active_ids,
                key=lambda note_id: (
                    source[note_id][2],
                    -int(note_id in starts_here),
                    -source[note_id][3],
                    source[note_id][5],
                    source[note_id][4],
                    note_id,
                ),
            )
        if policy == "loudest":
            return max(
                active_ids,
                key=lambda note_id: (
                    source[note_id][3],
                    source[note_id][2],
                    note_id in starts_here,
                    source[note_id][1] - source[note_id][0],
                    -source[note_id][5],
                    -note_id,
                ),
            )
        pitches = sorted(row[2] for row in candidates)
        middle_twice = pitches[(len(pitches) - 1) // 2] + pitches[len(pitches) // 2]
        return min(
            active_ids,
            key=lambda note_id: (
                abs(source[note_id][2] * 2 - middle_twice),
                -source[note_id][3],
                note_id not in starts_here,
                -source[note_id][2],
                source[note_id][5],
                note_id,
            ),
        )

    for boundary_index, left in enumerate(boundaries[:-1]):
        starts_list, ends_list = events[left]
        starts_here = set(starts_list)

        # MIDI note intervals are half-open. Release old notes before applying
        # attacks at the same timestamp, so adjacent notes never overlap.
        for note_id in ends_list:
            active.discard(note_id)
        for note_id in starts_list:
            active.add(note_id)

        right = boundaries[boundary_index + 1]
        if right <= left:
            continue

        winner_id: Optional[int] = choose(active, starts_here) if active else None
        if len(active) > 1:
            chord_slices += 1
            maximum_chord_size = max(maximum_chord_size, len(active))
            if len({source[note_id][2] for note_id in active}) < len(active):
                unison_slices += 1

        if winner_id is None:
            if current is not None:
                current[1] = left
                if current[1] > current[0]:
                    output.append(tuple(current))
                current = None
                current_source_id = None
            continue

        selected_source_ids.add(winner_id)
        winner = source[winner_id]
        must_retrigger = (
            current is not None
            and winner_id in starts_here
            and winner[2] == current[2]
        )

        if current is None:
            current = [left, right, winner[2], winner[3], winner[4], winner[5]]
            current_source_id = winner_id
        elif winner[2] != current[2] or must_retrigger:
            current[1] = left
            if current[1] > current[0]:
                output.append(tuple(current))
            current = [left, right, winner[2], winner[3], winner[4], winner[5]]
            current_source_id = winner_id
            if must_retrigger:
                rearticulations += 1
        else:
            # If an identical-pitch duplicate becomes representative as another
            # unison ends, keep one continuous tone rather than creating a false
            # second attack. Track the louder source for diagnostics/velocity.
            current[1] = right
            current[3] = max(current[3], winner[3])
            current_source_id = winner_id

    if current is not None:
        current[1] = boundaries[-1]
        if current[1] > current[0]:
            output.append(tuple(current))

    output.sort(key=lambda row: (row[0], row[5], row[4], row[2], row[1]))
    source_max = max_polyphony(source)
    output_max = max_polyphony(output)
    if output_max > 1:
        raise ConversionError("Internal monophonic reduction error: output notes overlap.")

    return output, {
        "policy": policy,
        "sourceMaximumSimultaneousNotes": source_max,
        "maximumChordSize": maximum_chord_size,
        "chordSlices": chord_slices,
        "unisonSlices": unison_slices,
        "sourceNotesSelected": len(selected_source_ids),
        "sourceNotesNotSelected": max(0, len(source) - len(selected_source_ids)),
        "rearticulations": rearticulations,
    }


def scale_playback_ms(milliseconds: int, tempo_multiplier: float) -> int:
    """Scale duration while retaining exact rational arithmetic.

    A multiplier above 1.0 speeds playback up; below 1.0 slows it down.
    """
    multiplier = Fraction(str(tempo_multiplier))
    if multiplier <= 0:
        raise ConversionError("Tempo multiplier must be greater than zero.")
    return round_fraction_half_up(Fraction(milliseconds, 1) / multiplier)


def encode_song(
    midi: mido.MidiFile,
    chord_policy: str = "melody",
    tempo_multiplier: float = 1.0,
) -> Tuple[bytes, dict, List[str]]:
    """Encode one MIDI as a strictly monophonic, 5 ms event stream."""
    if midi.type == 2:
        raise ConversionError("MIDI format 2 contains independent sequences; export one sequence as format 0 or 1.")
    if not math.isfinite(tempo_multiplier) or not 0.25 <= tempo_multiplier <= 4.0:
        raise ConversionError("Tempo multiplier must be between 0.25 and 4.0.")

    segments, starts, warnings, max_track_tick = tempo_map(midi)
    all_notes, note_warnings = extract_notes(midi.tracks, midi.ticks_per_beat)
    warnings.extend(note_warnings)
    if not all_notes:
        raise ConversionError("No complete MIDI notes were found.")

    rows = []
    for note in all_notes:
        raw_start_ms = tick_to_ms(note.start_tick, segments, starts, midi.ticks_per_beat)
        raw_end_ms = tick_to_ms(note.end_tick, segments, starts, midi.ticks_per_beat)
        start_ms = scale_playback_ms(raw_start_ms, tempo_multiplier)
        end_ms = scale_playback_ms(raw_end_ms, tempo_multiplier)
        start_tick = round_half_up(start_ms / TICK_MS)
        end_tick = round_half_up(end_ms / TICK_MS)
        if end_tick <= start_tick:
            end_tick = start_tick + 1
        duration_ms = (end_tick - start_tick) * TICK_MS
        if duration_ms > MAX_NOTE_MS:
            raise ConversionError(
                f"Track {note.track}, pitch {note.pitch} quantizes to {duration_ms} ms; "
                f"maximum supported note duration is {MAX_NOTE_MS} ms. Increase --tempo-multiplier or shorten the MIDI."
            )
        rows.append((start_tick, end_tick, note.pitch, note.velocity, note.channel, note.track))

    rows.sort(key=lambda row: (row[0], row[5], row[4], row[2], row[1]))
    source_note_count = len(rows)
    rows, chord_report = reduce_to_monophonic(rows, chord_policy)

    if chord_report["sourceMaximumSimultaneousNotes"] > 1:
        warnings.append(
            f"Monophonic chord reduction selected one note at a time using the '{chord_report['policy']}' policy. "
            f"Source peak polyphony was {chord_report['sourceMaximumSimultaneousNotes']} notes; "
            f"the output contains {len(rows)} non-overlapping note events with a maximum of one active tone. "
            f"{chord_report['sourceNotesNotSelected']} source notes were not selected by the active chord policy."
        )
    warnings.append(
        "Monophonic playback preserves MIDI rests and note-off timing. It does not synthesize simultaneous notes; "
        "the selected chord representative is the highest active pitch by default."
        if chord_report["policy"] == "melody" else
        f"Monophonic playback policy '{chord_report['policy']}' selects one active source note at a time and preserves rests."
    )

    raw_total_ms = tick_to_ms(max_track_tick, segments, starts, midi.ticks_per_beat)
    total_duration_ms = scale_playback_ms(raw_total_ms, tempo_multiplier)
    max_event_end = max(row[1] for row in rows) * TICK_MS
    total_duration_ms = max(total_duration_ms, max_event_end)
    if total_duration_ms <= 0 or total_duration_ms > MAX_SONG_MS:
        raise ConversionError(f"Song duration {total_duration_ms} ms is outside the 1-hour limit.")

    total_ticks = max(1, int(math.ceil(total_duration_ms / TICK_MS)))
    if len(rows) > MAX_EVENTS:
        raise ConversionError(
            f"This MIDI creates {len(rows)} monophonic events, above the app's {MAX_EVENTS}-event limit. "
            "Use a simpler MIDI arrangement or split the song into shorter files."
        )

    poly = max_polyphony(rows)
    if poly > 1:
        raise ConversionError("Internal error: monophonic output contains overlapping notes.")

    payload = bytearray(MAGIC)
    payload.extend(len(rows).to_bytes(2, "little"))
    payload.extend(total_ticks.to_bytes(4, "little"))
    last_start = 0
    encoded_rows = []
    for start_tick, end_tick, pitch, velocity, channel, track in rows:
        if start_tick < last_start:
            raise ConversionError("Internal sort error: note events are not ordered.")
        duration_ticks = end_tick - start_tick
        payload.extend(encode_vlq(start_tick - last_start))
        payload.extend(encode_vlq(duration_ticks))
        payload.append(pitch & 0x7F)
        payload.append(velocity & 0x7F)
        encoded_rows.append({
            "startTick": start_tick,
            "durationTicks": duration_ticks,
            "pitch": pitch,
            "velocity": velocity,
            "channel": channel,
            "track": track,
        })
        last_start = start_tick

    encoded_size = len(payload)
    document = {
        "format": "microbit-monophonic-music-v1",
        "converterVersion": VERSION,
        "tickResolutionMs": TICK_MS,
        "durationMs": total_ticks * TICK_MS,
        "eventCount": len(rows),
        "sourceNoteCount": source_note_count,
        "maximumSimultaneousNotes": poly,
        "sourceMaximumSimultaneousNotes": chord_report["sourceMaximumSimultaneousNotes"],
        "voiceCount": 1,
        "chordPolicy": chord_report["policy"],
        "chordMerge": chord_report,
        "tempoMultiplier": tempo_multiplier,
        "eventLimit": MAX_EVENTS,
        "midiType": midi.type,
        "ticksPerBeat": midi.ticks_per_beat,
        "tempoSegments": [
            {"startTick": segment.tick, "microsecondsPerBeat": segment.tempo}
            for segment in segments
        ],
        "binaryBytes": encoded_size,
        "hexCharacters": encoded_size * 2,
        "events": encoded_rows,
        "warnings": warnings,
    }
    return bytes(payload), document, warnings


def midi_display_stem(source: Path) -> str:
    """Return a clean song name even when Windows files have `.mid.mid`."""
    stem = source.stem
    while Path(stem).suffix.lower() in (".mid", ".midi"):
        stem = Path(stem).stem
    return stem or source.stem


def safe_identifier(stem: str, data: bytes, used: Optional[set] = None) -> str:
    """Return a stable, TypeScript-safe Buffer identifier unique in this library."""
    value = re.sub(r"[^A-Za-z0-9_]", "_", stem)
    if not value or value[0].isdigit():
        value = "song_" + value
    base = "musicData_" + value[:40] + "_" + f"{zlib.crc32(data):08X}"
    if used is None:
        return base
    candidate = base
    suffix = 2
    while candidate in used:
        candidate = f"{base}_{suffix}"
        suffix += 1
    used.add(candidate)
    return candidate


def make_music_library(songs: Sequence[Tuple[str, str, bytes]]) -> str:
    """Build a complete, paste-ready TypeScript source for music.ts.

    Each input tuple is (display_name, file_stem, encoded_binary). The returned
    text is valid as a full MakeCode source file, not a partial code fragment.
    """
    if not songs:
        raise ConversionError("Cannot create an empty music library.")
    if len(songs) > MAX_LIBRARY_SONGS:
        raise ConversionError(
            f"The app supports at most {MAX_LIBRARY_SONGS} songs; received {len(songs)}."
        )

    lines = [
        "// ============================================================================",
        "// SMART CHORD PLAYER — GENERATED MUSIC LIBRARY",
        "// Generated by tools/midi_to_microbit_binary.py.",
        "// This is a COMPLETE music.ts file. Copy/paste the entire file into music.ts.",
        "// Keep this file separate from the playback engine source.",
        "// ============================================================================",
        "",
        "interface MusicSong {",
        "    name: string;",
        "    data: Buffer | null;",
        "}",
        "",
    ]

    used_identifiers = set()
    entries: List[str] = []
    for display_name, stem, data in songs:
        identifier = safe_identifier(stem, data, used_identifiers)
        hex_data = data.hex().upper()
        chunks = [hex_data[index:index + 64] for index in range(0, len(hex_data), 64)]
        lines.append(f"const {identifier}: Buffer = hex` ".rstrip())
        lines.extend("    " + chunk for chunk in chunks)
        lines.extend(["`;", ""])
        entry = (
            "    {\n"
            f"        name: {json.dumps(display_name, ensure_ascii=False)},\n"
            f"        data: {identifier}\n"
            "    }"
        )
        entries.append(entry)

    lines.append("let musicSongs: MusicSong[] = [")
    for index, entry in enumerate(entries):
        lines.append(entry + ("," if index < len(entries) - 1 else ""))
    lines.extend([
        "];",
        "",
    ])
    return "\n".join(lines)


def unique_output_path(directory: Path, filename: str) -> Path:
    """Avoid silently overwriting a prior report or generated music library."""
    candidate = directory / filename
    if not candidate.exists():
        return candidate
    stem = candidate.stem
    suffix = candidate.suffix
    index = 2
    while True:
        alternative = directory / f"{stem}_{index}{suffix}"
        if not alternative.exists():
            return alternative
        index += 1


def write_text_file(path: Path, contents: str) -> None:
    """Create a new UTF-8 file without ever truncating an existing output.

    Exclusive creation protects existing reports even if two converter runs
    choose the same name between the collision check and the actual write.
    A partial file created by a failed write is removed; a pre-existing file
    is never removed.
    """
    created = False
    try:
        with path.open("x", encoding="utf-8", newline="\n") as handle:
            created = True
            handle.write(contents)
    except OSError:
        if created:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass
        raise


def convert_one(
    source: Path,
    output_dir: Optional[Path],
    chord_policy: str = "melody",
    tempo_multiplier: float = 1.0,
) -> dict:
    if not source.is_file() or source.suffix.lower() not in (".mid", ".midi"):
        raise ConversionError(f"Not a readable MIDI file: {source}")
    try:
        midi = mido.MidiFile(str(source))
    except (OSError, EOFError, ValueError, TypeError) as exc:
        raise ConversionError(f"Could not read MIDI: {exc}") from exc

    data, document, warnings = encode_song(
        midi,
        chord_policy=chord_policy,
        tempo_multiplier=tempo_multiplier,
    )
    outdir = output_dir or source.parent
    outdir.mkdir(parents=True, exist_ok=True)
    display_name = midi_display_stem(source)
    json_path = unique_output_path(outdir, f"{display_name}_music_v{VERSION.replace('.', '_')}.json")
    json_text = json.dumps(document, ensure_ascii=False, indent=2) + "\n"
    try:
        write_text_file(json_path, json_text)
    except OSError as exc:
        raise ConversionError(f"Could not write JSON report: {exc}") from exc

    return {
        "source": source,
        "name": display_name,
        "data": data,
        "document": document,
        "json": json_path,
        "events": document["eventCount"],
        "duration": document["durationMs"],
        "polyphony": document["maximumSimultaneousNotes"],
        "bytes": document["binaryBytes"],
        "hex_chars": document["hexCharacters"],
        "warnings": warnings,
    }


def write_music_library(results: Sequence[dict], output_dir: Path) -> Path:
    """Write one complete music.ts replacement containing every result."""
    songs = [
        (
            result.get("name", midi_display_stem(result["source"])),
            midi_display_stem(result["source"]),
            result["data"],
        )
        for result in results
    ]
    text = make_music_library(songs)
    output_dir.mkdir(parents=True, exist_ok=True)
    path = unique_output_path(output_dir, "music_library.txt")
    try:
        write_text_file(path, text)
    except OSError as exc:
        raise ConversionError(f"Could not write complete music library: {exc}") from exc
    return path

def main() -> int:
    parser = argparse.ArgumentParser(
        description="Convert one or more MIDI files into a monophonic MakeCode music.ts library"
    )
    parser.add_argument("--version", action="version", version=f"Smart Chord Player MIDI converter {VERSION}")
    parser.add_argument("midi_files", nargs="*", help="MIDI files; drag-and-drop is supported")
    parser.add_argument("-O", "--output-dir", type=Path, default=None, help="Output directory for the library and JSON reports")
    parser.add_argument(
        "--chords", choices=("melody", "bass", "loudest", "middle", "highest", "lowest"),
        default="melody",
        help="choose one representative from active chords: melody/highest, bass/lowest, loudest, or middle (default: melody)",
    )
    parser.add_argument(
        "--tempo-multiplier", type=float, default=1.0,
        help="playback speed multiplier from 0.25 (slower) to 4.0 (faster); 1.0 preserves MIDI tempo",
    )
    args = parser.parse_args()
    if not math.isfinite(args.tempo_multiplier) or not 0.25 <= args.tempo_multiplier <= 4.0:
        parser.error("--tempo-multiplier must be between 0.25 and 4.0")

    files = [Path(item).expanduser() for item in args.midi_files] or choose_files()
    if not files:
        print("No files selected.")
        return 0
    if len(files) > MAX_LIBRARY_SONGS:
        parser.error(
            f"Select no more than {MAX_LIBRARY_SONGS} MIDI files; the app's library limit is {MAX_LIBRARY_SONGS} songs."
        )

    output_dir = args.output_dir or files[0].expanduser().parent
    results = []
    failures = 0
    print(f"MIDI -> SMART CHORD PLAYER V{VERSION} MONOPHONIC CONVERTER")
    print(
        f"5 ms ticks | Tempo-map timing | Single-speaker output | "
        f"Chord policy: {args.chords} | Tempo multiplier: {args.tempo_multiplier:g}\n"
    )

    for source in files:
        try:
            result = convert_one(
                source,
                output_dir,
                chord_policy=args.chords,
                tempo_multiplier=args.tempo_multiplier,
            )
            results.append(result)
            print(f"OK: {result['source'].name}")
            print(
                f"  Source notes: {result['document']['sourceNoteCount']:,} | "
                f"Monophonic events: {result['events']:,} | Duration: {result['duration']/1000:.2f} s | "
                f"Peak source overlap: {result['document']['sourceMaximumSimultaneousNotes']} | Output voices: 1"
            )
            print(f"  Binary: {result['bytes']:,} bytes | MakeCode hex: {result['hex_chars']:,} characters")
            print(f"  JSON report: {result['json']}")
            for warning in result["warnings"]:
                print(f"  INFO: {warning}")
            print()
        except (ConversionError, OSError) as exc:
            failures += 1
            print(f"FAILED: {source}\n  {exc}\n")

    if results:
        try:
            library_path = write_music_library(results, output_dir)
            print(f"COMPLETE MUSIC LIBRARY: {library_path}")
            print(f"  Songs included: {len(results)} / {len(files)}")
            print("  Copy/paste the ENTIRE .txt file into music.ts (replace its contents).")
        except (ConversionError, OSError) as exc:
            failures += 1
            print(f"FAILED TO WRITE COMPLETE MUSIC LIBRARY: {exc}")
    else:
        print("No music library was generated because no MIDI files converted successfully.")

    print(f"\nFinished. Successful: {len(results)}; failed: {failures}.")
    return 1 if failures else 0

if __name__ == "__main__":
    raise SystemExit(main())
