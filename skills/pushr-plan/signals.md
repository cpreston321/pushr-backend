# Signals: where pushr-worthy events hide

Search patterns per category for step 2 of `pushr-plan`. Run them with
`rg -n -i` (or `git grep -n -i -E`), skipping `node_modules`, `vendor`,
`dist`, `build`, lockfiles and generated code. A match is a lead: open the
file and confirm what happens, how often, and who'd act.

Each category lists the usual best feature. The decision table in `SKILL.md`
has the final say.

## Deploys and CI

| Look for | Pattern |
| -------- | ------- |
| GitHub Actions | `.github/workflows/*.yml`: `on: (push\|release\|workflow_dispatch\|schedule)`, job names with `deploy\|release\|publish` |
| Other CI | `.gitlab-ci.yml`, `.circleci/config.yml`, `bitbucket-pipelines.yml`, `Jenkinsfile`, `.buildkite/` |
| Deploy scripts | `deploy\|release\|publish\|rollout\|migrate` in `scripts/`, `Makefile`, `justfile`, `package.json` scripts |
| Platform deploys | `vercel.json`, `wrangler.toml\|wrangler.jsonc`, `fly.toml`, `render.yaml`, `netlify.toml`, `app.yaml`, `eas.json` |

**Usually:** the GitHub or Vercel **webhook adapter** for "deploy failed".
For a deploy over a minute, a **Live Activity** with stages
(build → migrate → rollout) and one outcome push sharing a `replaceKey`.
A manual production step (`environment: production` with reviewers,
`workflow_dispatch` gates) is an **approval** with actions.
Skip: pushes for every successful CI run on every branch.

## Scheduled jobs

| Look for | Pattern |
| -------- | ------- |
| Crontabs | `crontab`, `*.cron`, `/etc/cron.d`, lines matching `^[0-9*/,-]+ [0-9*/,-]+ ` |
| Platform crons | `"crons"` in `vercel.json`, `[triggers] crons` in wrangler, `crons.ts` (Convex), `schedule:` in GitHub Actions, `CronJob` (Kubernetes), `pg_cron`, Cloud Scheduler, EventBridge |
| In-process schedulers | `node-cron`, `cron.schedule`, `Bree`, `agenda`, `@nestjs/schedule\|@Cron(`, `APScheduler`, `celery beat\|beat_schedule`, `sidekiq-cron\|sidekiq-scheduler`, `whenever`, `robfig/cron`, `Laravel \$schedule` |
| Backups | `backup\|pg_dump\|mysqldump\|restic\|borg\|rclone\|rsync\|snapshot` |

**Usually:** a **heartbeat** per job, named after it, with `/start` and
`/fail` if the job can report them. Backups always deserve one.
Skip: a push on every successful run (that's what the heartbeat's silence means).

## Background work and queues

| Look for | Pattern |
| -------- | ------- |
| Queues | `BullMQ\|bull\|bee-queue\|Queue(`, `celery\|@shared_task\|@app.task`, `sidekiq\|perform_async`, `rq\|dramatiq\|huey`, `SQS\|sqs.receiveMessage`, `PubSub`, `kafka`, `amqplib\|RabbitMQ`, Cloudflare `queue(`, `inngest\|trigger.dev\|temporal` |
| Retry exhaustion | `attemptsMade\|maxRetries\|max_retries\|retry_count\|failed_permanently\|dead.?letter\|DLQ\|on_failure\|sidekiq_retries_exhausted` |
| Long-running workers | `while (true)\|while True\|for {` loops with sleep, `setInterval`, process supervisors (`pm2`, `systemd`, `supervisord`) |

**Usually:** a push when a job **exhausts its retries** (`high` if it's
customer-facing, with a Retry action when the job can be re-run), a
**heartbeat** for a worker that must stay alive, and a threshold alert on
queue depth with a `replaceKey`.
Skip: individual job failures that will be retried.

## Payments and money

| Look for | Pattern |
| -------- | ------- |
| Stripe | `stripe.webhooks.constructEvent\|Stripe-Signature`, `invoice.payment_failed\|charge.failed\|charge.dispute.created\|customer.subscription.deleted\|checkout.session.completed` |
| Others | `paddle\|lemonsqueezy\|chargebee\|braintree\|adyen\|square\|paypal\|revenuecat\|razorpay\|mollie` webhook handlers |
| Refunds and payouts | `refund\|payout\|chargeback\|dispute` |

**Usually:** the **Stripe adapter** if Stripe is all there is. Otherwise:
dispute or chargeback → `high` + `ack`. Failed renewal → `normal` with a
link to the customer. New sale → `normal`, or a `low` daily total once there
are more than a few a day. A refund over a limit, needing a person → **actions**
(Approve / Deny).

## Errors, health and incidents

| Look for | Pattern |
| -------- | ------- |
| Error tracking | `Sentry.init\|sentry_sdk\|@sentry/`, `Bugsnag`, `Rollbar`, `Honeybadger`, `Datadog`, `newrelic` |
| Global handlers | `app.onError\|errorHandler\|process.on\('uncaughtException'\|unhandledRejection\|@app.exception_handler\|rescue_from\|panic\|recover()` |
| Health routes | `/health\|/healthz\|/ready\|/status\|/ping` routes |
| Metrics and alerts | `prometheus\|alertmanager\|grafana`, `cloudwatch` alarms |
| Circuit breakers and fallbacks | `circuit\|fallback\|degraded\|failover` |

**Usually:** **Sentry** or **Grafana adapter** where those exist. An
**uptime check** on each public health route, with a `keyword` only a
healthy response contains. A **status page** if the product has customers.
A rate-based alert from the global handler ("5xx above 5% for 5 minutes"),
`high` + `ack`, alert and recovery sharing a `replaceKey`.
Skip: a push per exception.

## Liveness the app already tracks

| Look for | Pattern |
| -------- | ------- |
| Check-in fields | `lastSeen\|last_seen\|lastHeartbeat\|last_heartbeat\|lastPing\|lastCheckIn\|lastActive` |
| Staleness rules | `stale\|STALE_AFTER\|offline\|timeout.*ms\|isOnline\|connected` |
| Remote agents and devices | agent or device registration routes, `/checkin\|/heartbeat\|/ping` handlers the app serves itself |

These are often the best finding in a codebase: the app already knows
something went silent, but only shows it as a badge on a dashboard nobody is
watching. **Usually:** a **heartbeat** per agent or integration, pinged from
the check-in handler, so pushr alerts when it's missed and when it recovers.

## Fraud, compliance and blockers

| Look for | Pattern |
| -------- | ------- |
| Fraud and risk | `fraud\|risk.?score\|suspicious\|mismatch\|sanction\|aml\|kyc\|velocity` |
| Blocking findings | `severity.*(block\|critical)\|blocker\|must_review\|hold\|freeze\|quarantine` |
| Compliance deadlines | `deadline\|expires\|due_at\|sla\|breach` |

**Usually:** `high` + `ack` with an Open action for a blocker that has to be
cleared before money or data moves; keep the body to an identifier (see
"Sensitive data" in `SKILL.md`). Warnings and informational findings stay in
the app.

## Data jobs and long tasks

| Look for | Pattern |
| -------- | ------- |
| Migrations | `migrations/`, `prisma migrate\|drizzle-kit\|alembic\|knex migrate\|rails db:migrate\|goose\|flyway\|atlas` |
| Imports, exports, ETL | `import\|export\|etl\|sync\|backfill\|reindex\|seed` scripts, `dbt`, `airflow\|dagster\|prefect` |
| ML and media | `train\|epoch\|fine.?tune\|checkpoint`, `torch\|tensorflow\|transformers`, `ffmpeg\|transcode\|render` |
| Progress already tracked | `progress\|percent\|tqdm\|ora\|cli-progress\|processed / total` |

**Usually:** a **Live Activity** where progress is already computed (it's a
few lines to forward it), plus one outcome push. A **heartbeat** if it runs
on a schedule.

## Decisions and approvals

| Look for | Pattern |
| -------- | ------- |
| Manual gates | `approve\|approval\|pending_review\|requires_review\|moderation\|manual` |
| Admin actions | admin routes, `isAdmin\|role === 'admin'`, back-office tools, Retool or internal dashboards |
| Human-in-the-loop AI | agents or LLM pipelines with `confirm\|human\|review` steps, tool calls with side effects |
| Waitlists and access | `waitlist\|invite\|access_request\|beta` |

**Usually:** **actions**: callback buttons (Approve / Reject), a
**reply** where the answer is text, and an **approval gate** with a timeout
and a safe default when a job waits. Add `ack` when the decision blocks
something important.

## Product and business events

| Look for | Pattern |
| -------- | ------- |
| Signups | `signUp\|register\|createUser\|onUserCreated\|user.created` |
| Big moments | first purchase, plan upgrades, cancellations, enterprise leads, contact forms (`contact\|lead\|demo request`) |
| Feedback | `feedback\|support\|ticket\|NPS\|review` |
| Limits | `quota\|limit exceeded\|usage` |

**Usually:** `normal` for rare and valuable (an enterprise lead, a
cancellation with a reason), `low` or a daily digest for frequent
(signups). Contact forms and feedback get a **reply** action when the user
would answer from their phone.
Skip: a push per signup once there are more than a handful a day.

## Infrastructure and resources

| Look for | Pattern |
| -------- | ------- |
| Disk, memory, certificates | `df\|disk\|inode`, `memory\|oom`, `certbot\|cert-manager\|letsencrypt\|expires` |
| Home lab and self-hosting | `docker-compose.yml` with many services, `proxmox\|truenas\|unraid\|home.?assistant\|nas` |
| Uptime Kuma | `uptime-kuma` |
| Cost | `budget\|billing alert\|spend` |

**Usually:** threshold alerts with a `replaceKey` per resource
(`disk-db-1`), `high` past a hard limit; certificate expiry as a scheduled
`normal` push a week before; the **Uptime Kuma adapter** where it runs.

## Existing notification channels

| Look for | Pattern |
| -------- | ------- |
| In-app notifications | `notifications` tables, `createNotification\|fanOut\|notifyUser\|addActivity\|bell`, activity or audit logs with a `severity`/`level` |
| Chat | `hooks.slack.com\|chat.postMessage\|discord.com/api/webhooks\|api.telegram.org\|webhook.office.com` |
| Email alerts | `sendMail\|nodemailer\|resend\|postmark\|sendgrid\|ses` near `alert\|error\|failed` |
| Paging and push | `pagerduty\|opsgenie\|pushover\|ntfy\|gotify\|pushbullet` |
| Monitoring services | `healthchecks.io\|hc-ping\|cronitor\|uptimerobot\|betterstack\|statuspage` |

**Usually:** each one is a candidate to move to pushr (or mirror into it).
Read what each sends and reuse that judgment, but fix the noise: a Slack
channel that gets everything usually needs only its failures pushed.

## CLIs and local scripts

| Look for | Pattern |
| -------- | ------- |
| Long local commands | `scripts/` with builds, renders, scrapes, bulk operations; `Makefile` targets the user runs and waits on |
| Developer workflows | test suites over a few minutes, `docker build`, model downloads |

**Usually:** the `pushrsh` CLI around the command (`… && pushrsh "Done" …`)
or a heartbeat-style `/start` and `/fail` wrapper. A one-line change the user
can use today.
