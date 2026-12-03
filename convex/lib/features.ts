import { SELF_HOSTED } from './deployment';

/**
 * Sign in with Apple is off on self-hosted servers unless the owner sets
 * APPLE_SIGN_IN=enabled. Apple gives every server for the pushr app the same
 * identifier for a person, so signing in to someone's server would link their
 * Apple ID to your cloud account; deletion there can't revoke the Apple
 * sign-in; and Hide My Email addresses can't receive that server's email.
 */
export function appleSignInEnabled(): boolean {
  return !SELF_HOSTED || process.env.APPLE_SIGN_IN === 'enabled';
}

/**
 * The Web client ID Google ID tokens are issued for, when Sign in with Google
 * is on. It needs GOOGLE_CLIENT_ID, and on a self-hosted server also
 * GOOGLE_SIGN_IN=enabled: the Android app signs in through pushr's own Google
 * project, so as with Apple, every server would see the same Google identity.
 */
export function googleClientId(): string | null {
  const id = process.env.GOOGLE_CLIENT_ID;
  if (!id) return null;
  return !SELF_HOSTED || process.env.GOOGLE_SIGN_IN === 'enabled' ? id : null;
}
