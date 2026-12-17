/**
 * Transactional email through the Resend component (lib/resend.ts). The emails themselves are
 * react-email templates in convex/mail/ (preview them with `bun run emails`);
 * these helpers name one and its props, and emails.send renders and sends it.
 *
 * Env: RESEND_API_KEY, and EMAIL_FROM (default "pushr <support@pushr.sh>";
 * the domain must be verified in Resend). The sender should be an inbox that
 * reads replies: receivers trust a no-reply address less. Without a key, emails are logged
 * and skipped, so local and self-hosted deployments keep working.
 */

import { resend } from './resend';

/** A rendered email, ready for Resend. */
export type RenderedEmail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /** For emails people can opt out of: mail clients offer it as a one-click Unsubscribe (RFC 8058). */
  unsubscribeUrl?: string;
};

/** Sends through the Resend component (lib/resend.ts). Without a key it's logged and skipped. */
export async function sendEmail(ctx: RunMutationCtx, email: RenderedEmail): Promise<void> {
  if (!process.env.RESEND_API_KEY) {
    console.warn(`[email] RESEND_API_KEY not set; skipped "${email.subject}" to ${email.to}`);
    return;
  }
  await resend().sendEmail(ctx, {
    from: process.env.EMAIL_FROM ?? 'pushr <support@pushr.sh>',
    to: email.to,
    subject: email.subject,
    html: email.html,
    text: email.text,
    ...(email.replyTo ? { replyTo: [email.replyTo] } : {}),
    ...(email.unsubscribeUrl
      ? {
          headers: [
            { name: 'List-Unsubscribe', value: `<${email.unsubscribeUrl}>` },
            { name: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' }
          ]
        }
      : {})
  });
}

type RunMutationCtx = Parameters<ReturnType<typeof resend>['sendEmail']>[0];

type Props = {
  'reset-password': import('../mail/resetPassword').ResetPasswordProps;
  'verify-email': import('../mail/verifyEmail').VerifyEmailProps;
  invite: import('../mail/invite').InviteProps;
  welcome: import('../mail/welcome').WelcomeProps;
  'phone-stopped': import('../mail/phoneStopped').PhoneStoppedProps;
  'password-changed': import('../mail/passwordChanged').PasswordChangedProps;
  'invite-accepted': import('../mail/inviteAccepted').InviteAcceptedProps;
  'two-factor-off': import('../mail/twoFactorOff').TwoFactorOffProps;
  'backup-code-used': import('../mail/backupCodeUsed').BackupCodeUsedProps;
  'account-alert': import('../mail/accountAlert').AccountAlertProps;
};

export type Template = keyof Props;
export type EmailProps<T extends Template> = Props[T];

/** An email to send: which template, to whom, with what. */
export type Email = { [T in Template]: { to: string; template: T; props: Props[T] } }[Template];

export function resetPasswordEmail(to: string, url: string): Email {
  let back = '';
  try {
    back = new URL(url).searchParams.get('callbackURL') ?? '';
  } catch {}
  // Asked for on the website, the link comes back to the website rather than the app.
  const web = /^https?:\/\//.test(back);
  return { to, template: 'reset-password', props: { url, to, ...(web ? { web } : {}) } };
}


export function verifyEmailEmail(to: string, url: string): Email {
  return { to, template: 'verify-email', props: { url, to } };
}

export function inviteEmail(to: string, opts: Omit<Props['invite'], 'to'>): Email {
  return { to, template: 'invite', props: { to, ...opts } };
}

export function welcomeEmail(to: string, opts: { name?: string | null; confirmUrl?: string }): Email {
  return { to, template: 'welcome', props: { name: opts.name ?? null, ...(opts.confirmUrl ? { confirmUrl: opts.confirmUrl } : {}) } };
}

export function phoneStoppedEmail(to: string, props: Props['phone-stopped']): Email {
  return { to, template: 'phone-stopped', props };
}

export function passwordChangedEmail(to: string, how: Props['password-changed']['how']): Email {
  return { to, template: 'password-changed', props: { to, how, at: Date.now() } };
}

export function backupCodeUsedEmail(to: string, left: number): Email {
  return { to, template: 'backup-code-used', props: { to, left, at: Date.now() } };
}

export function signInAddedEmail(to: string, provider: string): Email {
  return { to, template: 'account-alert', props: { to, kind: 'sign-in-added', provider, at: Date.now() } };
}

export function codesLockedEmail(to: string): Email {
  return { to, template: 'account-alert', props: { to, kind: 'codes-locked', at: Date.now() } };
}

/**
 * Which throttle budget an email draws on (emailThrottle.ts). Security notices
 * get their own, so nobody can use up an address's allowance with resets or
 * invites and keep the owner from hearing that their account changed.
 */
export type EmailKind = 'alert' | 'recovery' | 'other';

export function kindOf(email: Email): EmailKind {
  // The welcome email carries the sign-up's confirm link.
  if (email.template === 'welcome' && email.props.confirmUrl) return 'recovery';
  switch (email.template) {
    case 'password-changed':
    case 'two-factor-off':
    case 'backup-code-used':
    case 'account-alert':
      return 'alert';
    case 'reset-password':
    case 'verify-email':
      return 'recovery';
    default:
      return 'other';
  }
}

export function twoFactorOffEmail(to: string, how: Props['two-factor-off']['how']): Email {
  return { to, template: 'two-factor-off', props: { to, how, at: Date.now() } };
}

export function inviteAcceptedEmail(to: string, props: Props['invite-accepted']): Email {
  return { to, template: 'invite-accepted', props };
}
