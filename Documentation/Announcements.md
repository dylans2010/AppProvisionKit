# Remote Announcements

Announcements deliver time-windowed messages (maintenance notices, releases, security notices, general or developer announcements) to apps. The SDK exposes the active announcements and manages local dismissal state; **your app renders any banners, alerts, or modals**. The SDK never displays UI and never opens or executes announcement payloads automatically.

## Record

`AnnouncementRecord` / `APAnnouncement`:

- `title`, `message`, `priority` (`low`, `normal`, `high`, `critical`), `kind` (`general`, `maintenance`, `release`, `security`, `developer`).
- `activationAt`, `expiresAt` — optional window.
- `platforms`, `groupIds`, `channelKeys` — audience targeting.
- `action` — optional metadata `{ label, url }` (http/https). This is **inert data**: `APAnnouncementAction.link` returns a `URL?` for you to decide whether to open; the SDK never opens it.
- `dismissalPolicy`: `dismissible` or `sticky`; `dismissDurationSeconds` (optional auto-restore after dismissal).
- `archived`.

`APAnnouncementAudience` captures the target list (`platforms`, `groupIDs`, `channelKeys`) with `matches(platform:groupIDs:channelKey:)`. `APAnnouncementState`: `scheduled`, `active`, `expired`, `archived`. `APAnnouncementPriority` is `Comparable` (higher sorts first).

## Evaluation and ordering

`evaluateAnnouncements` (server) and `APAnnouncement.state(at:)` (client) treat an announcement as active when it is not archived and `activationAt <= now < expiresAt` (missing bounds are open). Audience is checked against verified context: platform, verified group IDs (from the authorized section for signed-in users; empty for the public section), and release channel key. Active announcements are ordered by priority descending, then activation time descending. Expired announcements drop out based on time alone — no background task is needed.

## Dismissal state

`APAnnouncementManager` persists dismissal timestamps in `APSecureStore` (Keychain on Apple platforms). `dismiss(_:)` records the dismissal; sticky announcements cannot be dismissed; dismissible announcements with `dismissDurationSeconds` reappear after that period. `restoreDismissals()` reloads persisted dismissals; `updates()` yields a bounded `AsyncStream` of the active list when it changes.

## Console

**Application Control → Announcements** (`/announcements`) is environment-scoped:

- Create, edit, delete announcements (title, message, kind, priority, activation/expiration, platforms/groups/channels, action label/URL, dismissal policy, archive).
- Preview the active list via `GET announcements/active?environment=&platform=`.

API under `/api/v1/admin/apps/{applicationId}/announcements?environment=`:

| Method and path | Purpose |
| --- | --- |
| `GET announcements` / `POST announcements` | List / create. |
| `PUT/PATCH announcements/{announcementId}` | Update. |
| `DELETE announcements/{announcementId}` | Delete. |
| `GET announcements/active` | Active announcements for optional platform/context. |

Public read: `GET /api/v1/announcements?applicationId=&environment=&installationId=&platform=&appVersion=&buildNumber=&channel=[&authorization: Bearer ...]` returns `{ announcements, authorized, snapshotToken, ... }`. The public list uses anonymous context; the `authorized` list (when a valid authorization token is supplied) can include group-targeted announcements. Prefer the verified snapshot (`manager.provision.announcements.active`) in apps.

## Swift API

```swift
let announcements = await manager.provision.announcements.active
for announcement in announcements {
    // Render with your own UI. The action is inert data:
    if let action = announcement.action, let url = action.link {
        // Present a button; open the URL only if your policy allows it.
        _ = (action.label, url)
    }
}

// Dismiss a dismissible announcement (persists locally):
_ = await manager.provision.announcements.dismiss(announcement.id)

// Observe changes:
for await active in await manager.provision.announcements.updates() {
    // Update your UI state.
}
```

`APAnnouncementManager` exposes `active`, `state(of:)`, `announcements()`, `dismiss(_:)`, `restoreDismissals()`, `updates()`, and `refresh()`. Types: `APAnnouncementManager`, `APAnnouncement`, `APAnnouncementPriority`, `APAnnouncementAudience`, `APAnnouncementState`, `APAnnouncementAction`, `APAnnouncementKind`, `APAnnouncementDismissalPolicy`.

## Boundaries

- No automatic alerts, notifications, banners, or modals. No push notification delivery.
- Announcement payloads are data; never execute actions supplied through them.
- Do not put secrets or sensitive personal data into announcements; they are delivered to clients.
- Offline clients see the announcements from their last verified snapshot until they refresh; activation/expiry is recalculated against local time from the signed `serverTime` context in the snapshot.

Related: [ApplicationSnapshots.md](ApplicationSnapshots.md), [EventObservation.md](EventObservation.md), [Maintenance.md](Maintenance.md), [FeatureFlags.md](FeatureFlags.md).
