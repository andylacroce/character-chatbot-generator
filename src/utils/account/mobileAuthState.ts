/**
 * Short-lived signed state for the generic mobile sign-in bridge (see
 * app/api/auth/mobile-auth-start/route.ts and mobile-auth-complete.ts). Carries the app's own
 * redirect URI through NextAuth's own sign-in flow — including an OAuth provider's round
 * trip to Google and back, or a magic-link email's click-days-later round trip — without
 * any server-side session storage of our own — encrypted+authenticated the same way
 * NextAuth's own session/CSRF tokens are (next-auth/jwt's encode/decode, a JWE), but under
 * a distinct `salt` so a state token can never be confused with (or substituted for) a
 * real bearer session token even if one were replayed in the wrong place.
 */

import { randomUUID } from "crypto";
import { encode, decode } from "next-auth/jwt";

const STATE_SALT = "mobile-auth-state";
const STATE_MAX_AGE_SECONDS = 5 * 60;
const CODE_SALT = "mobile-auth-code";
const CODE_MAX_AGE_SECONDS = 60;

/** A PKCE S256 code challenge: base64url of a SHA-256 digest, 43 characters, no padding. */
export const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** The signing secret; throws when unset so state is never signed with an empty key. */
function stateSecret(): string {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error("NEXTAUTH_SECRET is required for mobile sign-in");
  return secret;
}

/** Signs a short-lived (5 min) state token carrying the app's redirect URI and PKCE challenge. */
export async function signMobileAuthState(redirectUri: string, challenge: string): Promise<string> {
  return encode({
    token: { redirectUri, challenge },
    secret: stateSecret(),
    salt: STATE_SALT,
    maxAge: STATE_MAX_AGE_SECONDS,
  });
}

/** Verifies a state token, returning its redirectUri and challenge, or null if invalid/expired/tampered. */
export async function verifyMobileAuthState(
  state: string,
): Promise<{ redirectUri: string; challenge: string } | null> {
  try {
    const payload = await decode({
      token: state,
      secret: stateSecret(),
      salt: STATE_SALT,
    });
    const redirectUri = payload?.redirectUri;
    const challenge = payload?.challenge;
    return typeof redirectUri === "string" &&
      typeof challenge === "string" &&
      CODE_CHALLENGE_PATTERN.test(challenge)
      ? { redirectUri, challenge }
      : null;
  } catch {
    return null;
  }
}

/** The identity and PKCE challenge a one-time authorization code carries. */
export interface MobileAuthCodeClaims {
  sub: string;
  email: string | null;
  name: string | null;
  challenge: string;
}

/** Mints a short-lived (60 s) authorization code, under its own salt so it is not a state token. */
export async function signMobileAuthCode(claims: MobileAuthCodeClaims): Promise<string> {
  return encode({
    token: { ...claims, jti: randomUUID() },
    secret: stateSecret(),
    salt: CODE_SALT,
    maxAge: CODE_MAX_AGE_SECONDS,
  });
}

/** Verifies an authorization code, returning its claims, or null if invalid/expired/tampered. */
export async function verifyMobileAuthCode(code: string): Promise<MobileAuthCodeClaims | null> {
  try {
    const payload = await decode({ token: code, secret: stateSecret(), salt: CODE_SALT });
    if (typeof payload?.sub !== "string" || typeof payload.challenge !== "string") return null;
    return {
      sub: payload.sub,
      email: typeof payload.email === "string" ? payload.email : null,
      name: typeof payload.name === "string" ? payload.name : null,
      challenge: payload.challenge,
    };
  } catch {
    return null;
  }
}

/** The installed app's own redirect (`Linking.createURL("auth")` with scheme `character-chatbot-mobile`). */
const APP_REDIRECT_URI = "character-chatbot-mobile://auth";

/** Localhost or a private-network IPv4 address. */
const LOCAL_HOST =
  /^(?:localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)$/;

/** Expo Go dev hosts: a local address, or a label under Expo's tunnel domain. */
function isExpoGoHost(hostname: string): boolean {
  return LOCAL_HOST.test(hostname) || /^[a-z0-9-]+\.exp\.direct$/.test(hostname);
}

/**
 * True when `value` is a redirect URI this bridge is willing to hand a bearer token to: the
 * app's exact URI, or Expo Go's `exp://<dev host>/--/auth`. A bare scheme or `exp://` prefix
 * match would send the token to any host (or any app that registered the scheme).
 */
export function isAllowedRedirectUri(value: string): boolean {
  if (value === APP_REDIRECT_URI) return true;
  // Expo Go dev hosts (including public *.exp.direct tunnels anyone can claim) are dev-only.
  if (process.env.VERCEL_ENV === "production") return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "exp:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/--/auth" &&
      isExpoGoHost(url.hostname)
    );
  } catch {
    return false;
  }
}
