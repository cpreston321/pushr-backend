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
