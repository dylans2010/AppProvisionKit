# Remote Configuration

Remote configuration delivers typed, versioned data values to your app. It is intended for **predefined application functionality** (feature settings, limits, endpoints, UI copy, flags for your own logic) — never for executable code.

- Values are data only: the SDK never downloads or runs Swift, JavaScript, or native binaries through this subsystem.
- Configuration must never contain credentials or secrets. The server rejects secret-like keys (for example `service.password`, `api.key`, `admin.token`, `*.secret`, `signing.key`, `credential`) and PEM private key blocks, and the SDK validator mirrors this check.
- An initializer or decode failure falls back to the caller-supplied default.

## Model and revisions

Server records per application/environment:

- **Draft document** (`configuration/document.json`): `values`, optional `schema`, optional targeted `overrides`.
- **Revision** (`configuration/revisions/{n}.json`): an immutable published snapshot (`revision`, `publishedAt`, `publishAt`, `note`, `publishedBy`, `rollbackOf`, values/schema/overrides).
- **Index** (`configuration/index.json`): latest revision, latest published revision, revision summaries.
- **Effective revision:** the highest revision whose publication time (`publishAt` if set, else `publishedAt`) is at or before now. **Staged publication** (`publishAt` in the future) becomes effective automatically when that time arrives — no worker needed — because it is evaluated from timestamps.

Draft saving validates blocking errors (secret-like keys, duplicate schema keys, wrong schema types, PEM blocks) and rejects the save. Non-blocking validation issues (for example missing required keys) can remain in a draft; `validate` reports them and `publish` refuses invalid drafts.

Changes are revisioned: a publish creates a new revision, a rollback creates a new revision copying the target revision's content (`rollbackOf` records the source). History is never rewritten.

## Targeted overrides

`overrides` are evaluated in priority order for the caller context and override base values:

```json
{
  "values": { "refresh.interval": 60, "search.endpoint": "https://example.com/search" },
  "schema": [
    { "key": "refresh.interval", "type": "integer", "required": true, "minimum": 10, "maximum": 3600 },
    { "key": "search.endpoint", "type": "url", "required": false }
  ],
  "overrides": [
    {
      "id": "beta-search",
      "description": "Beta endpoint",
      "priority": 10,
      "conditions": { "groupIds": ["ap_grp_beta"] },
      "values": { "search.endpoint": "https://beta.example.com/search" }
    }
  ]
}
```

Conditions support platforms, app version/build ranges, groups, capabilities, profiles, channels, installations, percentage, and `rolloutId`. Each application and environment has isolated configuration; development values never leak into production.

## Swift API

```swift
let interval = await manager.remoteConfiguration.integer("refresh.interval", default: 60)
let endpoint = await manager.remoteConfiguration.url("search.endpoint", default: nil)
let enabled = await manager.remoteConfiguration.boolean("semantic.search", default: false)
let title = await manager.remoteConfiguration.string("ui.home.title", default: "Home")
let items = await manager.remoteConfiguration.array("home.sections", default: [])
let dict = await manager.remoteConfiguration.dictionary("limits", default: [:])

struct SearchConfiguration: Codable, Sendable {
    let maximumResults: Int
    let semanticSearchEnabled: Bool
}
let search = await manager.remoteConfiguration.decode(
    "search",
    as: SearchConfiguration.self,
    default: SearchConfiguration(maximumResults: 25, semanticSearchEnabled: false)
)

// Revision and refresh information
let revision = await manager.remoteConfiguration.revision
let update = await manager.remoteConfiguration.refresh() // APConfigurationUpdate? on new snapshot data
```

`APRemoteConfigurationManager` exposes `current` (`APConfigurationSnapshot`), `configuration` (`APRemoteConfiguration`), `latestUpdate`, `revision`, `refresh()`, `contains(_:)`, `rawValue(_:)`, `integer/double/boolean/string/array/dictionary/url(_:default:)`, `decode(_:as:default:)`, and `validate(values:schema:overrides:)`. `APConfigurationKey` is `ExpressibleByStringLiteral`. `APConfigurationValidator` / `APConfigurationSchema` validate values locally (type, enum, min/max, length). `APConfigurationUpdate` reports `revision`, `previousRevision`, `changedKeys`, `publishedAt`.

## Console

**Application Control → Remote Configuration** (`/remote-configuration`) is environment-scoped:

- Typed key/value editor and raw JSON editor for `values`, plus schema and overrides JSON.
- **Save draft** (`PUT configuration/draft`), **Validate** (`POST configuration/validate`), **Publish** (`POST configuration/publish` with optional `note` and `publishAt` for staged publication).
- Revision list, view a revision, **Compare** any two revisions (`GET configuration/compare?left=&right=`), and **Rollback** to a revision (confirmation).
- Export (download JSON via `GET configuration/export`) and Import (`POST configuration/import` accepts `{ draft: { values, schema, overrides } }` or the bare draft object).
- Invalid drafts cannot be published; validation errors are listed per key.

API under `/api/v1/admin/apps/{applicationId}/configuration?environment=`:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `configuration` | Document, effective revision, latest revision, revision list. |
| `PUT/POST/PATCH` | `configuration/draft` | Save draft `{ values, schema?, overrides? }`. |
| `POST` | `configuration/validate` | Validate current draft. |
| `POST` | `configuration/publish` | Publish draft `{ note?, publishAt? }`. |
| `GET` | `configuration/revisions` | Revision summaries. |
| `GET` | `configuration/revisions/{n}` | One revision. |
| `GET` | `configuration/compare?left=&right=` | Added/removed/changed keys. |
| `POST` | `configuration/rollback` `{ revision, confirm: true, note? }` | Roll back (creates new revision). |
| `GET` | `configuration/export` | Export `{ draft, effective }`. |
| `POST` | `configuration/import` | Import a draft. |

Audit/webhook events: `configuration.published`, `configuration.rolled_back`. The SDK emits `.remoteConfigurationUpdated` when a new snapshot revision changes configuration; clients should compare `revision` and apply new values atomically from the snapshot.

## Boundaries and offline behavior

- Never store credentials, private keys, or server tokens in configuration.
- Configuration targets predefined functionality; do not build an interpreter for downloaded code.
- When the server is unreachable, the last verified configuration values remain in use. If none exist, reads return explicit defaults.
- If a staged publish time passes while the console is off, the revision becomes effective as soon as any request evaluates configuration using current time (no background job required).

Related: [FeatureFlags.md](FeatureFlags.md), [ApplicationSnapshots.md](ApplicationSnapshots.md), [StorageArchitecture.md](StorageArchitecture.md), [Capabilities.md](Capabilities.md).
