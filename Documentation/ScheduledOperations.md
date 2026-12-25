# Scheduled Operations

Scheduling infrastructure handles time-dependent policies: code activation/expiration, policy activation, maintenance windows, feature activation, configuration publication, rollout changes, announcement activation, and temporary capability grant expiry.

## Two kinds of time behavior

`APScheduledOperationType` classifies each operation:

| Operation type | Time-based effective? | Needs worker? |
| --- | --- | --- |
| `code.activate` | Yes | No |
| `code.expire` | Yes | No |
| `maintenance.window` | Yes | No |
| `feature.activate` | Yes | No |
| `announcement.activate` | Yes | No |
| `capability.grant.expire` | Yes (grants carry `expiresAt` and expire by timestamp) | No for enforcement; execution record updates status |
| `policy.activate` | No | Yes (server must apply a stored change) |
| `configuration.publish` | Time-based when `publishAt` is stored on the revision (no worker needed) | Optional |
| `rollout.change` | Rollout `scheduledChanges` percentages are evaluated from timestamps (no worker needed) | Optional |

**Important distinction:** effective state that is derived from authoritative timestamps is always computed server-side (and client-side from signed timestamps), regardless of whether a worker ran. For example, an expired access code is rejected from its `expiresAt` even if the console has been offline and no job executed. Operations that require active processing (persisting a state mutation at a time) are marked `requiresWorker: true` and only run when the scheduler is triggered.

## Record

`ScheduleRecord` / `APSchedule`:

- `name`, `operationType`, `targetId`.
- `runAt`.
- `payload` (JSON object; operation-specific).
- `requiresWorker` — defaults to `true` for worker-required operation types.
- `status`: `pending`, `executed`, `cancelled`, `failed`.
- `executedAt`, `result`.

`APScheduleState`: `scheduled` (not yet due), `timeBasedEffective` (due and time-based), `awaitingWorker` (due but worker-required), `executed`, `cancelled`, `failed`. `APScheduledOperation` is a convenient enum building schedules with `runAt`, `payload`, `type`, `requiresWorker`, and `schedule(id:name:)`.

## Scheduler execution interface

The console exposes explicit execution:

- Per-environment: `POST /api/v1/admin/apps/{applicationId}/schedules/run?environment=` (runs due schedules for that application/environment).
- Global: `POST /api/v1/admin/system/scheduler/run` with optional `{ applicationId, environment }` (runs due schedules across applications).

Each run returns `{ checkedAt, processed: [{ id, operationType, status, result }] }`. Processed schedules become `executed` (or `failed` with a result message), emit audit records, and the underlying operation is applied through the corresponding service (for example `configuration.publish` reuses the configuration publishing path, `rollout.change` updates the rollout, `feature.activate` enables the flag, `announcement.activate`/`code.activate`/`code.expire` are recorded as time-based effective).

### Running it later in a deployed environment

The console does **not** configure cron services or deploy infrastructure. After you deploy the console yourself, trigger `POST /api/v1/admin/system/scheduler/run` from your own scheduler (for example a Vercel Cron Job configured in your project) with an administrator session or an internal call path you control. Do not expose the admin API without authentication. Webhook queue processing has its own endpoint: `POST /api/v1/admin/system/webhooks/process`.

The local console cannot guarantee background execution when the computer or server is off. Do not claim it does.

## Console

**Application Control → Scheduled Operations** (`/scheduled-operations`) is environment-scoped:

- Create schedules (name, operation type, target ID, `runAt`, payload JSON, `requiresWorker`), list them, delete/cancel.
- **Run due schedules now** button calls the per-environment run endpoint and displays processed results.
- The page explains that time-based state is computed from timestamps even when the console is off, and that worker-required operations require explicit execution.

API under `/api/v1/admin/apps/{applicationId}/schedules?environment=`:

| Method and path | Purpose |
| --- | --- |
| `GET schedules` / `POST schedules` | List / create or update. |
| `PUT/PATCH schedules/{scheduleId}` | Update (including cancel via `status: "cancelled"`). |
| `DELETE schedules/{scheduleId}` | Delete. |
| `POST schedules/run` | Execute due schedules for this app/environment. |

## Swift API

```swift
let schedules = await manager.provision.schedules // not a manager property on APProvisionManager;
// use APScheduleManager directly for local timetable evaluation:
let scheduleManager = APScheduleManager()
let schedule = scheduleManager.add(.codeExpiration(codeID: "ap_code_...", at: expiryDate))
let state = scheduleManager.state(of: schedule.id ?? "")
let waiting = scheduleManager.awaitingWorker()
let effective = scheduleManager.timeBasedEffective()

let evaluator = APScheduleEvaluator()
if evaluator.isCodeExpired(expiresAt: codeExpiresAt, now: Date()) {
    // Treat the code as expired locally.
}
```

Note: `APProvisionManager` exposes `features`, `remoteConfiguration`, `capabilities`, `profiles`, `groups`, `releases`, `updates`, `announcements`, `maintenance`, `rollouts`, `accessRequests`, `devices`, `sessions`, `state`, `events`, `diagnostics`, `security`, and `networkInspector`. `APScheduleManager` is a standalone utility for local scheduling evaluation and does not call the server's worker endpoint.

Types: `APSchedule`, `APScheduledOperation`, `APScheduledOperationType`, `APScheduleManager`, `APScheduleEvaluator`, `APScheduleState`, `APScheduleStatus`.

## Time-based state examples

- A code with `expiresAt` in the past is rejected with `403 code_expired` even if no scheduler ran.
- An announcement with `activationAt`/`expiresAt` moves between `scheduled`/`active`/`expired` by time alone.
- A maintenance window becomes active/inactive at `startsAt`/`expectedEndAt`.
- A staged configuration revision with `publishAt` becomes effective once that time passes.
- A rollout with `scheduledChanges` uses the latest change at or before now.

Related: [InfrastructureLimitations.md](InfrastructureLimitations.md), [Maintenance.md](Maintenance.md), [RemoteConfiguration.md](RemoteConfiguration.md), [GradualRollouts.md](GradualRollouts.md).
