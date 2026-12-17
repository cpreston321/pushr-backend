# Changelog

Releases of the self-hosted pushr backend. `/healthz` reports the version your
server runs. Each release keeps released pushr apps working: changes are
additive, and new features show in the app only on servers that list them in
`/healthz`.

To update:

```bash
git pull
bun install
bun run deploy
```

## 1.2.1

Account security for the newest pushr app: two-step verification, a list of
signed-in sessions, and email when an account changes. Older apps keep
working, and the new screens show only on servers that list them in
`/healthz`.

`bun run deploy` installs the Resend component; there's nothing to set. To
stop mailing addresses that bounce, point a Resend webhook at
`<site URL>/resend-webhook` with every `email.*` event and set
`RESEND_WEBHOOK_SECRET` to its signing secret.

### Added

- **Two-step verification** (`twoFactor`, `backupCodesLeft`). Password
  accounts can turn on codes from an authenticator app, with ten backup
  codes. Ten wrong codes in a row lock code entry for an hour.
- **Signed-in sessions** (`sessions`): each one named by its device or
  browser, signed out one at a time or all the others at once.
- **Security emails** when two-step verification is turned off, a backup
  code is used, Apple or Google is linked, or code entry locks. They have
  their own sending budget, so resets or invites aimed at an address can't
  crowd them out.
- **Bounce handling** through the Resend component: an address that bounces
  gets no more email, and one that reports spam gets only security and
  recovery mail.
- `accountRecovery:removeTwoFactor` (`bunx convex run`) turns two-step
  verification off for someone who lost their authenticator and backup codes.
  The account is emailed.
- `setReadMany` (`readMany`), clearing newest first (`clearNewestFirst`),
  recent unread (`unreadRecent`) and a sender's monitors on their own
  (`monitorsByApp`), which the newest app uses to answer faster.

### Changed

- Deleting an account needs a recent password, Apple or Google
  confirmation, or a fresh sign-in.
- Resetting a password signs out every session.
- Sender descriptions are 140 characters at most when set or changed; longer
  ones already saved are kept.
- Groups in a sender layout can be folded.
- Password-reset and verification links redirect only to `pushr://`, not
  Expo Go's `exp://`.

### Fixed

- Logo downloads and action callbacks connect only to the public address they
  checked, so a host can't pass the check and then point at a private one.
- A member removed from a shared sender stops getting its Live Activity
  updates, and members see only their own phones' deliveries.

## 1.2.0

Brings the backend up to the newest pushr app: groups, This week, profile
photos, recent requests and pushr's own notices. Older apps keep working, and
each new screen shows only on servers that list its feature in `/healthz`.

`bun run deploy` installs the new rate-limiter component; there's nothing to
set.

### Added

- **Groups and order for senders** (`appLayout`). Each person's groups and
  sort are saved on the server, cover shared senders and sync between the app
  and the dashboard.
- **This week** (`week`): the last seven days as a story in the app.
- **Profile photos** (`profilePhoto`), chosen in the app or dashboard, redrawn
  at 512px without location data, and deleted when replaced, removed or with
  the account. A Google sign-in's photo is used until someone picks one.
  Clients can no longer set an image address themselves.
- **Recent requests** (`requestLog`): the last 50 requests to each sender's
  `/notify` and `/hooks/*` address, delivered or not, with what was sent (the
  token hidden) and why it didn't become a push.
- **`/hooks/custom`** (`customHook`) for anything without its own adapter.
  The title and body come from the address (`&title=Order {{name}}`), else
  from the usual fields, else the push lists what arrived.
- **pushr's own notices** (`pushrNotices`). A built-in pushr sender tells the
  owner when a sender that pushed regularly goes quiet, once a day at most
  (cron at 14:00 UTC). Settings → From pushr turns it off.
- **Clearing read pushes** (`readCleanup`): delete read pushes after a set
  number of days, or `smart` (routine ones after a day). Swept four times a
  day.
- **Muting a shared sender for yourself** (`personalMute`), **a sender's
  week of activity and details** (`appActivity`, `appDetail`), and hiding the
  badge on a status page (`statusBadge`).
- **Rate limits** on what costs something outside the database: requests to
  other servers, pushes and emails to other people, and stored files. Sized so
  nobody using the app meets one.

### Changed

- Uploaded logos on a plain background are re-padded so they sit inside the
  round avatar.
- Deleting an account hands the server to the oldest remaining account when
  its last owner leaves, and deletes a monitor's incidents past the first 500.
- Sign-up from an invite keeps the invite.
- The docs and emails say "sender" rather than "source app".

## 1.1.0

pushr's Android app is out. Update your server to 1.1.0 before people on it
install the Android app: 1.0.0 already sends to Android, but there its pushes
can wait minutes on an idle phone, live updates show as blank notifications,
and notifications with a logo lose their action buttons.

### Android app support

- Pushes to Android go out at high FCM priority, so an idle phone shows them
  within seconds. The notification channel still decides how loud each one is.
- Live updates reach Android as data-only pushes, which the app draws as an
  ongoing progress notification.
- The sender's logo goes to Android in the push's data rather than as an image
  attachment, so the app draws the notification itself, with the logo as the
  sender and its action buttons. iOS is unchanged.
- **Sign in with Google,** **off unless you turn it on.** The Android app signs
  in through pushr's Google project, so as with Apple, every server sees the
  same Google identity for a person. To allow it, set both:

  ```bash
  bunx convex env set GOOGLE_SIGN_IN enabled
  bunx convex env set GOOGLE_CLIENT_ID <pushr's Web client ID>
  ```

  `/healthz` then reports `googleSignIn: true` and the client ID, and the app
  offers the Google button. A Google sign-in joins an existing account with the
  same email only once that account's email is confirmed.

### Added

- **Stripe, Vercel and Uptime Kuma webhooks** at `/hooks/stripe`,
  `/hooks/vercel` and `/hooks/uptime-kuma`. Each event arrives as a push
  written for it, linked to the payment, deployment or monitor. Set the
  signing secret in the app (an app's API & token sheet) and Stripe's
  `Stripe-Signature` (with a 5-minute window) and Vercel's
  `x-vercel-signature` are checked. Uptime Kuma sends the app's token in the
  URL. `/healthz` lists `hooks-stripe-vercel-kuma`, and the app shows these
  providers only on servers that list it.

- `PUSH_POOL_PARALLELISM` sets how many deliveries run at once (default 10).
  The rest queue. Raise it only within your Convex backend's limit on
  concurrent actions, or deliveries crowd out the HTTP routes.

### Changed

- **Bursts of pushes from one app** are delivered in full. The per-minute rate
  limit and the monthly count are split across rows, so around 100 pushes at
  once no longer conflict and fail with 500s. Limits stay exact.
- **A push is never stored without its delivery.** Delivery, forwarders and the
  first acknowledgement check are scheduled in the same transaction as the
  push, so it starts one step sooner after the request.
- Invite and password emails, and the AI agent tools, say "your phone" rather
  than "your iPhone".

## 1.0.0

The first release.
