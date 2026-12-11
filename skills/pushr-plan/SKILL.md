---
name: pushr-plan
description: Analyze a codebase in depth and recommend where pushr fits — which events are worth a phone notification, which pushr feature fits each one (plain push, priority, replaceKey, actions and replies, approval gates, ack-or-escalate, critical alerts, Live Activities, heartbeats, uptime checks, status pages, webhook adapters, scheduled digests) — then offer to implement the ones the user picks. Use when the user asks "how should I use pushr in this project", "what should I get notified about", "add pushr to my app", "set up pushr for this repo", "where would notifications help", "audit my alerting", "replace my Slack/email alerts with pushr", or installs pushr and wants a starting point.
---

# Plan pushr for a codebase

Read the code, find the moments a person would want to hear about, pick the
right pushr feature for each, and propose a short ranked plan. Implement only
what the user chooses, using the task skills (`pushr-notify`,
`pushr-actions`, `pushr-alerts`, `pushr-live-activities`,
`pushr-heartbeats`, `pushr-types`).

The goal is a few notifications the user is glad to get, not many. A plan
that turns every log line into a push is worse than no plan: the user mutes
the sender and misses the one push that mattered.

## 1. Map the project

Before searching for events, know what you're reading. Spend real effort here;
recommendations built on a skim are generic.

- **Stack and runtimes:** manifests (`package.json`, `pyproject.toml`,
  `go.mod`, `Gemfile`, `Cargo.toml`, `composer.json`), and in a monorepo,
  each workspace.
- **Where it runs:** `vercel.json`, `wrangler.toml`/`wrangler.jsonc`,
  `fly.toml`, `render.yaml`, `Dockerfile`, `docker-compose.yml`, Kubernetes
  manifests, Terraform, `serverless.yml`, `Procfile`, Convex/Supabase/Firebase
  config.
- **Entry points:** HTTP routes and webhook handlers, workers and queue
  consumers, scheduled jobs, CLIs and scripts, CI workflows.
- **Who it serves:** a personal tool, an internal tool, or a product with
  customers. This decides what's worth a push: a solo developer wants deploy
  results; a SaaS owner wants payments and outages.
- **Who receives pushr pushes:** the people who run the project, meaning the
  sender's owner and whoever they share the sender with. pushr isn't a way to
  notify the app's own end users. In a multi-tenant app, a tenant's event
  is worth a push only when the operator would act on it (a customer's
  integration is down, a fraud check blocked a file); per-user reminders stay
  in the app's own channels.
- **Sensitive data:** note the domain. Health, finance, legal, insurance,
  HR, and anything under HIPAA, GLBA, GDPR or PCI means push bodies carry an
  identifier (a file number, an order id), never names, amounts, account
  details or message contents. The detail stays behind the `url`, where the
  app's own login protects it. Lock Screens are public.
- **Existing pushr use:** search for `pushr`, `PUSHR_TOKEN`, `PUSHR_URL`,
  `@pushrsh/sdk`, `pushrsh`, `/notify`, `/heartbeat/`. Build on what's there;
  don't propose duplicates.
- **The app's own notifications first:** in-app notification or activity
  tables, a bell feed, a `notify`/`fanOut`/`createNotification` helper, audit
  logs with severities. The project has already decided what's notable; one
  hook there with a filter (only the blocking kinds) often beats ten
  scattered calls.
- **Existing alerting:** Slack or Discord webhooks, email alerts, PagerDuty,
  Opsgenie, Pushover, ntfy, Telegram bots, healthchecks.io, Cronitor,
  UptimeRobot. Each is a candidate to move to or mirror into pushr, and shows
  what the user already cares about.

If you're connected to pushr over MCP, call the `monitors` tool to see which
heartbeats and uptime checks already exist.

## 2. Find the events

Sweep with the patterns in [signals.md](signals.md), category by category.
A match is a lead, not a finding: open the file and read enough to answer, for
each candidate:

1. **What happens**, in one line, in the user's words ("a customer's card is
   declined on renewal").
2. **When and how often**: per request, per job run, per day. Estimate
   pushes per month.
3. **Who needs to know, and how fast**: now, today, or never.
4. **What they'd do next**: open a page, approve, retry, roll back, nothing.
   If the answer is "nothing", it's a log line, not a push.
5. **Where to hook in**: the exact function and `file:line` where the outcome
   is known (after the payment fails, not where it's attempted).
6. **Whether that spot can make a network call.** A Convex mutation or a
   database transaction can't: schedule an action
   (`ctx.scheduler.runAfter(0, …)`) or write to an outbox. In Workers and
   serverless handlers, send in `waitUntil`/`after()` so the response isn't
   held up. In a hot path, queue it.

Read the error paths, not just the happy path: `catch` blocks, failure
branches of webhook handlers, retry exhaustion, dead-letter queues. The
best pushes usually live there.

## 3. Pick the feature

Walk this list top to bottom for each event and take the first match:

| Question | Feature | Why |
| -------- | ------- | --- |
| Is the risk that something **stops happening** (a cron, backup, worker, sync, a remote agent that checks in), and would someone act if it did? | **Heartbeat** (`pushr-heartbeats`) | Silent while healthy, one alert when a run is missed or fails, one on recovery. Never a push per successful run. A job nobody depends on gets nothing. |
| Is it a **public URL** being up? | **Uptime check**; a **status page** if customers would look | No code in the app at all. |
| Does a **supported provider** already emit it (GitHub, Sentry, Grafana, Stripe, Vercel, Uptime Kuma)? | **Webhook adapter** (`pushr-alerts`) | Paste a URL into the provider. Write code only when the adapter's push isn't specific enough. |
| Does it **run for more than a minute** with measurable progress (deploy, migration, import, backup, training run, batch)? | **Live Activity** (`pushr-live-activities`) | Live progress on the Lock Screen instead of a stream of pushes. Pair with one push for the outcome. |
| Does someone need to **decide** (approve, deny, retry, roll back, refund)? | **Actions** (`pushr-actions`); a **reply** when the answer is text; an **approval gate** when a job waits on it | Answered from the notification, without opening a laptop. |
| Must it **not be missed** (prod down, payments failing, data loss)? | `priority: "high"` + **`ack`** (`pushr-alerts`); **on-call** if a team shares the sender; **critical** only for genuine emergencies | Re-alerts until someone opens it. |
| Does the **same thing change state** repeatedly (a deploy's stage, disk usage, a queue's depth, an order's status)? | **`replaceKey`** on every push | The Lock Screen shows the current state; the feed keeps the timeline. Alert and recovery share a key. |
| Is it **useful but not urgent**, or frequent? | `priority: "low"`, or a **daily digest** with `deliverAt` | Lands quietly; a summary beats twenty pings. |
| Otherwise | **Plain push** (`pushr-notify`), `normal` priority, with a `url` to where they'd act | |

Then set the details:

- **Priority:** `low` for FYIs and digests, `normal` for most things, `high`
  only when someone should act soon. More than one or two `high` sources in a
  plan is a smell.
- **`url`:** every push links to where the user would go next: the run, the
  order, the dashboard, the PR.
- **Idempotency:** anything sent from a retried job or webhook gets an
  `Idempotency-Key` derived from the event (`stripe-evt_123`), so a retry never
  pushes twice.
- **Transitions, not polls:** push on failed → recovered, not on every check.

## 4. Budget the noise

Add up the estimated pushes per month. Code alone can't tell you real
volumes: base estimates on what the code shows (per run, per order, per
tenant), mark them as assumptions, and if a number decides the plan (push
each one, or a digest?), ask the user for a rough scale, such as orders a
day or how many tenants. pushr cloud Free is 1,000 pushes a
month and 1 sender; Pro is 10,000 and unlimited senders. Heartbeat and
uptime alerts don't count toward the quota. Self-hosted servers have no quota.

- Anything over about **5 a day at `normal`** gets downgraded to `low`, a
  digest, or a threshold ("only orders over $500").
- **Per-request events** (every signup, every API error) are never pushed
  one by one. Push a threshold or rate ("error rate over 5% for 5 minutes"),
  or a daily count.
- Suggest **one sender per concern** (Deploys, Payments, Monitoring) on Pro, so
  the user can mute or share one without the others. On Free, one sender for
  everything.

## 5. Present the plan

Write the plan in this shape, and stop for the user's choice before writing
any code:

```markdown
## pushr plan for <project>

<One or two sentences: what the project is, and what matters most to hear about.>

### Recommended

1. **<Use case in the user's words>** · <Feature> · <priority>
   - **Where:** `path/to/file.ts:42`, <function>, <when it fires>. Or **No code:** configure at <GitHub repo settings › Webhooks, the app's Monitors tab, …>
   - **Push:** "<example title>" · "<example body>" → <where the url goes>
   - **Why this type:** <one line: why heartbeat/actions/Live Activity/etc. over a plain push>
   - **Volume:** ~<n>/month (<assumed / from the user>) · **Effort:** <minutes / an hour / half a day>
   - **You'll need to:** <setup outside the code, if any: create the sender, paste a webhook URL, add a health route first>

2. ...

### Also worth it

<Same shape, shorter. Lower value or more effort.>

### Considered and skipped

- <Event> (`file:line`): <why not: too frequent, nobody acts on it, already covered by X>

**Total:** ~<n> pushes/month. **Senders:** <the ones you'd create, e.g. Deploys, Payments; one on Free>. <Fits Free / needs Pro for X.>
```

Rules for the plan:

- **At most five recommended.** Rank by value to the user over effort. The
  first item should be the one they'd miss most.
- **Every item cites real code**, or says exactly where to configure it when
  it needs no code (a webhook adapter, an uptime check). Generic advice ("add
  error notifications") is not a finding.
- **Show at least two kinds of feature** when the code supports it. If
  everything is a plain push, look again for a heartbeat, a long job, or a
  decision.
- **Always include "Considered and skipped".** It shows the analysis was deep
  and stops the user wondering why an obvious event is missing.
- **Zero-code items first** (webhook adapters, uptime checks): the user can
  have them working in a minute.

Then ask which to implement. Offer "all recommended" as the default.

## 6. Implement the chosen items

For each item the user picks, follow its task skill. Across all of them:

- **One small helper**, not scattered `fetch` calls: the SDK
  (`@pushrsh/sdk`) in TypeScript, or the copied client from `pushr-types`
  when the user doesn't want a dependency. Match the codebase's existing
  patterns for HTTP clients, config and logging.
- **Config from the environment:** `PUSHR_URL` and `PUSHR_TOKEN` (one token
  per sender if several), added to `.env.example` and the deploy platform's
  secrets list. Never commit a token.
- **Never let a push break the app:** send after the work is done, catch and
  log failures, and don't block a request on pushr. Use a short timeout.
- **Tests:** follow the project's conventions. Mock the helper and assert the
  push is sent on the failure path and not on the success path.
- **Setup steps the code can't do** (creating senders in the app, pasting a
  webhook URL into Stripe, allowing critical alerts): list them at the end,
  numbered, with where to click.
- **Verify:** ask before sending a real test push to the user's phone. If
  connected over MCP, offer the `notify` tool for a test.

Finish with what was added, file by file, and the setup steps left for the
user.
