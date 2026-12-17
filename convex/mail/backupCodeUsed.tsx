import { appScreen, C, Facts, Layout, NoticeMark, when } from './_layout';

/** After a backup code signs someone in, with how many are left. */
export type BackupCodeUsedProps = { to: string; left: number; at: number };

const LOW = 3;

export const subject = () => 'A backup code was used to sign in';

const leftLine = (left: number) =>
  left === 0
    ? 'That was your last one. Make new codes in Settings › Account & security › Two-step verification.'
    : left <= LOW
      ? `${left} ${left === 1 ? 'is' : 'are'} left. Make new ones soon in Settings › Account & security › Two-step verification.`
      : `${left} are left.`;

export const text = (p: BackupCodeUsedProps) =>
  [
    `A backup code was just used to sign in to your pushr account (${p.to}). ${leftLine(p.left)}`,
    '',
    `When: ${when(p.at)}`,
    '',
    `If this wasn't you, someone has your password and a backup code. Reset your password now: ${appScreen('forgot-password')}`,
    '',
    FOOTNOTE,
    '',
    'pushr.sh'
  ].join('\n');

const FOOTNOTE = 'If this was you and you’ve lost your authenticator, turn two-step verification off and on again in Settings to add a new one.';

export default function BackupCodeUsedEmail(p: BackupCodeUsedProps) {
  return (
    <Layout
      heading="A backup code was used"
      preview={leftLine(p.left)}
      hero={<NoticeMark icon="password-changed" label="Security" tone={C.wireBright} />}
      body={`A backup code was just used to sign in to your pushr account. ${leftLine(p.left)} If this wasn't you, reset your password now: the link opens the pushr app.`}
      details={
        <Facts
          rows={[
            ['Account', p.to],
            ['Backup codes left', String(p.left)],
            ['When', when(p.at)]
          ]}
        />
      }
      cta={{ label: 'Reset password', url: appScreen('forgot-password') }}
      footnote={FOOTNOTE}
    />
  );
}

BackupCodeUsedEmail.PreviewProps = { to: 'avery@acme.com', left: 2, at: Date.UTC(2026, 9, 3, 21, 12) } satisfies BackupCodeUsedProps;
