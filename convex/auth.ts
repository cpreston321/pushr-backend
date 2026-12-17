import { createClient } from '@convex-dev/better-auth';
import { convex, crossDomain } from '@convex-dev/better-auth/plugins';
import type { GenericCtx } from '@convex-dev/better-auth/utils';
import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { decodeJwt } from 'jose';
import { nonceIsForServer } from './lib/appleNonce';
import { googlePhotoUrl } from './lib/googlePhoto';
import { components, internal } from './_generated/api';
import type { DataModel } from './_generated/dataModel';
import authConfig from './auth.config';
import schema from './betterAuth/schema';
import { kindOf, passwordChangedEmail, resetPasswordEmail, verifyEmailEmail, welcomeEmail, type Email } from './lib/email';
import { SELF_HOSTED } from './lib/deployment';
import { appleSignInEnabled, googleClientId } from './lib/features';
import { twoFactor } from 'better-auth/plugins';
import { deviceNameFrom, pushrAccount } from './lib/accountSecurity';

const DASHBOARD_URL = process.env.DASHBOARD_URL ?? 'https://app.pushr.sh';

/**
 * Whether a password account must confirm its email before it can sign in
 * (Apple and Google confirm theirs). Off unless REQUIRE_EMAIL_VERIFICATION is
 * "true": apps before 1.3 don't expect a sign-up without a session, so turn it
 * on once those have mostly updated. Never on a self-hosted server, which may
 * have no way to send email.
 */
function confirmFirst(): boolean {
  return !SELF_HOSTED && process.env.REQUIRE_EMAIL_VERIFICATION === 'true';
}

export const authComponent = createClient<DataModel, typeof schema>(components.betterAuth, {
  local: { schema },
  verbose: false
});

export const createAuthOptions = (ctx: GenericCtx<DataModel>) => ({
  appName: 'pushr',
  baseURL: process.env.SITE_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  // Better Auth blocks requests whose Origin isn't on this list, and only
  // redirects (password-reset and verification links) to these. Every app
  // build sends `pushr://` (lib/backend.ts); `pushr://*` lets its own links
  // through. No `exp://*`: that scheme is Expo Go's, which loads whatever host
  // the link names, so a reset link could be pointed at someone else's.
  // appleid.apple.com: Sign in with Apple posts back from Apple's origin.
  // pushr.sh: where emailed verification links land afterwards.
  // DASHBOARD_URL: the web dashboard (app.pushr.sh), on any server.
  trustedOrigins: [
    process.env.SITE_URL!,
    'pushr://',
    'pushr://*',
    'https://appleid.apple.com',
    'https://pushr.sh',
    DASHBOARD_URL,
    ...(process.env.WEB_ORIGIN ? [process.env.WEB_ORIGIN] : []),
  ],
  database: authComponent.adapter(ctx),
  emailAndPassword: {
    enabled: true,
    // Verification is soft: unverified accounts can sign in, and only the
    // actions that trust the address (claiming invites, admin Pro) or reach
    // other people and servers (inviting, uptime checks) require it.
    requireEmailVerification: confirmFirst(),
    resetPasswordTokenExpiresIn: 60 * 60,
    // Whoever had the old password is signed out too, not just left with it changed.
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      await queueEmail(ctx, resetPasswordEmail(user.email, url));
    },
    onPasswordReset: async ({ user }) => {
      await queueEmail(ctx, passwordChangedEmail(user.email, 'reset'));
    }
  },
  emailVerification: {
    sendOnSignUp: true,
    // Refused password sign-ins get a fresh link, when confirming comes first.
    sendOnSignIn: confirmFirst(),
    // Opening the link mustn't sign anyone in when confirming comes first: an
    // account someone else registered with your address would then be yours to
    // use, and theirs, with the password they chose.
    autoSignInAfterVerification: !confirmFirst(),
    // At sign-up this is the welcome email, confirm button included, so a new
    // account gets one email rather than two. "Resend" taps get the short one.
    sendVerificationEmail: async ({ user, url }, request) => {
      const signingUp = !request || new URL(request.url).pathname.includes('/sign-up/');
      await queueEmail(
        ctx,
        signingUp ? welcomeEmail(user.email, { name: user.name, confirmUrl: url }) : verifyEmailEmail(user.email, url)
      );
    }
  },
  // Only registered where each is on (lib/features.ts), so a self-hosted
  // server refuses those sign-ins rather than just hiding the button.
  socialProviders: {
    ...(appleSignInEnabled() ? { apple: appleProvider() } : {}),
    // The app sends ID tokens, which need only the client ID. The
    // secret is for the website's redirect sign-in (pushr cloud only).
    ...(googleClientId()
      ? {
          google: {
            clientId: googleClientId()!,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
            prompt: 'select_account' as const,
            // For a new account; existing ones get it from the account hooks below.
            mapProfileToUser: (profile: { picture?: string }) => ({ image: googlePhotoUrl(profile.picture) ?? undefined })
          }
        }
      : {})
  },
  hooks: {
    before: createAuthMiddleware(async (endpoint) => {
      if (endpoint.path === '/unlink-account') return await unlinkByProvider(endpoint);
      // Photos are set through profilePhoto.ts, never as an address the client names.
      if (endpoint.path === '/update-user' || endpoint.path === '/sign-up/email') {
        if ((endpoint.body as { image?: unknown } | undefined)?.image === undefined) return;
        throw new APIError('BAD_REQUEST', { code: 'IMAGE_NOT_ALLOWED', message: 'Change your photo in Settings instead.' });
      }
      if (endpoint.path === '/sign-in/email') {
        const email = (endpoint.body as { email?: unknown } | undefined)?.email;
        if (typeof email === 'string' && 'runQuery' in ctx && (await ctx.runQuery(internal.signInThrottle.isLocked, { email }))) {
          throw new APIError('TOO_MANY_REQUESTS', {
            code: 'TOO_MANY_SIGN_IN_ATTEMPTS',
            message: 'Too many wrong passwords. Try again in 15 minutes, or reset your password.'
          });
        }
        return;
      }
      if (endpoint.path !== '/sign-in/social' && endpoint.path !== '/link-social') return;
      const body = endpoint.body as { provider?: string; idToken?: { nonce?: string } } | undefined;
      const provider = body?.provider;
      if ((provider !== 'apple' && provider !== 'google') || !body?.idToken) return;
      // See lib/appleNonce.ts: a token is only accepted by the server it was made for.
      if (!nonceIsForServer(body.idToken.nonce, [process.env.SITE_URL, process.env.CONVEX_SITE_URL])) {
        const name = provider === 'apple' ? 'Apple' : 'Google';
        throw new APIError('UNAUTHORIZED', {
          code: provider === 'apple' ? 'APPLE_NONCE_MISMATCH' : 'GOOGLE_NONCE_MISMATCH',
          message: `That ${name} sign-in was meant for a different server. Please try again.`
        });
      }
    }),
    after: createAuthMiddleware(async (endpoint) => {
      if (fromApp(endpoint.headers)) await keepAppSessionLong(endpoint);
      if (endpoint.path === '/change-password') {
        const user = (endpoint.context.returned as { user?: { email?: unknown } } | undefined)?.user;
        if (!(endpoint.context.returned instanceof APIError) && typeof user?.email === 'string') {
          await queueEmail(ctx, passwordChangedEmail(user.email, 'changed'));
        }
        return;
      }
      if (!('runMutation' in ctx)) return;
      const returned = endpoint.context.returned;
      // Wrong passwords stay counted until the whole sign-in succeeds, code step included.
      if (endpoint.path === '/two-factor/verify-totp' || endpoint.path === '/two-factor/verify-backup-code') {
        const user = (returned as { user?: { email?: unknown } } | undefined)?.user;
        if (!(returned instanceof APIError) && typeof user?.email === 'string') {
          await ctx.runMutation(internal.signInThrottle.clear, { email: user.email });
        }
        return;
      }
      if (endpoint.path !== '/sign-in/email') return;
      const email = (endpoint.body as { email?: unknown } | undefined)?.email;
      if (typeof email !== 'string') return;
      if (returned instanceof APIError) {
        if (returned.statusCode === 401) await ctx.runMutation(internal.signInThrottle.recordFailure, { email });
      } else if (!(returned as { twoFactorRedirect?: unknown } | undefined)?.twoFactorRedirect) {
        await ctx.runMutation(internal.signInThrottle.clear, { email });
      }
    })
  },
  account: {
    accountLinking: {
      enabled: true,
      // Linking from Settings needs both a signed-in session and a fresh Apple
      // token, so the Apple address may differ (Hide My Email relays always do).
      allowDifferentEmails: true
    }
  },
  session: {
    additionalFields: {
      deviceName: { type: 'string', required: false, input: false }
    }
  },
  databaseHooks: {
    session: {
      create: {
        before: async (session, endpoint) => {
          const deviceName = deviceNameFrom(endpoint?.headers);
          return deviceName ? { data: { ...session, deviceName } } : undefined;
        }
      }
    },
    user: {
      create: {
        // Sign in with Apple accounts arrive verified, so no verification
        // email goes out; welcome them here instead.
        after: async (user) => {
          if (user.emailVerified) await queueEmail(ctx, welcomeEmail(user.email, { name: user.name }));
        },
        before: async (user, endpoint) => {
          // Self-hosted servers only take accounts their owner let in: sign-ups
          // from the app carry a grant from a connection code (see pairing.ts).
          // Server-side calls with no request behind them, like
          // seed:createAdmin run from the terminal, are the owner already.
          if (!SELF_HOSTED || !endpoint?.request) return;
          const grant = endpoint.headers?.get('x-pushr-signup-grant');
          // An invite link stands in for a code, for the address it was sent to.
          const inviteToken = endpoint.headers?.get('x-pushr-invite-token');
          const allowed =
            (!!inviteToken &&
              'runQuery' in ctx &&
              (await ctx.runQuery(internal.sharing.inviteAllowsSignup, { token: inviteToken, email: user.email }))) ||
            (!!grant && 'runMutation' in ctx && (await ctx.runMutation(internal.pairing.consumeGrant, { grant })));
          if (!allowed) {
            throw new APIError('FORBIDDEN', {
              code: 'PAIRING_REQUIRED',
              message: "This server only accepts new accounts with a connection code from its owner."
            });
          }
        }
      }
    },
    account: {
      create: {
        before: async (account, endpoint) => {
          if (account.providerId !== 'apple' || !endpoint) return;
          const existing = await endpoint.context.internalAdapter.findAccountByKey({
            providerId: 'apple',
            accountId: account.accountId
          });
          // Better Auth only checks the current user before linking; without
          // this, one Apple ID could end up attached to two pushr accounts.
          if (existing && existing.userId !== account.userId) {
            throw new APIError('CONFLICT', {
              code: 'APPLE_ID_IN_USE',
              message: 'This Apple ID already signs in to a different pushr account.'
            });
          }
        },
        after: async (account) => await takeGooglePhoto(ctx, account)
      },
      // Signing in again stores the new token.
      update: { after: async (account) => await takeGooglePhoto(ctx, account) },
      delete: {
        after: async (account) => {
          if (account.providerId !== 'google' || !('runMutation' in ctx)) return;
          await ctx.runMutation(internal.profilePhoto.dropGooglePhoto, { userId: account.userId });
        }
      }
    }
  },
  // Convex JWTs keep the plugin's short default lifetime: they can't be revoked,
  // so sign-out and account deletion only take effect once the current one expires.
  plugins: [
    convex({ authConfig }),
    // A self-hosted server is on another domain from the dashboard, so its
    // session travels in a header the dashboard keeps, not a cookie. Cloud
    // shares pushr.sh's cookie through the site's /api/auth proxy instead.
    ...(SELF_HOSTED ? [crossDomain({ siteUrl: DASHBOARD_URL })] : []),
    // Codes from an authenticator app, asked for after a password sign-in.
    // Apple and Google sign-ins have their own second step.
    // Ten wrong codes in a row lock code entry for an hour. Better Auth keeps the
    // count on the account, across sign-ins, so a known password gives a few
    // hundred guesses a day at most, and the owner is emailed when it locks.
    twoFactor({
      issuer: 'pushr',
      backupCodeOptions: { amount: 10, length: 10 },
      accountLockout: { maxFailedAttempts: 10, durationSeconds: 60 * 60 }
    }),
    pushrAccount(ctx),
  ]
}) satisfies BetterAuthOptions;

/**
 * The app signs in natively and sends Apple's ID token, checked against the
 * bundle id. On pushr cloud with a Services ID, the website signs in with
 * Apple's redirect flow too, with a client secret signed per request.
 */
function appleProvider() {
  const bundleId = process.env.APPLE_BUNDLE_ID ?? 'dev.cpreston.pushr';
  const native = {
    clientId: process.env.APPLE_CLIENT_ID ?? bundleId,
    clientSecret: process.env.APPLE_CLIENT_SECRET ?? '',
    appBundleIdentifier: bundleId
  };
  return native;
}


const DAY_MS = 24 * 60 * 60 * 1000;
const APP_SESSION_MS = 60 * DAY_MS;

/** The iOS app sends `pushr://` as its Origin (lib/backend.ts), and every build since the first has. */
function fromApp(headers: Headers | undefined): boolean {
  const origin = headers?.get('origin') ?? '';
  return origin.startsWith('pushr://');
}

type HookCtx = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/**
 * The app through 1.0.x unlinks with `{ providerId }`; Better Auth now takes
 * the account's id, so this finds it. Installed apps keep calling the old way.
 */
async function unlinkByProvider(endpoint: HookCtx) {
  const body = (endpoint.body ?? {}) as { providerId?: unknown; accountId?: unknown };
  if (typeof body.accountId === 'string' || typeof body.providerId !== 'string') return;
  const session = await getSessionFromCtx(endpoint);
  if (!session) return;
  const accounts = await endpoint.context.internalAdapter.findAccounts(session.user.id);
  const account = accounts.find((a) => a.providerId === body.providerId);
  if (account) return { context: { body: { accountId: account.id } } };
}

/**
 * A phone stays signed in for 60 days since it was last opened; the website
 * keeps Better Auth's 7. Better Auth has one lifetime for every session and
 * only extends one in its last days, so app sessions are extended here, at
 * most once a day. The cookie is reissued with the same lifetime because the
 * Expo client stops sending a cookie once its own expiry passes.
 */
async function keepAppSessionLong(endpoint: HookCtx): Promise<void> {
  const returned = endpoint.context.returned as { session?: { token: string; expiresAt: Date | string } } | undefined;
  const session =
    endpoint.context.newSession?.session ??
    (endpoint.path === '/get-session' && !(returned instanceof APIError) ? returned?.session : undefined);
  if (!session?.token) return;
  let expiresAt = new Date(session.expiresAt).getTime();
  if (expiresAt < Date.now() + APP_SESSION_MS - DAY_MS) {
    const updated = await endpoint.context.internalAdapter.updateSession(session.token, {
      expiresAt: new Date(Date.now() + APP_SESSION_MS)
    });
    if (!updated) return;
    expiresAt = new Date(updated.expiresAt).getTime();
  } else if (!endpoint.context.newSession) {
    return;
  }
  const cookie = endpoint.context.authCookies.sessionToken;
  await endpoint.setSignedCookie(cookie.name, session.token, endpoint.context.secret, {
    ...cookie.attributes,
    maxAge: Math.floor((expiresAt - Date.now()) / 1000)
  });
}

/** The token is one Better Auth has already verified, or got from Google itself. */
async function takeGooglePhoto(
  ctx: GenericCtx<DataModel>,
  account: { providerId: string; userId: string; idToken?: string | null }
): Promise<void> {
  if (account.providerId !== 'google' || !account.idToken || !('runMutation' in ctx)) return;
  const url = googlePhotoUrl(decodeJwt(account.idToken).picture);
  if (url) await ctx.runMutation(internal.profilePhoto.applyGooglePhoto, { userId: account.userId, url });
}

/**
 * Throttled, then handed to the scheduler (see emails.ts). Over the limit the
 * email is dropped silently, so the response doesn't reveal it.
 */
async function queueEmail(ctx: GenericCtx<DataModel>, email: Email): Promise<void> {
  if (!('runMutation' in ctx) || !('scheduler' in ctx)) return;
  const kind = kindOf(email);
  if (!(await ctx.runMutation(internal.emailThrottle.take, { email: email.to, kind }))) {
    if (kind === 'alert') console.error(`[email] dropped a security notice (${email.template}): address over its hourly budget`);
    else console.warn('[email] throttled an account email');
    return;
  }
  await ctx.scheduler.runAfter(0, internal.emails.send, email);
}

export const createAuth = (ctx: GenericCtx<DataModel>) => {
  return betterAuth(createAuthOptions(ctx));
};

export const { getAuthUser } = authComponent.clientApi();
