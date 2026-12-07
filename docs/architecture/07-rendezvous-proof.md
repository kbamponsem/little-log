# The rendezvous, as state machines

This is a proof sketch of the closed-app sync path: an epoch-aligned exact
alarm, a short sync window, and two phones that both dial and both accept. It
states the assumptions, the invariants, the meeting and convergence lemmas, and
what the proof does **not** cover. The last section maps every claim to the
function that implements it and the test or check that exercises it.

The diagrams are Mermaid, so they render on GitHub without a build step. The
numbered diagrams in this directory stay D2 sources.

## 1. What is claimed

**Safety (unconditional).** A round never removes an event, never stores an
event whose signature does not verify, and never leaves two logs permanently
divergent because of duplicate or reordered delivery. A failed or partial round
only ever grows a log.

**Liveness (conditional).** If both phones are scheduled for the same slot,
their clocks agree, both are online, and Android delivers the alarm inside the
window, then a complete anti-entropy round runs. If the devices stop writing for
long enough, their logs become equal and stay equal.

**Not claimed.** The proof does not claim that Android/OEM battery managers
deliver every alarm, that a relay is reachable, or that the SQLite projection is
updated atomically with the event log. Those are stated as assumptions or limits
below.

## 2. Model

### 2.1 State

For a device `d`:

- `L_d` is the finite set of events in its append-only log.
- `H_d` maps an authoring node to the highest HLC seen from that node:
  `H_d(n) = max { hlc(e) | e ∈ L_d and author(e) = n }`.
- `M(L, H) = { e ∈ L | author(e) ∉ dom(H) or hlc(e) > H(author(e)) }` is the
  gap a peer is missing. This is exactly `EventLog::missing_for_topic`.
- `insert_d(e)` stores `e` only if its signature verifies; a rejected event is
  counted and skipped, not stored.
- `L_d` only grows. There is no delete.

The schedule uses an interval `I` (15 minutes by default, never below Android's
9-minute Doze floor) and a window `W = 50 s`. A slot is `slot(k) = k · I` in
epoch milliseconds. A device arms the next slot strictly in the future:

```
nextSlot(t) = (⌊t / I⌋ + 1) · I
```

The window is one attempt: bind, accept for `W`, dial with retries, persist.
The foreground manager uses the same round but keeps one endpoint and accept
loop for the life of the process.

### 2.2 Assumptions

| # | Assumption | Operational meaning |
|---|---|---|
| A1 | During a slot, `|C_A − C_B| < I` and `|C_A − C_B| < W − G`, where `G = 15 s` is the largest retry gap. | Phone clocks agree. With `W = 50 s`, the window condition is `< 35 s`. NTP keeps this well under a second. The emulator drifted 12 minutes apart, which violates A1. |
| A2 | Both devices have a network path to each other, directly or through the relay/address lookup, during the window. | Both phones are online. |
| A3 | The exact alarm is delivered and the process starts before the window ends; `setExactAndAllowWhileIdle` is permitted or the inexact fallback lands in time. | Android delivers the wake-up. OEM battery managers can weaken this. |
| A4 | A committed event survives a process kill; SQLite WAL is durable. | A crash does not lose accepted events. |
| A5 | Ed25519 signatures and the group-key seal are sound. | A peer cannot forge an event. |
| A6 | At most one round runs per process; a rendezvous skips a live foreground manager. | `RoundGuard`, the single worker, and `nativeServiceActive`. |
| A7 | If sync is enabled and the app is closed, alarms keep firing. | The receiver books the next slot before each round; boot and clock changes reschedule. |
| A8 | For eventual convergence, the devices stop authoring long enough for a complete round. | Quiescence. Concurrent writes are handled by later rounds, not by one round. |

## 3. The machines

### 3.1 The schedule

The receiver books the next slot **before** it does anything else. That is why a
crash inside a round cannot stop the schedule.

```mermaid
stateDiagram-v2
    [*] --> Off
    Off --> ArmedExact: enable + canScheduleExactAlarms
    Off --> ArmedInexact: enable + permission denied
    ArmedExact --> ArmedExact: boot / TIME_SET / TIMEZONE_CHANGED / package replaced
    ArmedInexact --> ArmedInexact: same, but the next delivery may be late
    ArmedInexact --> ArmedExact: permission granted
    ArmedExact --> Firing: exact allow-while-idle
    ArmedInexact --> Firing: inexact allow-while-idle
    Firing --> ArmedExact: receiver books the next slot first
    Firing --> ArmedInexact: permission still denied
    ArmedExact --> Off: disable
    ArmedInexact --> Off: disable
```

`TIME_SET` and `TIMEZONE_CHANGED` only recompute the slot; `BOOT_COMPLETED`
does the same and never starts a `dataSync` foreground service, which Android 15
forbids from a boot receiver.

### 3.2 One rendezvous window

`Bound` is the important state: `serve()` is installed before the first dial, so
the phone is accepting for the whole window. Both sides dial; the first
established connection is enough, because the dialer asks in both directions.

```mermaid
stateDiagram-v2
    [*] --> Waking
    Waking --> Skipped: foreground manager is live
    Waking --> Bound: startForeground accepted
    Waking --> Failed: FGS start refused
    Bound --> NoPeers: peers table empty
    Bound --> Dialing: peers known, accept loop installed
    Dialing --> Exchanging: connect + ALPN handshake
    Exchanging --> Dialing: truncated chunk or retryable error
    Exchanging --> Persisting: report
    Dialing --> Persisting: deadline reached
    NoPeers --> Persisting
    Persisting --> Done: status + at most one log entry
    Skipped --> Done
    Failed --> Done
    Done --> [*]
```

`Dialing` retries at roughly 0, 2, 6, 14 and 29 seconds. If every dial fails,
the accept loop stays up until the deadline; if every dial succeeds, it stays up
for a 10-second grace so the peer's in-flight `Done` has time to arrive.

### 3.3 The foreground manager

While the app is open, the endpoint and its accept loop are already up. The
worker serializes rounds; requests that arrive during a round are one queued
round, not three.

```mermaid
stateDiagram-v2
    [*] --> Listening: bind + serve
    Listening --> Running: request (open, write, or Sync now)
    Running --> Running: truncated chunk continues
    Running --> Draining: request arrives while running
    Draining --> Running: round done, queue non-empty
    Running --> Listening: round done, queue empty
    Listening --> Listening: accept an inbound peer
    Listening --> [*]: process dies

    note right of Draining
      Sync now waits for the reply.
      All queued triggers merge.
    end note
```

A rendezvous that starts in this process sees the live manager and returns
`Skipped` before binding a second endpoint.

### 3.4 Two devices meet

The two accept loops need only overlap for one retry gap. Both dialing is
redundancy; the accept loop is the part that makes the meeting possible.

```mermaid
sequenceDiagram
    autonumber
    participant A as Phone A
    participant B as Phone B
    Note over A,B: slot s = k · I
    A->>A: alarm at ~s; book s + I
    B->>B: alarm at ~s; book s + I
    par A accepts
        A->>A: bind + serve for W
    and B accepts
        B->>B: bind + serve for W
    end
    par A dials
        A->>B: connect (retry 0, 2, 6, 14, 29 s)
    and B dials
        B->>A: connect (retry 0, 2, 6, 14, 29 s)
    end
    Note over A,B: the first connection carries the whole exchange
    A->>B: Heads(H_A)
    B->>A: Events(M(L_B, H_A)), Heads(H_B)
    A->>A: verify, insert, project
    A->>B: Events(M(L_A', H_B)), Heads(H_A')
    B->>B: verify, insert, project
    A->>B: Done
    B->>A: Done
    A->>A: persist status and one log entry
    B->>B: persist status and one log entry
    Note over A,B: L_A' = L_B' = L_A ∪ L_B for valid events
```

### 3.5 Convergence

One complete round is set union in both directions. A repeat with no new events
moves nothing; a truncated round is repeated until the gap is drained or the
window ends, and the next window starts from the advanced heads.

```mermaid
flowchart LR
    A0[(L_A)] --> U[(L_A ∪ L_B)]
    B0[(L_B)] --> U
    U --> A1[(L_A after)]
    U --> B1[(L_B after)]
    A1 -. next round .-> U
    B1 -. next round .-> U
```

## 4. Safety

### Invariants

- **I1 (monotone).** `L_d` only grows. `insert` is an idempotent set union and
  nothing deletes an event.
- **I2 (authentic).** Every stored event has a valid signature. `insert`
  verifies before storing; `accept` skips and counts a bad event instead of
  aborting the batch.
- **I3 (serialized).** At most one round runs in a process. The foreground
  worker owns its round; a rendezvous checks for a live manager and takes the
  process round guard.
- **I4 (scheduled).** The receiver books the next slot before the round, so a
  crash cannot leave an enabled device unscheduled. Boot and clock changes
  recompute the slot.
- **I5 (idempotent).** Re-delivering an event is a no-op, so a retry cannot
  double-apply it.
- **I6 (no partial event).** A connection carries whole events; a drop between
  events loses only the unsent suffix, which the next round asks for again.

### Lemma S1 — one complete exchange unions both logs

Let `L_A`, `L_B` be the logs before the round, and `H_A`, `H_B` their heads.
The dialer sends `Heads(H_A)`. The acceptor replies with
`Δ_B = M(L_B, H_A) ∩ valid` and `Events(Δ_B, H_B)`. The dialer inserts `Δ_B`,
so:

```
L_A' = L_A ∪ (L_B \ L_A) = L_A ∪ L_B
```

The dialer then sends `Δ_A = M(L_A', H_B) ∩ valid`. Since `H_B` describes
`L_B` before the exchange, `Δ_A = L_A' \ L_B`, and:

```
L_B' = L_B ∪ (L_A' \ L_B) = L_A' = L_A ∪ L_B
```

Duplicates are ignored by set union; order is irrelevant because insertion is a
set and projection folds a subject's whole event set. **∎**

A truncated exchange is the same argument applied to slices: each slice is a
monotone union. If the window ends before the last slice, the next window starts
from the new heads and continues. A finite log therefore needs a finite number
of slices.

### Lemma S2 — a bad event cannot poison a batch

`accept` checks the topic, verifies the signature, and skips an event that fails
instead of returning an error for the whole message. The valid events in the
same batch still land, and the rejected one is counted. The event log therefore
contains exactly the valid events offered. **∎**

### Lemma S3 — reordering and replay do not diverge

`insert` is `INSERT OR IGNORE`; `M` compares HLCs, and the HLC order is total.
Replaying an event moves nothing; receiving events in a different order yields
the same set and the same projection. **∎**

### Theorem S — safety

For any execution, (1) no stored event is removed, (2) no event with an invalid
signature enters a log, and (3) if a round completes, both logs are the union of
the valid events before it. This holds even when a round fails: failure only
stops progress. **∎**

## 5. Liveness

### Lemma L0 — the schedules realign after one common firing

Both armed slots are epoch-grid slots, so they differ by a whole multiple of
`I`. If they differ, the earlier slot is one interval before the later one
(the other direction is symmetric). The device that fires at the earlier slot
then arms the later slot, which is the slot the other device already holds, so
the next firing is common. From a common firing at nominal `s`, each device
computes `nextSlot` from a time in `[s, s + δ]`. For a time at or after `s`,
`⌊t / I⌋ = k` and the next slot is `s + I` on both. A device whose clock is
slightly behind may arm `s` once more (a duplicate firing), but it then arms
`s + I`. So there is at most one interval of skew, and no permanent skew.
`onResume` can transiently re-arm a device; the next common firing realigns it
the same way.

This is why the Kotlin test pins the boundary case: enabling a millisecond
before slot `I` arms `I`; enabling exactly at `I` arms `2I`; after the first
firing both arm `2I`. **∎**

### Lemma L1 — the windows overlap

Let `w_d` be the time device `d` finishes binding and installing its accept
loop, and `c_d = w_d + W`. The alarm start adds a small latency to both. Under
A1 and A3, `|w_A − w_B| < W`, so

```
[w_A, c_A] ∩ [w_B, c_B] ≥ W − |w_A − w_B| > 0
```

With `W = 50 s` and the `G = 15 s` retry gap, A1 gives an overlap greater than
15 seconds. **∎**

### Lemma L2 — an attempt lands in the overlap

A device dials at `w_d` and then at roughly `+2, +6, +14, +29` seconds. The
largest gap between consecutive attempts is `G = 15 s`. If the overlap is
longer than `G`, at least one attempt from each device occurs while the other is
accepting. **∎**

### Lemma L3 — the meeting connects

Take an attempt in the overlap under A2. The other side's accept loop is live
(`Bound`), so the QUIC handshake can complete. The accepting side is passive:
the dialer's `sync_round` asks in both directions, so one connection is enough
for the whole exchange. Both sides dialing is redundancy, and the accept loop is
the guarantee. **∎**

### Lemma L4 — a window makes progress or completes

A connected window runs `sync_round` / `serve_round`. If the report is
truncated, the same window asks again from the advanced heads until the gap is
drained or the window ends. Every successful slice adds events to at least one
log (Lemma S1); a slice that adds nothing is the fixed point. **∎**

### Theorem L — eventual convergence

Under A1–A7, fairness of the slots, and A8, the logs become equal and stay
equal. Each common slot with the meeting conditions either completes a round
(union) or adds at least one event; `L_A ∪ L_B` is finite and only grows, so it
reaches a fixed point. At the fixed point, `M(L_B, H_A)` and
`M(L_A, H_B)` are empty, which is exactly `L_A = L_B`. New writes restart the
argument from the new union; a later round carries them. **∎**

If the foreground app is open, the manager's accept loop is already live and
its request triggers are the same round; the same lemmas apply without waiting
for a slot. If exact alarms are denied, A3 is weaker: the inexact delivery can
miss the overlap, so liveness is best-effort and the next slot retries.

## 6. Failure model

| Failure | Safety | Liveness |
|---|---|---|
| Clock skew at or above `W − G` | Logs remain valid; no loss. | Windows may not overlap; the meeting fails until clocks agree. This is the emulator's 12-minute drift. |
| `SCHEDULE_EXACT_ALARM` denied | Logs remain valid. | `setAndAllowWhileIdle` gives an inexact window; the phones may miss each other. The Settings prompt asks for the permission. |
| Deep Doze / OEM battery manager | Logs remain valid. | The alarm can be delayed past `W`; the next slot retries. No FCM fallback exists by design. |
| One phone offline or the relay down | Logs remain valid. | That peer fails; other peers are unaffected. The next slot retries. |
| App open at the slot | Logs remain valid. | The rendezvous returns `Skipped`; the foreground manager owns the round. |
| Truncated history | Logs remain valid; each slice is monotone. | The loop continues in the same window; if the budget ends, the next window continues from the advanced heads. |
| A bad event | It is rejected and not stored. | The rest of the batch and the round continue. |
| Crash after `insert` but before `project` | The log is correct; the row may be stale. | The projection is a derived cache; `rebuild_projection` repairs it. The current code does not wrap the two in one transaction. |
| Two endpoints at app startup | Rounds cannot overlap (`RoundGuard`). | A second endpoint can bind if an alarm fires in the exact window before the manager registers; a `SERVICE_STARTING` guard would close this narrow race. |

## 7. Refinement to code and tests

| Claim | Implementing code | Evidence |
|---|---|---|
| Slots are epoch-aligned and strictly in the future; enabling across a boundary is one slot apart until the next firing. | `Rendezvous.nextSlot`, `Rendezvous.schedule` | `RendezvousTest` (5 tests) |
| Exact alarms are re-booked before the round; boot/time/timezone/permission changes reschedule. | `RendezvousReceiver`, `MainActivity.onResume` | Emulator `dumpsys alarm` showed `window=0 exactAllowReason=permission`; before granting, it showed an inexact window |
| The rendezvous accepts before it dials. | `run_rendezvous` calls `serve` before `rendezvous_with` | `two_headless_devices_converge_at_one_slot` |
| Both sides can dial and accept; the first connection carries the exchange. | `rendezvous_with`, `dial_until` | `the_foreground_manager_and_a_later_rendezvous_both_converge` |
| The accept loop survives its own dials long enough for the peer's `Done`. | `ACCEPT_GRACE` in `rendezvous_with` | Two-emulator run: the early close produced a false timeout; the grace closes it |
| One complete exchange unions both logs. | `sync_round` / `serve_round` | `protocol::tests::*`, `tests/join.rs`, the long-history test |
| A long gap is sliced, not truncated. | `MAX_EVENTS_PER_MESSAGE`, `SyncReport.truncated`, `dial_one` / `dial_until` loops | `a_long_history_converges_in_one_trigger` (301 events) |
| A rejected event does not abort the batch. | `accept` | `one_bad_event_does_not_discard_the_good_ones_in_its_batch`, `a_forged_event_is_refused` |
| Logs only grow; a replay is a no-op. | `EventLog::insert` | Core log tests, join tests |
| Rounds are serialized and triggers coalesce. | `RoundGuard`, `next_batch`, `SyncService` worker | `a_second_round_cannot_take_the_guard`, `requests_that_arrive_together_are_one_batch`, `a_request_that_arrives_during_a_round_is_the_next_batch` |
| A dead peer does not block a live one. | `run_round` per-peer tasks | `a_dead_peer_does_not_block_a_live_one` |
| Repeated identical failures collapse. | `journal::append` | `identical_failures_collapse_into_one_entry` |
| The live manager makes the rendezvous skip. | `nativeServiceActive`, `run_rendezvous` | Code path; the foreground manager is the owner while the app is open |
| WorkManager no longer schedules sync. | `MainActivity.cancelLegacyWorker`; no `SyncWorker` | No `SyncWorker` references; the widget drain worker is separate |

## 8. What this proof does not cover

- **It is a paper proof under A1–A8, not a machine-checked proof.** A TLA+ or
  Alloy model of Lemmas L0–L3 would be the natural next step if the schedule
  and window constants change.
- **The projection is not transactional with the log.** `insert` and `project`
  are separate statements. The log is the source of truth; a crash between them
  can leave a row stale until `rebuild_projection` runs.
- **Android delivery is external.** Exact alarms and foreground-service starts
  are platform guarantees with OEM exceptions. The proof conditions liveness on
  the alarm arriving inside the window.
- **The relay and address lookup are external.** A phone with no path cannot
  meet; the proof conditions the meeting on A2.
- **There is a narrow startup binding race.** `run_rendezvous` checks for a live
  manager before binding, and `SyncService::start` registers after binding. An
  alarm that fires exactly inside that window can bind a second endpoint with
  the same identity. The round guard still prevents overlapping rounds; a
  process-wide "service starting" flag would close the endpoint race.
- **"Converged" means the event log.** The UI is a projection of the log, so
  the screen follows the log once the projection catches up.

## 9. How to falsify it

- Freeze one emulator's clock and run the two-device slot check: the windows
  will not overlap, which violates A1 and should fail the meeting check.
- Revoke `SCHEDULE_EXACT_ALARM`: `dumpsys alarm` should show a non-zero window
  and the Settings card should show the permission action.
- Kill the peer after it accepts but before `Done`: the data should still have
  arrived (monotone), and the next round should complete the exchange.
- Send a forged event followed by valid ones: the valid ones should land and
  the rejected count should be one.
- Add 300 events: one trigger should still deliver all 301 events through the
  bounded-message loop.
