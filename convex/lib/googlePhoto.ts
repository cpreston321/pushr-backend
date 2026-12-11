/**
 * A Google account's photo, from the address in its sign-in token, at a size
 * that's sharp in the app. Null for anything not served by Google.
 */
export function googlePhotoUrl(picture: unknown): string | null {
  if (typeof picture !== 'string' || !isGooglePhoto(picture)) return null;
  return picture.replace(/=s\d+(-c)?$/, '=s256-c');
}

export function isGooglePhoto(url: string | null | undefined): boolean {
  if (!url || !URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  return protocol === 'https:' && hostname.endsWith('.googleusercontent.com');
}
