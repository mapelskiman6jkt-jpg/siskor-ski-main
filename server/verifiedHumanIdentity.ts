export interface FirebaseIdentityClaims {
  uid?: unknown;
  email?: unknown;
  email_verified?: unknown;
  firebase?: { sign_in_provider?: unknown };
}

/**
 * A valid Firebase ID token alone is not proof of a person-controlled account:
 * anonymous Firebase users also receive valid ID tokens.
 * School invite redemption requires a verified Google-linked email identity.
 */
export function isVerifiedHumanIdentity(
  claims: FirebaseIdentityClaims | null | undefined
): boolean {
  return Boolean(
    claims &&
    typeof claims.uid === 'string' && claims.uid.length > 0 &&
    typeof claims.email === 'string' && claims.email.trim().length > 0 &&
    claims.email_verified === true &&
    claims.firebase?.sign_in_provider === 'google.com'
  );
}
