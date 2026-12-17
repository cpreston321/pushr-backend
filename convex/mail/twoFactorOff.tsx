import { appScreen, C, Facts, Layout, NoticeMark, when } from './_layout';

/** After two-step verification is turned off, by the owner in Settings or by pushr support. */
export type TwoFactorOffProps = { to: string; how: 'settings' | 'support'; at: number };

const HOW = { settings: 'Turned off in Settings', support: 'Turned off by pushr support, at your request' };

export const subject = () => 'Two-step verification is off';

export const text = (p: TwoFactorOffProps) =>
  [
    `Two-step verification was just turned off for your pushr account (${p.to}). Signing in with your password no longer asks for a code.`,
    '',
    `How: ${HOW[p.how]}`,
    `When: ${when(p.at)}`,
    '',
    `If this wasn't you, reset your password now: ${appScreen('forgot-password')}`,
    '',
    FOOTNOTE,
    '',
    'pushr.sh'
  ].join('\n');

const FOOTNOTE = 'If this was you, there’s nothing to do. You can turn it on again in Settings › Account & security.';

export default function TwoFactorOffEmail(p: TwoFactorOffProps) {
  return (
    <Layout
      heading="Two-step verification is off"
      preview="Signing in with your password no longer asks for a code."
      hero={<NoticeMark icon="password-changed" label="Security" tone={C.wireBright} />}
      body="Two-step verification was just turned off for your pushr account, so signing in with your password no longer asks for a code. If this wasn't you, reset your password now: the link opens the pushr app."
      details={
        <Facts
          rows={[
            ['Account', p.to],
            ['How', HOW[p.how]],
            ['When', when(p.at)]
          ]}
        />
      }
      cta={{ label: 'Reset password', url: appScreen('forgot-password') }}
      footnote={FOOTNOTE}
    />
  );
}

TwoFactorOffEmail.PreviewProps = { to: 'avery@acme.com', how: 'settings', at: Date.UTC(2026, 9, 3, 21, 12) } satisfies TwoFactorOffProps;
