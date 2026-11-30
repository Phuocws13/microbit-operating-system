
#!/usr/bin/env python3
"""
BBC micro:bit V2 — Automatic ICT Clock Synchronizer
===================================================

Windows -> micro:bit synchronization over Bluetooth LE UART.

CONNECTION
----------
- Direct connection to the already-paired Windows BLE device.
- No advertisement scanning.
- Known random Bluetooth address.
- Fresh GATT service discovery.
- Automatic reconnection with exponential backoff.

TIME
----
- Fixed Indochina Time (UTC+07:00).
- Independent of the Windows display timezone.
- Windows system clock is the authoritative time source.
- Timestamp format: YYYY-MM-DDTHH:MM:SS

UART PROTOCOL
-------------
micro:bit -> Windows:
    GET_TIME\n
    TIME_OK:YYYY-MM-DDTHH:MM:SS\n
    TIME_ERROR:INVALID_TIMESTAMP\n
    STORAGE_ERROR:WRITE_VERIFY_FAILED\n

Windows -> micro:bit:
    TIME:YYYY-MM-DDTHH:MM:SS\n

ACKNOWLEDGEMENTS
----------------
TIME_OK confirms that the micro:bit validated and applied the timestamp.

STORAGE_ERROR is separate from TIME_OK:
the clock may have been updated successfully even if its flash
checkpoint could not be verified.

REQUIREMENTS
------------
    py -m pip install --upgrade bleak

RUN
---
    py microbit_clock_sync.py

Stop with Ctrl+C.
"""

from __future__ import annotations

import asyncio
import sys
import traceback

from datetime import datetime, timedelta, timezone
from typing import Any

try:
    from bleak import BleakClient
    from bleak.backends.device import BLEDevice

except ImportError:
    print("ERROR: Bleak is not installed.")
    print()
    print("Install it using:")
    print("py -m pip install --upgrade bleak")
    raise SystemExit(1)


# =============================================================================
# 1. USER CONFIGURATION
# =============================================================================

DEVICE_NAME = "BBC micro:bit [vavov]"
DEVICE_ADDRESS = "D6:02:84:A6:98:D3"

# Nordic UART Service.
UART_SERVICE_UUID = (
    "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
)

# Confirmed micro:bit characteristic directions.
UART_TX_UUID = (
    "6e400002-b5a3-f393-e0a9-e50e24dcca9e"
)  # micro:bit -> PC (indicate)

UART_RX_UUID = (
    "6e400003-b5a3-f393-e0a9-e50e24dcca9e"
)  # PC -> micro:bit (write)


# Fixed UTC+07:00, independent of Windows regional timezone.
ICT = timezone(
    timedelta(hours=7),
    name="ICT"
)


# =============================================================================
# 2. CONNECTION CONFIGURATION
# =============================================================================

CONNECT_TIMEOUT_SECONDS = 20.0

RETRY_INITIAL_SECONDS = 2.0
RETRY_MAX_SECONDS = 30.0

STABLE_SESSION_SECONDS = 60.0


# =============================================================================
# 3. SYNCHRONIZATION CONFIGURATION
# =============================================================================

# Send a timestamp if no GET_TIME request arrives after connecting.
INITIAL_SYNC_FALLBACK_SECONDS = 3.0

# Refresh the clock periodically during long-running connections.
# Set to 0 to disable.
RESYNC_INTERVAL_SECONDS = 6 * 60 * 60

# Prevent duplicate synchronization writes arriving too close together.
MIN_SYNC_INTERVAL_SECONDS = 1.0

# Warn if the firmware does not acknowledge a timestamp.
ACK_TIMEOUT_SECONDS = 8.0

# UART payload size used by the tested micro:bit BLE connection.
UART_CHUNK_SIZE = 20

UART_CHUNK_DELAY_SECONDS = 0.04


# =============================================================================
# 4. RECEIVE CONFIGURATION
# =============================================================================

MAX_RX_BUFFER_BYTES = 512
RX_QUEUE_MAX_PACKETS = 128

# Remember recent timestamps to match TIME_OK acknowledgements.
RECENT_TIMESTAMP_SECONDS = 120

# UART notification processing interval for ACK monitoring.
ACK_CHECK_INTERVAL_SECONDS = 1.0


# =============================================================================
# 5. DEBUGGING
# =============================================================================

DEBUG_TRACEBACK = False


# =============================================================================
# 6. LOGGING
# =============================================================================

def log(message: str) -> None:
    """Print a timestamped ICT message immediately."""

    now = datetime.now(timezone.utc).astimezone(ICT)

    print(
        f"[{now:%Y-%m-%d %H:%M:%S} ICT] {message}",
        flush=True
    )


def log_warning(message: str) -> None:
    log(f"WARNING: {message}")


def log_error(message: str) -> None:
    log(f"ERROR: {message}")


# =============================================================================
# 7. TIME UTILITIES
# =============================================================================

def current_ict_timestamp() -> str:
    """
    Return the current ICT wall-clock timestamp.

    The system's UTC clock is converted explicitly to UTC+07:00.
    Windows regional timezone settings do not affect the result.
    """

    now = datetime.now(timezone.utc).astimezone(ICT)

    return now.strftime("%Y-%m-%dT%H:%M:%S")


def is_valid_timestamp(value: str) -> bool:
    """Validate the exact timestamp format accepted by the firmware."""

    if len(value) != 19:
        return False

    try:
        parsed = datetime.strptime(
            value,
            "%Y-%m-%dT%H:%M:%S"
        )

    except ValueError:
        return False

    # Require canonical zero-padded formatting.
    if parsed.strftime("%Y-%m-%dT%H:%M:%S") != value:
        return False

    return 2000 <= parsed.year <= 9999


def make_paired_device() -> BLEDevice:
    """
    Construct the known paired device directly.

    No advertisement scanning is performed.
    """

    return BLEDevice(
        address=DEVICE_ADDRESS,
        name=DEVICE_NAME,
        details=None
    )


# =============================================================================
# 8. GATT DIAGNOSTICS
# =============================================================================

def describe_gatt_table(client: BleakClient) -> str:
    """Return a readable description of the discovered GATT database."""

    lines: list[str] = []

    for service in client.services:

        lines.append(
            f"SERVICE: {service.uuid}"
        )

        for characteristic in service.characteristics:

            properties = ", ".join(
                characteristic.properties
            )

            lines.append(
                f"  CHARACTERISTIC: {characteristic.uuid}"
                f" | Properties: {properties}"
            )

    return (
        "\n".join(lines)
        if lines
        else "(No GATT services discovered)"
    )


# =============================================================================
# 9. GATT VALIDATION
# =============================================================================

def get_uart_characteristics(
    client: BleakClient
) -> tuple[Any, Any]:
    """
    Find and validate the micro:bit Nordic UART characteristics.
    """

    services = client.services

    uart_service = services.get_service(
        UART_SERVICE_UUID
    )

    tx_characteristic = services.get_characteristic(
        UART_TX_UUID
    )

    rx_characteristic = services.get_characteristic(
        UART_RX_UUID
    )

    if (
        uart_service is None
        or tx_characteristic is None
        or rx_characteristic is None
    ):

        raise RuntimeError(
            "The Nordic UART service was not completely discovered.\n"
            f"Expected service: {UART_SERVICE_UUID}\n"
            f"Expected TX: {UART_TX_UUID}\n"
            f"Expected RX: {UART_RX_UUID}\n\n"
            "Discovered GATT table:\n"
            f"{describe_gatt_table(client)}"
        )

    tx_properties = set(
        tx_characteristic.properties
    )

    rx_properties = set(
        rx_characteristic.properties
    )

    if not (
        {"notify", "indicate"} & tx_properties
    ):

        raise RuntimeError(
            "The micro:bit TX characteristic cannot notify or indicate. "
            f"Properties: {sorted(tx_properties)}"
        )

    if not (
        {"write", "write-without-response"} & rx_properties
    ):

        raise RuntimeError(
            "The micro:bit RX characteristic does not support writing. "
            f"Properties: {sorted(rx_properties)}"
        )

    return tx_characteristic, rx_characteristic


# =============================================================================
# 10. CONNECTED BLE SESSION
# =============================================================================

async def run_connected_session(
    device: BLEDevice
) -> None:

    """
    Run one complete BLE connection session.

    Responsibilities:
    - Subscribe to micro:bit indications.
    - Reassemble incoming UART messages.
    - Respond to GET_TIME.
    - Validate TIME_OK acknowledgements.
    - Report firmware errors.
    - Perform startup fallback synchronization.
    - Perform periodic synchronization.
    - Monitor missing acknowledgements.
    """

    loop = asyncio.get_running_loop()

    disconnected = asyncio.Event()

    def on_disconnected(_client: Any) -> None:
        # Thread-safe even if the BLE backend invokes the callback
        # from a different execution context.
        loop.call_soon_threadsafe(
            disconnected.set
        )

    client = BleakClient(
        device,
        disconnected_callback=on_disconnected,
        timeout=CONNECT_TIMEOUT_SECONDS,
        winrt={
            "address_type": "random",
            "use_cached_services": False,
        },
    )

    log(
        f"Connecting directly to {DEVICE_NAME} "
        f"({DEVICE_ADDRESS})..."
    )

    log(
        "Advertisement scanning: disabled; "
        "fresh GATT discovery: enabled."
    )

    async with client:

        if not client.is_connected:
            raise RuntimeError(
                "BLE connection did not become active."
            )

        log(
            "BLE link connected; validating GATT services..."
        )

        tx_characteristic, rx_characteristic = (
            get_uart_characteristics(client)
        )

        tx_properties = set(
            tx_characteristic.properties
        )

        rx_properties = set(
            rx_characteristic.properties
        )

        # The tested micro:bit supports write without response.
        if "write-without-response" in rx_properties:

            write_response = False
            write_mode = "write without response"

        else:

            write_response = True
            write_mode = "write with response"

        tx_mode = (
            "indications"
            if "indicate" in tx_properties
            else "notifications"
        )

        log(
            "UART service and both characteristics found."
        )

        log(
            f"Micro:bit TX -> PC: {tx_mode} "
            f"({UART_TX_UUID})"
        )

        log(
            f"PC -> micro:bit RX: {write_mode} "
            f"({UART_RX_UUID})"
        )

        # ---------------------------------------------------------------------
        # RECEIVE QUEUE
        # ---------------------------------------------------------------------

        rx_queue: asyncio.Queue[bytes] = asyncio.Queue(
            maxsize=RX_QUEUE_MAX_PACKETS
        )

        queue_overflow_count = 0

        def notification_handler(
            _sender: Any,
            data: bytearray
        ) -> None:

            nonlocal queue_overflow_count

            try:

                rx_queue.put_nowait(
                    bytes(data)
                )

            except asyncio.QueueFull:

                queue_overflow_count += 1

                if (
                    queue_overflow_count == 1
                    or queue_overflow_count % 10 == 0
                ):

                    log_warning(
                        "UART receive queue is full; "
                        f"dropped packets: {queue_overflow_count}"
                    )

        # Bleak handles both notifications and indications here.
        await client.start_notify(
            tx_characteristic,
            notification_handler
        )

        log(
            f"Subscribed to micro:bit TX ({tx_mode})."
        )

        # ---------------------------------------------------------------------
        # SESSION STATE
        # ---------------------------------------------------------------------

        write_lock = asyncio.Lock()

        get_time_seen = asyncio.Event()

        last_write_monotonic = float("-inf")

        # timestamp -> monotonic send time
        recently_sent: dict[str, float] = {}

        # Outstanding firmware acknowledgements.
        pending_acknowledgements: dict[str, float] = {}

        # ---------------------------------------------------------------------
        # SEND TIME
        # ---------------------------------------------------------------------

        async def send_time(reason: str) -> bool:

            """
            Send one validated ICT timestamp to the micro:bit.

            The 25-byte UART line is split into conservative 20-byte
            BLE writes, matching the tested physical-device connection.
            """

            nonlocal last_write_monotonic

            async with write_lock:

                now_monotonic = loop.time()

                # Avoid redundant writes when multiple sync triggers
                # arrive almost simultaneously.
                if (
                    now_monotonic - last_write_monotonic
                    < MIN_SYNC_INTERVAL_SECONDS
                ):

                    log(
                        f"Skipped duplicate sync trigger ({reason})."
                    )

                    return False

                timestamp = current_ict_timestamp()

                payload = (
                    f"TIME:{timestamp}\n"
                ).encode("ascii")

                if not is_valid_timestamp(timestamp):
                    raise RuntimeError(
                        f"Generated an invalid ICT timestamp: {timestamp}"
                    )

                packet_count = (
                    len(payload) + UART_CHUNK_SIZE - 1
                ) // UART_CHUNK_SIZE

                # Send the complete UART line.
                for offset in range(
                    0,
                    len(payload),
                    UART_CHUNK_SIZE
                ):

                    chunk = payload[
                        offset:offset + UART_CHUNK_SIZE
                    ]

                    await client.write_gatt_char(
                        rx_characteristic,
                        chunk,
                        response=write_response
                    )

                    # Allow the micro:bit UART receive handler time
                    # to process separate BLE writes in order.
                    if (
                        offset + UART_CHUNK_SIZE
                        < len(payload)
                    ):

                        await asyncio.sleep(
                            UART_CHUNK_DELAY_SECONDS
                        )

                completed_at = loop.time()

                last_write_monotonic = completed_at

                # Remember this timestamp so TIME_OK can be correlated
                # with the original host transmission.
                recently_sent[timestamp] = completed_at

                pending_acknowledgements[timestamp] = (
                    completed_at
                )

                # Remove old correlation records.
                stale_timestamps = [
                    sent_timestamp
                    for sent_timestamp, sent_at
                    in recently_sent.items()
                    if (
                        completed_at - sent_at
                        > RECENT_TIMESTAMP_SECONDS
                    )
                ]

                for stale_timestamp in stale_timestamps:

                    recently_sent.pop(
                        stale_timestamp,
                        None
                    )

                    pending_acknowledgements.pop(
                        stale_timestamp,
                        None
                    )

                log(
                    f"ICT timestamp: {timestamp}"
                )

                log(
                    f"BLE write completed ({reason}; "
                    f"{len(payload)} bytes in "
                    f"{packet_count} packets)."
                )

                log(
                    "Waiting for micro:bit TIME_OK acknowledgement."
                )

                return True

        # ---------------------------------------------------------------------
        # PROCESS FIRMWARE ACKNOWLEDGEMENT
        # ---------------------------------------------------------------------

        def handle_time_ok(command: str) -> None:

            """
            Process TIME_OK and match it against a recent host timestamp.
            """

            timestamp = command[len("TIME_OK:"):]

            if not is_valid_timestamp(timestamp):

                log_error(
                    f"Malformed TIME_OK acknowledgement: {command}"
                )

                return

            sent_at = recently_sent.get(timestamp)

            if sent_at is None:

                log_warning(
                    "Firmware TIME_OK received, but its timestamp "
                    "does not match a recent host transmission: "
                    f"{timestamp}"
                )

                return

            was_pending = (
                timestamp in pending_acknowledgements
            )

            pending_acknowledgements.pop(
                timestamp,
                None
            )

            latency = max(
                0.0,
                loop.time() - sent_at
            )

            if was_pending:

                log(
                    "TIME_OK: firmware confirmed that the clock "
                    f"was updated to {timestamp}."
                )

                log(
                    f"Synchronization acknowledgement received "
                    f"after {latency:.2f} second(s)."
                )

            else:

                log(
                    "TIME_OK: late or duplicate acknowledgement "
                    f"for {timestamp}."
                )

        # ---------------------------------------------------------------------
        # PROCESS TIME_ERROR
        # ---------------------------------------------------------------------

        def handle_time_error(command: str) -> None:

            log_error(
                f"Micro:bit rejected the timestamp: {command}"
            )

            # The firmware does not include the rejected timestamp
            # in this error message, so clear the current pending set.
            pending_acknowledgements.clear()

        # ---------------------------------------------------------------------
        # PROCESS STORAGE_ERROR
        # ---------------------------------------------------------------------

        def handle_storage_error(command: str) -> None:

            log_warning(
                f"Micro:bit flash-storage problem: {command}"
            )

            log_warning(
                "This is separate from clock synchronization. "
                "A preceding TIME_OK means the clock itself "
                "was successfully updated."
            )

        # ---------------------------------------------------------------------
        # UART LINE RECEIVER
        # ---------------------------------------------------------------------

        async def receive_uart_lines() -> None:

            """
            Reassemble fragmented BLE UART indications into complete lines.

            A UART message can arrive in more than one BLE packet.
            Only newline-terminated messages are processed.
            """

            buffer = bytearray()

            while (
                client.is_connected
                and not disconnected.is_set()
            ):

                chunk = await rx_queue.get()

                buffer.extend(chunk)

                # Process all complete lines before checking the
                # remaining incomplete fragment.
                while b"\n" in buffer:

                    line, _, remainder = buffer.partition(
                        b"\n"
                    )

                    buffer = bytearray(
                        remainder
                    )

                    if len(line) > MAX_RX_BUFFER_BYTES:

                        log_warning(
                            "Oversized UART line discarded."
                        )

                        continue

                    command = line.decode(
                        "utf-8",
                        errors="replace"
                    ).rstrip("\r")

                    if not command:
                        continue

                    log(
                        f"UART received: {command}"
                    )

                    # ---------------------------------------------------------
                    # GET_TIME
                    # ---------------------------------------------------------

                    if command.upper() == "GET_TIME":

                        get_time_seen.set()

                        await send_time(
                            "micro:bit GET_TIME request"
                        )

                    # ---------------------------------------------------------
                    # TIME_OK
                    # ---------------------------------------------------------

                    elif command.startswith("TIME_OK:"):

                        handle_time_ok(
                            command
                        )

                    # ---------------------------------------------------------
                    # TIME_ERROR
                    # ---------------------------------------------------------

                    elif command.startswith("TIME_ERROR:"):

                        handle_time_error(
                            command
                        )

                    # ---------------------------------------------------------
                    # STORAGE_ERROR
                    # ---------------------------------------------------------

                    elif command.startswith("STORAGE_ERROR:"):

                        handle_storage_error(
                            command
                        )

                    # ---------------------------------------------------------
                    # UNKNOWN MESSAGE
                    # ---------------------------------------------------------

                    else:

                        log_warning(
                            f"Unrecognized UART message: {command}"
                        )

                # Protect against an incomplete line growing indefinitely.
                if len(buffer) > MAX_RX_BUFFER_BYTES:

                    log_warning(
                        "UART receive buffer limit exceeded; "
                        "discarding incomplete data."
                    )

                    buffer.clear()

        # ---------------------------------------------------------------------
        # STARTUP FALLBACK
        # ---------------------------------------------------------------------

        async def startup_fallback() -> None:

            """
            Supply the initial timestamp if GET_TIME was not observed.

            This handles the connection/subscription timing race:
            the micro:bit might send its first GET_TIME before the PC
            has subscribed to the UART indication characteristic.
            """

            await asyncio.sleep(
                INITIAL_SYNC_FALLBACK_SECONDS
            )

            if disconnected.is_set() or not client.is_connected:
                return

            if get_time_seen.is_set():

                log(
                    "Startup fallback skipped; "
                    "micro:bit GET_TIME was already received."
                )

                return

            log_warning(
                "No GET_TIME received during startup; "
                "sending fallback timestamp."
            )

            await send_time(
                "startup fallback; no GET_TIME received"
            )

        # ---------------------------------------------------------------------
        # PERIODIC REFRESH
        # ---------------------------------------------------------------------

        async def periodic_resync() -> None:

            if RESYNC_INTERVAL_SECONDS <= 0:
                return

            while (
                client.is_connected
                and not disconnected.is_set()
            ):

                await asyncio.sleep(
                    RESYNC_INTERVAL_SECONDS
                )

                if (
                    client.is_connected
                    and not disconnected.is_set()
                ):

                    await send_time(
                        "scheduled periodic refresh"
                    )

        # ---------------------------------------------------------------------
        # ACKNOWLEDGEMENT WATCHDOG
        # ---------------------------------------------------------------------

        async def acknowledgement_watchdog() -> None:

            """
            Report missing TIME_OK acknowledgements.

            This does not forcibly disconnect the device. It simply
            distinguishes a successful GATT write from a confirmed
            firmware update.
            """

            while (
                client.is_connected
                and not disconnected.is_set()
            ):

                await asyncio.sleep(
                    ACK_CHECK_INTERVAL_SECONDS
                )

                now = loop.time()

                expired = [
                    timestamp
                    for timestamp, sent_at
                    in pending_acknowledgements.items()
                    if (
                        now - sent_at
                        >= ACK_TIMEOUT_SECONDS
                    )
                ]

                if not expired:
                    continue

                for timestamp in expired:

                    pending_acknowledgements.pop(
                        timestamp,
                        None
                    )

                if len(expired) == 1:

                    log_warning(
                        "No TIME_OK received within "
                        f"{ACK_TIMEOUT_SECONDS:g} seconds for "
                        f"{expired[0]}."
                    )

                else:

                    log_warning(
                        f"No TIME_OK received for "
                        f"{len(expired)} timestamp transmissions."
                    )

                log_warning(
                    "The BLE write may have completed without "
                    "a confirmed firmware acknowledgement."
                )

        # ---------------------------------------------------------------------
        # START SESSION TASKS
        # ---------------------------------------------------------------------

        receiver_task = asyncio.create_task(
            receive_uart_lines(),
            name="microbit-uart-receiver"
        )

        fallback_task = asyncio.create_task(
            startup_fallback(),
            name="microbit-startup-fallback"
        )

        periodic_task = asyncio.create_task(
            periodic_resync(),
            name="microbit-periodic-resync"
        )

        acknowledgement_task = asyncio.create_task(
            acknowledgement_watchdog(),
            name="microbit-acknowledgement-watchdog"
        )

        disconnect_task = asyncio.create_task(
            disconnected.wait(),
            name="microbit-disconnect-waiter"
        )

        managed_tasks = {
            receiver_task,
            fallback_task,
            periodic_task,
            acknowledgement_task,
            disconnect_task,
        }

        # ---------------------------------------------------------------------
        # SESSION MONITOR
        # ---------------------------------------------------------------------

        try:

            log(
                "Waiting for GET_TIME; "
                "startup fallback is armed."
            )

            log(
                "Firmware acknowledgements enabled: "
                "TIME_OK / TIME_ERROR / STORAGE_ERROR."
            )

            while (
                client.is_connected
                and not disconnected.is_set()
            ):

                done, _pending = await asyncio.wait(
                    managed_tasks,
                    timeout=0.5,
                    return_when=asyncio.FIRST_COMPLETED
                )

                if disconnect_task in done:
                    break

                for task in done:

                    managed_tasks.discard(task)

                    if task is disconnect_task:
                        continue

                    if task.cancelled():
                        continue

                    exception = task.exception()

                    if exception is not None:
                        raise exception

                    if task is receiver_task:

                        raise RuntimeError(
                            "UART receiver stopped unexpectedly "
                            "while BLE was connected."
                        )

                    if task is acknowledgement_task:

                        raise RuntimeError(
                            "Acknowledgement watchdog stopped unexpectedly."
                        )

                if not managed_tasks:

                    raise RuntimeError(
                        "All BLE session tasks stopped unexpectedly."
                    )

        finally:

            # Stop every session task cleanly.
            for task in (
                receiver_task,
                fallback_task,
                periodic_task,
                acknowledgement_task,
                disconnect_task
            ):

                if not task.done():
                    task.cancel()

            await asyncio.gather(
                receiver_task,
                fallback_task,
                periodic_task,
                acknowledgement_task,
                disconnect_task,
                return_exceptions=True
            )

            # Explicitly unsubscribe when the connection is still alive.
            if client.is_connected:

                try:

                    await client.stop_notify(
                        tx_characteristic
                    )

                except Exception as exc:

                    log_warning(
                        f"Could not unsubscribe cleanly: {exc}"
                    )

    log(
        "BLE session ended; device disconnected."
    )


# =============================================================================
# 11. AUTOMATIC RECONNECTION
# =============================================================================

async def main() -> None:

    print("=" * 72)
    print(
        " BBC micro:bit V2 — Automatic Clock Synchronizer"
    )
    print("=" * 72)

    print(f"Device             : {DEVICE_NAME}")
    print(f"Bluetooth address  : {DEVICE_ADDRESS}")

    print(
        "Connection          : Direct Windows paired-device connection"
    )

    print(
        "Advertisement scan  : Disabled"
    )

    print(
        "GATT discovery      : Fresh discovery (Windows cache bypassed)"
    )

    print(
        "Time zone           : Indochina Time (UTC+07:00)"
    )

    print(
        "UART protocol       : GET_TIME -> TIME:YYYY-MM-DDTHH:MM:SS"
    )

    print(
        "Acknowledgements    : TIME_OK / TIME_ERROR / STORAGE_ERROR"
    )

    print(
        "Initial fallback    : "
        f"{INITIAL_SYNC_FALLBACK_SECONDS:g} second(s)"
    )

    print(
        "ACK timeout         : "
        f"{ACK_TIMEOUT_SECONDS:g} second(s)"
    )

    if RESYNC_INTERVAL_SECONDS > 0:

        print(
            "Periodic refresh    : Every "
            f"{RESYNC_INTERVAL_SECONDS // 3600} hour(s)"
        )

    else:

        print(
            "Periodic refresh    : Disabled"
        )

    print(
        "Reconnect backoff   : "
        f"{RETRY_INITIAL_SECONDS:g}–{RETRY_MAX_SECONDS:g} seconds"
    )

    print(
        "Press Ctrl+C to stop."
    )

    print("=" * 72)

    retry_delay = RETRY_INITIAL_SECONDS

    loop = asyncio.get_running_loop()

    while True:

        device = make_paired_device()

        session_started = loop.time()

        try:

            await run_connected_session(
                device
            )

            session_length = (
                loop.time() - session_started
            )

            # A stable connection indicates the previous retry
            # backoff is no longer necessary.
            if session_length >= STABLE_SESSION_SECONDS:

                retry_delay = RETRY_INITIAL_SECONDS

        except asyncio.CancelledError:

            raise

        except Exception as exc:

            log_error(
                f"{type(exc).__name__}: {exc}"
            )

            if DEBUG_TRACEBACK:
                traceback.print_exc()

        log(
            f"Retrying direct connection in "
            f"{retry_delay:g} second(s)..."
        )

        await asyncio.sleep(
            retry_delay
        )

        retry_delay = min(
            retry_delay * 2,
            RETRY_MAX_SECONDS
        )


# =============================================================================
# 12. ENTRY POINT
# =============================================================================

if __name__ == "__main__":

    try:

        asyncio.run(
            main()
        )

    except KeyboardInterrupt:

        print(
            "\nStopped by user.",
            flush=True
        )

        sys.exit(0)

    except Exception:

        print(
            "\nFATAL ERROR:",
            flush=True
        )

        traceback.print_exc()

        sys.exit(1)
