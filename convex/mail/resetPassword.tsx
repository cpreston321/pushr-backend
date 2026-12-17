import { C, Facts, Layout, NoticeMark } from './_layout';

export type ResetPasswordProps = { url: string; to?: string; web?: boolean };

export const subject = () => 'Reset your pushr password';

const opens = (web?: boolean) => (web ? 'opens pushr.sh' : 'opens the pushr app');

export const text = ({ url, web }: ResetPasswordProps) =>
  `Reset your pushr password: ${url}\n\nThe link ${opens(web)} and expires in one hour. If you didn't ask for this, ignore this email.\n\npushr.sh`;

export default function ResetPasswordEmail({ url, to, web }: ResetPasswordProps) {
  return (
    <Layout
      heading="Reset your password"
      preview="Choose a new password. The link expires in one hour."
      hero={<NoticeMark icon="reset-password" label="Security" tone={C.wireBright} />}
      body={web ? 'Open the link to choose a new password. It opens pushr.sh.' : 'Tap the button on your phone to choose a new password. The link opens the pushr app.'}
      details={<Facts rows={[...(to ? [['Account', to] as [string, string]] : []), ['Link expires', 'In 1 hour']]} />}
      cta={{ label: 'Reset password', url }}
      footnote="If you didn't ask for this, ignore this email. Your password stays the same."
    />
  );
}

ResetPasswordEmail.PreviewProps = { url: 'https://pushr.sh/reset-password?token=preview', to: 'avery@acme.com' } satisfies ResetPasswordProps;
