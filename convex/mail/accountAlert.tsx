import { appScreen, C, Facts, Layout, NoticeMark, when } from './_layout';

/**
 * Security notices that need no other details: a sign-in method added to the
 * account, or code entry locked after repeated wrong codes (which means
 * someone typed the right password).
 */
export type AccountAlertProps = { to: string; at: number } & (
  | { kind: 'sign-in-added'; provider: string }
  | { kind: 'codes-locked' }
);

const PROVIDER: Record<string, string> = { apple: 'Sign in with Apple', google: 'Sign in with Google' };
const providerName = (p: string) => PROVIDER[p] ?? p;

const COPY = {
  'sign-in-added': {
    subject: 'A sign-in method was added to your pushr account',
    heading: 'A sign-in method was added',
    lead: (p: AccountAlertProps) =>
      `${p.kind === 'sign-in-added' ? providerName(p.provider) : 'A sign-in method'} can now sign in to your pushr account.`,
    action: "If this wasn't you, remove it in Settings › Account & security and reset your password."
  },
  'codes-locked': {
    subject: 'Someone entered your pushr password',
    heading: 'Two-step codes are locked for an hour',
    lead: () =>
      'Someone signed in with your password, then entered ten wrong two-step codes, so code entry is locked for an hour.',
    action: "If this wasn't you, your password is known to someone else: reset it now."
  }
} as const;

export const subject = (p: AccountAlertProps) => COPY[p.kind].subject;

export const text = (p: AccountAlertProps) =>
  [
    COPY[p.kind].lead(p),
    '',
    `Account: ${p.to}`,
    `When: ${when(p.at)}`,
    '',
    `${COPY[p.kind].action} ${appScreen('forgot-password')}`,
    '',
    'pushr.sh'
  ].join('\n');

export default function AccountAlertEmail(p: AccountAlertProps) {
  const copy = COPY[p.kind];
  return (
    <Layout
      heading={copy.heading}
      preview={copy.lead(p)}
      hero={<NoticeMark icon="password-changed" label="Security" tone={C.wireBright} />}
      body={`${copy.lead(p)} ${copy.action}`}
      details={<Facts rows={[['Account', p.to], ['When', when(p.at)]]} />}
      cta={{ label: 'Reset password', url: appScreen('forgot-password') }}
      footnote="If this was you, there’s nothing to do."
    />
  );
}

AccountAlertEmail.PreviewProps = { to: 'avery@acme.com', kind: 'codes-locked', at: Date.UTC(2026, 9, 3, 21, 12) } satisfies AccountAlertProps;
