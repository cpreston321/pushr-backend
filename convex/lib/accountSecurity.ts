import type { AuthContext, BetterAuthPlugin } from 'better-auth';
import { symmetricDecrypt } from 'better-auth/crypto';
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, sessionMiddleware } from 'better-auth/api';
import type { GenericCtx } from '@convex-dev/better-auth/utils';
import * as z from 'zod';
import { internal } from '../_generated/api';
import type { DataModel } from '../_generated/dataModel';

/** The app names its device (`x-pushr-device`, e.g. "iPhone Air") so the sessions list can. */
export function deviceNameFrom(headers: Headers | undefined): string | null {
  const raw = headers?.get('x-pushr-device');
  if (!raw) return null;
  const name = raw.replace(/[^\p{L}\p{N} ’'()+.,-]/gu, '').trim().slice(0, 60);
  return name || null;
}

const PASSWORD_PATHS = new Set([
  '/pushr/check-password',
  '/two-factor/enable',
  '/two-factor/disable',
  '/two-factor/generate-backup-codes',
  '/two-factor/get-totp-uri',
  '/change-password'
]);
const CODE_PATHS = new Set(['/two-factor/verify-totp', '/two-factor/verify-backup-code']);
/** How recent a sign-in must be to add a sign-in method to an account with two-step verification. */
const FRESH_SESSION_MS = 10 * 60 * 1000;

const LOCKED = new APIError('TOO_MANY_REQUESTS', {
  code: 'TOO_MANY_SIGN_IN_ATTEMPTS',
  message: 'Too many wrong passwords. Try again in 15 minutes.'
});

/** How many unused backup codes an account has, or null without two-step verification. */
async function backupCodesLeft(auth: AuthContext, userId: string): Promise<number | null> {
  const row = await auth.adapter.findOne<{ backupCodes: string }>({ model: 'twoFactor', where: [{ field: 'userId', value: userId }] });
  if (!row) return null;
  try {
    const codes: unknown = JSON.parse(await symmetricDecrypt({ key: auth.secretConfig, data: row.backupCodes }));
    return Array.isArray(codes) ? codes.length : null;
  } catch {
    return null;
  }
}

/** The account behind a pending two-step sign-in, found the way Better Auth's own code step finds it. */
async function pendingSecondStepUser(c: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0]) {
  const cookie = c.context.createAuthCookie('two_factor');
  const signed = await c.getSignedCookie(cookie.name, c.context.secret);
  if (!signed) return null;
  const pending = await c.context.internalAdapter.findVerificationValue(signed);
  return pending ? await c.context.internalAdapter.findUserById(pending.value) : null;
}

/**
 * `/pushr/check-password` confirms the signed-in person's password before
 * something drastic, without signing in again: a second sign-in would make a
 * new session, replace the device's own, and stop at the two-factor step.
 * Wrong passwords here and on the two-factor settings count toward the same
 * lock as sign-in (signInThrottle.ts), so a stolen session can't guess at them.
 */
export function pushrAccount(ctx: GenericCtx<DataModel>) {
  const lockedFor = async (email: string) => 'runQuery' in ctx && (await ctx.runQuery(internal.signInThrottle.isLocked, { email }));
  return {
    id: 'pushr-account',
    endpoints: {
      checkPassword: createAuthEndpoint(
        '/pushr/check-password',
        { method: 'POST', body: z.object({ password: z.string().max(256) }), use: [sessionMiddleware] },
        async (c) => {
          const { user } = c.context.session;
          const account = await c.context.internalAdapter.findCredentialAccount(user.id);
          if (!account?.password) throw new APIError('BAD_REQUEST', { code: 'NO_PASSWORD', message: 'This account has no password.' });
          const ok = await c.context.password.verify({ hash: account.password, password: c.body.password });
          if (!ok) throw new APIError('BAD_REQUEST', { code: 'INVALID_PASSWORD', message: 'Incorrect password.' });
          // Lets account deletion, which needs a recent confirmation, go ahead.
          if ('runMutation' in ctx) await ctx.runMutation(internal.accountRecovery.recordStepUp, { userId: user.id });
          return c.json({ ok: true });
        }
      ),
      backupCodesLeft: createAuthEndpoint('/pushr/backup-codes-left', { method: 'GET', use: [sessionMiddleware] }, async (c) =>
        c.json({ left: await backupCodesLeft(c.context, c.context.session.user.id) })
      )
    },
    hooks: {
      before: [
        {
          matcher: (c) => PASSWORD_PATHS.has(c.path ?? ''),
          handler: createAuthMiddleware(async (c) => {
            const email = (await getSessionFromCtx(c))?.user.email;
            if (email && (await lockedFor(email))) throw LOCKED;
          })
        },
        {
          // A stolen session must not be able to add its own way in: on an account
          // with two-step verification, Apple and Google sign-ins would skip the code.
          matcher: (c) => c.path === '/link-social',
          handler: createAuthMiddleware(async (c) => {
            const session = await getSessionFromCtx(c);
            if (!(session?.user as { twoFactorEnabled?: boolean } | undefined)?.twoFactorEnabled) return;
            if (Date.now() - new Date(session!.session.createdAt).getTime() <= FRESH_SESSION_MS) return;
            throw new APIError('FORBIDDEN', {
              code: 'FRESH_SIGN_IN_REQUIRED',
              message: 'For your security, sign out and back in, then add this sign-in method.'
            });
          })
        }
      ],
      after: [
        {
          matcher: (c) => PASSWORD_PATHS.has(c.path ?? ''),
          handler: createAuthMiddleware(async (c) => {
            const returned = c.context.returned;
            if (!(returned instanceof APIError) || (returned.body as { code?: string } | undefined)?.code !== 'INVALID_PASSWORD') return;
            const email = (await getSessionFromCtx(c))?.user.email;
            if (email && 'runMutation' in ctx) await ctx.runMutation(internal.signInThrottle.recordFailure, { email });
          })
        },
        {
          // Someone with the password and a backup code is in: the owner should hear of it either way.
          matcher: (c) => c.path === '/two-factor/verify-backup-code',
          handler: createAuthMiddleware(async (c) => {
            const user = c.context.newSession?.user;
            if (c.context.returned instanceof APIError || !user || !('runMutation' in ctx)) return;
            const left = await backupCodesLeft(c.context, user.id);
            await ctx.runMutation(internal.accountRecovery.backupCodeUsed, { email: user.email, left: left ?? 0 });
          })
        },
        {
          matcher: (c) => c.path === '/link-social',
          handler: createAuthMiddleware(async (c) => {
            if (c.context.returned instanceof APIError || !('runMutation' in ctx)) return;
            const session = await getSessionFromCtx(c);
            const provider = (c.body as { provider?: unknown } | undefined)?.provider;
            if (!session || typeof provider !== 'string') return;
            await ctx.runMutation(internal.accountRecovery.signInMethodAdded, { email: session.user.email, provider });
          })
        },
        {
          // Ten wrong codes in a row lock the account (twoFactor in auth.ts). Whoever
          // typed them had the password, so the owner hears about it.
          matcher: (c) => CODE_PATHS.has(c.path ?? ''),
          handler: createAuthMiddleware(async (c) => {
            const returned = c.context.returned;
            if (!(returned instanceof APIError) || !('runMutation' in ctx)) return;
            const user = await pendingSecondStepUser(c);
            if (!user) return;
            const row = await c.context.adapter.findOne<{ lockedUntil?: Date | string | number | null }>({
              model: 'twoFactor',
              where: [{ field: 'userId', value: user.id }]
            });
            if (row?.lockedUntil && new Date(row.lockedUntil).getTime() > Date.now()) {
              await ctx.runMutation(internal.accountRecovery.codesLocked, { email: user.email });
            }
          })
        },
        {
          matcher: (c) => c.path === '/two-factor/disable',
          handler: createAuthMiddleware(async (c) => {
            if (c.context.returned instanceof APIError) return;
            const email = (await getSessionFromCtx(c))?.user.email;
            if (email && 'runMutation' in ctx) await ctx.runMutation(internal.accountRecovery.twoFactorTurnedOff, { email });
          })
        }
      ]
    }
  } satisfies BetterAuthPlugin;
}
