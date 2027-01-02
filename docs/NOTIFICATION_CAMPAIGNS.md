# Notification campaigns

One list of "notifications" (campaigns). Each campaign has a reason, a default
message with `{nombre}` and a **fixed** recipient list snapshotted when it is
created. Staff sends each recipient one by one from their own WhatsApp Web
(`wa.me`); the backend only records who sent what and when. Nothing here sends
messages automatically.

Swagger: tag `notification-campaigns` at `/api`. Every endpoint requires the
`Admin` or `Trainer` role: the global auth middleware verifies the token and
`RolesGuard` checks the role (403 otherwise).

### What a Trainer cannot see

A Trainer does not see payment status, so a **payment campaign** (reason
`overdue_payment`, or created with `filters.overdue: true`) does not exist for
them:

- absent from the list, also with `?reason=overdue_payment` (200, empty)
- every route by id answers 404 `Campaign <id> not found`
- creating one answers 403

In the other campaigns `flags.hasPaid` and `filters.overdue` are omitted, and
`flags.lastContact` skips contacts made from a payment campaign.

## Models

`Campaign`: `id, title, reason, messageTemplate, source, filters, periodKey, status, createdBy, createdAt, counts`

- `reason`: `overdue_payment | special_event | inactivity | birthday | first_time | weekly_goal | other`
- `source`: `manual | automatic`
- `filters`: manual only, same shape as the bulk-send screen: `{ searchQ?, withoutPlan?, disabled?, overdue? }`
- `periodKey`: automatic only and unique, e.g. `birthday:2026-12-21`, `overdue_payment:2026-W52`
- `status`: `open | closed`
- `createdBy`: `{ id, name } | null` (null for automatic campaigns)
- `counts`: `{ total, sent, pending, removed }`

`CampaignRecipient`: `id, campaignId, clientId, name, phone, status, sentAt, sentBy, attempts`

- `name` and `phone` (E.164) are snapshots taken when the recipient is added.
- `status`: `pending | sent | removed`
- `attempts`: `[{ at, by: { id, name }, action }]`, action `added | sent | undone | removed | restored`.
  Automatic additions are recorded by `{ id: "system", name: "Sistema" }`.
- One recipient per (campaign, client).

## Endpoints (`/notification-campaigns`)

| Method | Path | Result |
| --- | --- | --- |
| POST | `/` | Body `{ title, reason, messageTemplate, filters? , clientIds? }` (exactly one of `filters`/`clientIds`). Returns `{ campaign, skipped }`. |
| GET | `/` | Query `status, reason, source, from, to` (dates on `createdAt`). Returns `{ items }`, newest first. |
| GET | `/:id` | `{ campaign, recipients }`; each recipient adds `message`, `waLink` and `flags`. |
| POST | `/:id/recipients` | Body `{ clientIds }`. Idempotent. Returns the detail plus `skipped`. |
| POST | `/:id/recipients/:rid/remove` | Pending → removed. Already removed: unchanged. Sent: 409. |
| POST | `/:id/recipients/:rid/restore` | Removed → pending. Otherwise unchanged. |
| POST | `/:id/recipients/:rid/mark-sent` | Pending → sent with `sentAt`/`sentBy`. Already sent: unchanged (200). Removed: 409. |
| POST | `/:id/recipients/:rid/undo-sent` | Within 10 minutes of `sentAt`: back to pending. Later: 409 `Undo window expired`. Not sent: unchanged (200). |
| POST | `/:id/close`, `/:id/reopen` | Sets `status`. |

A closed campaign is read-only: adding recipients, remove, restore, mark-sent
and undo-sent return 409 `Campaign is closed` until it is reopened.

`skipped` uses the bulk-send reasons: `not_found`, `no_phone`, `invalid_phone`,
`duplicate_phone` (a phone already used in the campaign).

Recipient `flags`:

- `hasPaid`: the campaign reason is `overdue_payment` and the client is no longer overdue (`availableDays > 0`).
- `disabled`: the client is disabled or was deleted.
- `lastContact`: `{ sentAt, campaignTitle, sentByName } | null`, the most recent **other** sent
  recipient of the client across all campaigns. The admin warns when it is within
  `RECENT_CONTACT_DAYS` (7).

## Automatic campaigns

Period keys use the America/Montevideo calendar.

| Reason | Generator | Who | Period key |
| --- | --- | --- | --- |
| `inactivity` | daily cron 01:00 | No access for 7 days, enabled, not contacted for inactivity in the last 14 days | `inactivity:YYYY-MM-DD` |
| `birthday` | daily cron 01:00 | Birthday today, enabled, not greeted this year | `birthday:YYYY-MM-DD` |
| `first_time` | daily cron 01:00 and onboarding completion | Registered yesterday (cron, never welcomed before) or just onboarded | `first_time:YYYY-MM-DD` |
| `weekly_goal` | gym access | Completed the plan's weekly attendance | `weekly_goal:YYYY-MM-DD` |
| `overdue_payment` | Mondays 09:00 | Bulk-send `overdue` filter: CLIENT role, enabled, `availableDays <= 0`; only clients with a plan | `overdue_payment:YYYY-Www` |

Each generator creates the campaign of the period with that reason's default
message when it is missing, and appends clients idempotently. The "already
contacted" rules look at both automatic campaigns and legacy notifications.

No campaign is created when none of the clients has a valid phone; the skipped
clients are only counted in the log.

On a successful gym entry the client's `pending` recipients in **open**
`inactivity` automatic campaigns become `removed` (by `Sistema`). They still
count in `total` and can be restored. Sent recipients, closed campaigns and
manual campaigns do not change. A removed recipient still counts for the 14-day
inactivity rule.

## Legacy notifications

Stored `Notification` documents are not migrated or rewritten, and no new ones
are created. The existing cleanups keep running as before: the daily purge of
notifications older than two weeks, the purge of a client's pending
inactivity notifications on a successful gym entry, and the cascade when a
client is deleted. The `/notifications` read endpoints keep working.

These routes are admin-only: `GET /notifications`,
`POST /notifications/:id/mark-sent`, `POST /notifications/:id/undo-sent`,
`POST /notifications/check-inactivity`, and the automatic mass send
(`bulk-send`, `bulk-upload`, `bulk-status`, `test-send` and `/whatsapp`).
`GET /clients/:id/last-contact` is open to Admin and Trainer. It returns the most
recent of the client's campaign sends and old notifications, as does
`clientLastContact` in `GET /notifications`. Undone sends do not count, and a
Trainer does not get the sends of payment campaigns. `reason` is always a label
(`Cumpleaños`, `Evento especial`...), never a campaign reason code.
