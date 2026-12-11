---
name: pushr-alerts
description: Set up urgent, on-call style alerting with pushr: priorities that break through Focus, ack-or-escalate pushes that re-alert until acknowledged, on-call rotations that escalate from one teammate to the next, critical alerts that ring through mute, quiet hours, and webhook adapters that turn GitHub, Sentry, Grafana, Stripe, Vercel and Uptime Kuma events into pushes without code. Use when the user asks to "page me", "wake me up if prod goes down", "keep alerting until I respond", "on-call alerts", "escalate to my teammate", "ring even on silent", "forward GitHub/Sentry/Grafana/Stripe/Vercel/Uptime Kuma to pushr", "tell me when a payment fails", or "don't bother me at night unless it's critical".
---

# Alerts, escalation and webhooks with pushr

Sending basics are in the `pushr-notify` skill. Full reference:
https://pushr.sh/llms-full.txt

## Match the urgency

| Situation | Send |
| --------- | ---- |
| FYI, can wait for the next time they look | `priority: "low"` |
| Should see it, no rush | default (normal) |
| Needs attention soon, even in Focus | `priority: "high"` (time-sensitive) |
| Must not be missed until someone responds | `priority: "high"` + `ack` |

Escalate on state *transitions* (healthy → down), send a matching
"recovered" push at normal priority, and don't repeat while the state holds.
Give the alert and its recovery the same `replaceKey` (e.g.
`"api-prod-health"`): the recovery then replaces the alert on the Lock
Screen instead of leaving a stale "down" behind, the feed keeps both as a
timeline, and any `ack` loop on the alert stops once it's replaced.

To be alerted when a scheduled job *doesn't run*, use a heartbeat instead of
sending pushes yourself: see the `pushr-heartbeats` skill.

## Ack-or-escalate

```json
{
  "title": "api-prod is down",
  "body": "5xx rate 38% across 3 regions",
  "priority": "high",
  "url": "https://status.example.com/incidents/91",
  "ack": { "timeoutSec": 120, "maxAttempts": 5 }
}
```

- `timeoutSec` (10–86400): seconds between re-pushes.
- `maxAttempts` (integer 1–20): re-pushes **after** the first send. `5` means up to 6 pushes.
- Re-pushes are time-sensitive and ignore quiet hours. A **muted** sender stays silent.
- Tapping the notification, or opening its `url`, acknowledges it and stops the loop.
- Unacknowledged pushes sit at the top of the pushr feed with an "ack needed" badge.
- With `deliverAt`, the ack timer starts from the delivery time.

CLI: `pushrsh "api-prod is down" "5xx 38%" -p high --ack 120/5`.

Pick `timeoutSec` from how long a response may reasonably take (60–300 s
for paging), and `maxAttempts` so the total window matches your escalation
policy (e.g. 120 s × 5 ≈ 10 minutes). After the last attempt pushr stops;
if you need a second person, escalate from your own system.

## On-call escalation (set by the sender's owner)

If the sender is shared, its owner can set an on-call rotation in the
app (sender → **On-call**, Pro on pushr cloud). Then an urgent push (one
with `ack`, or priority 7+) reaches the first person on call only, and one
more person each unacknowledged round, instead of everyone at once.

- Rounds wait `ack.timeoutSec`, or the sender's **Escalate after** (1–60 min)
  when the push has no `ack`; pushr extends the ack loop to reach everyone.
- Acknowledging on any phone stops it; weekly rotation moves who's first.
- The request doesn't change: send `ack` and `priority: "high"` as usual and
  let the sender's settings decide who gets paged. Don't build your own
  rotation in the sender.

## Critical alerts (allowed by the sender's owner)

`"critical": true` asks for an iOS critical alert, which plays its sound even
on mute and in Do Not Disturb. It only takes effect where the sender's
owner set **Critical alerts** to *Marked critical* (or *All urgent*, which
also covers every `ack`/priority 7+ push) and the phone granted permission;
otherwise it's an ordinary push. Reserve it for things that justify waking
someone through silent: safety, data loss, a production outage. Critical
alerts ignore quiet hours; a muted sender stays silent. iOS rings through mute
only once Apple has approved pushr's entitlement; until then they arrive as
time-sensitive. On Android they use pushr's "Critical alerts" channel, which
sounds as an alarm and rings through Do Not Disturb once the user lets that
channel override it.

```json
{ "title": "Freezer above -10°C", "body": "Walk-in #2 · 4°C", "priority": "high", "critical": true, "ack": { "timeoutSec": 120, "maxAttempts": 5 } }
```

## Quiet hours and mutes (set by the user in the app)

- **Quiet hours** (per sender, Pro on pushr cloud): pushes arrive
  passively during the window, except ones with `ack`.
- **Mute** (per sender): nothing alerts, ack included; pushes still land in the feed.

These are the user's controls; senders don't override them. If the user
wants night-time silence except emergencies, tell them to set quiet hours
and send emergencies with `ack`.

## Webhook adapters (no code)

Point a provider's webhook at pushr. Auth is the sender token, as a
header or in the URL:

```
$PUSHR_URL/hooks/github?token=$PUSHR_TOKEN
$PUSHR_URL/hooks/sentry?token=$PUSHR_TOKEN
$PUSHR_URL/hooks/grafana?token=$PUSHR_TOKEN
$PUSHR_URL/hooks/stripe?token=$PUSHR_TOKEN
$PUSHR_URL/hooks/vercel?token=$PUSHR_TOKEN
$PUSHR_URL/hooks/uptime-kuma?token=$PUSHR_TOKEN
$PUSHR_URL/hooks/custom?token=$PUSHR_TOKEN
```

Prefer `Authorization: Bearer $PUSHR_TOKEN` where the provider allows custom
headers: a token in the query string can end up in the provider's logs.
Treat the URL as a secret either way.

### GitHub

Repo or org → Settings → Webhooks → payload URL above, content type
`application/json`. What gets pushed:

| Event | Sent when | Priority |
| ----- | --------- | -------- |
| `push` | Always | 5 |
| `pull_request` | Opened, reopened, ready for review, closed/merged | 6 when opened, else 5 |
| `issues` | Opened or reopened | 5 |
| `release` | Published | 7 |
| `workflow_run`, `check_run` | Failed or timed out (successes are ignored) | 8 |
| `deployment_status` | Finished | 8 on failure/error, else 6 |
| Any other event | Always | 5 |

Subscribe only to the events the user cares about (often just
`workflow_run` + `release`). Ignored events get `200 { ignored: true }`.

### Sentry

Internal Integration (or legacy webhook plugin) → webhook URL above. Level
→ priority: `debug` 2, `info` 4, `warning`/`warn` 6, `error` 8, `fatal` 9,
anything else 5.

### Grafana

Alerting → Contact points → Webhook → URL above. One push per alert batch,
titled `<ruleName> (<n> firing)`, and `<ruleName> resolved` at priority 4
when it clears. Severity label → priority: `info` 5, `warning` 6,
`high`/`error` 8, `critical`/`emergency` 9, anything else 6. Grafana doesn't
sign payloads, so the token is the only authentication.

### Stripe

Developers → Webhooks → Add endpoint → URL above; subscribe only to the
events wanted. Amounts are formatted in the event's currency; test-mode events
say "(test)". Payments, checkouts, paid invoices, refunds and subscriptions 5;
failed payments 7; new disputes and failed payouts 8; any other event 4,
titled after its type.

### Vercel

Team Settings → Webhooks → Create Webhook → URL above, with the deployment
events. `deployment.error` is 8 for production and 6 for previews; succeeded,
ready and promoted 5; created and canceled 4. The body is the commit message
and branch, and the push links to the deployment.

### Uptime Kuma

Settings → Notifications → Webhook, Request Body `application/json`, URL
above. "{name} is down" 8 with Kuma's message; "is up" 5 with the response
time; "is pending" 6; "is in maintenance" 4. Not signed, so the token is the
only authentication.

### Anything else

`/hooks/custom` takes JSON, a form or plain text with a `title` and a `body`
(or `subject`, `message`, `text`, `content`). If the service's payload can't be
changed, put URL-encoded words in the address, with fields filled in:
`&title=Order {{name}}&body=From {{customer.name}}`. The server's `/healthz`
must list `customHook`.

### Signing secrets

GitHub (`X-Hub-Signature-256`, `sha256=<hex>`), Sentry
(`Sentry-Hook-Signature`, hex), Stripe (`Stripe-Signature`,
`t=<unix>,v1=<hex>`, refused after 5 minutes) and Vercel
(`x-vercel-signature`, HMAC-SHA1 hex) can sign deliveries. Set the same secret in
the provider and in pushr (sender → **API & token** → **Webhook
integrations**); unsigned or mismatched deliveries then get
`401 { "error": "Invalid signature" }`.

Adapters return `202 { id, scheduledFor: null }` when a push is queued and
`200 { ignored: true, provider }` when an event is skipped. Errors match
`/notify`, except there's no `409`: adapters take no `Idempotency-Key`.

## Need richer alerts than an adapter gives?

Send your own `POST /notify` from a small relay (a Worker or function that
receives the provider webhook), so you control the title, priority, `url`,
`ack` and `actions` (for example an "Acknowledge in PagerDuty" callback; see
the `pushr-actions` skill).
