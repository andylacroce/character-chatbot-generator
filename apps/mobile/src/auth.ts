/**
 * Sign-in via the backend's browser-redirect bridge (app/api/auth/mobile-auth-start/route.ts
 * / -complete.ts in the backend repo) — not expo-auth-session or
 * @react-native-google-signin, since plain Expo Go has no supported native Google
 * Sign-In path and a magic-link email flow needs a real browser tab regardless of
 * platform. This opens the backend's own NextAuth sign-in page (the same page/form a
 * web visitor uses, offering both Google and email) in a browser tab and reads the
 * resulting bearer token back — the backend runs both providers' real flows itself.
 */
import * as WebBrowser from "expo-web-browser";
import * as Linking from "expo-linking";
import { isRunningInExpoGo } from "expo";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import type {
  MobileSessionResponse,
  MobileTokenRequest,
  MobileTokenResponse,
} from "character-chatbot-shared";
import { API_BASE_URL, ApiError, apiFetch } from "./api";
import { clearAuthToken, setAuthToken } from "./authToken";
import { toBase64Url } from "./gameGuest";

export { loadAuthToken, getCachedAuthToken } from "./authToken";

export type SignInResult = { ok: true } | { ok: false; error: string };

/** A fresh PKCE verifier and its S256 challenge, both base64url without padding. */
async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = toBase64Url(Crypto.getRandomBytes(32));
  const hash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, {
    encoding: Crypto.CryptoEncoding.BASE64,
  });
  const challenge = hash.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { verifier, challenge };
}

/**
 * Opens the backend's sign-in bridge in a browser tab, then redeems the one-time code it
 * redirects back with (plus the PKCE verifier) for the bearer token and persists it. `error: "cancelled"` means the user closed the tab without
 * completing sign-in — not a real failure.
 */
export async function signIn(): Promise<SignInResult> {
  // Expo Go can't receive this app's own scheme (it builds the URL from app.json even there),
  // so use its exp://<dev host>/--/auth form; the backend allows that outside production only.
  const hostUri = Constants.expoConfig?.hostUri;
  const redirectUri =
    isRunningInExpoGo() && hostUri ? `exp://${hostUri}/--/auth` : Linking.createURL("auth");
  const { verifier, challenge } = await createPkcePair();
  const startUrl =
    `${API_BASE_URL}/api/auth/mobile-auth-start?redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&code_challenge=${challenge}&code_challenge_method=S256`;

  const result = await WebBrowser.openAuthSessionAsync(startUrl, redirectUri);
  if (result.type === "cancel" || result.type === "dismiss") {
    return { ok: false, error: "cancelled" };
  }
  if (result.type !== "success" || !result.url) {
    return { ok: false, error: "failed" };
  }

  const { queryParams } = Linking.parse(result.url);
  const code = queryParams?.code;
  const error = queryParams?.error;
  if (typeof error === "string") return { ok: false, error };
  if (typeof code !== "string" || !code) return { ok: false, error: "missing_code" };

  const body: MobileTokenRequest = { code, code_verifier: verifier };
  try {
    const { token } = await apiFetch<MobileTokenResponse>("/api/auth/mobile-token", {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (!token) return { ok: false, error: "missing_token" };
    await setAuthToken(token);
    return { ok: true };
  } catch (e) {
    if (e instanceof ApiError && e.status === 429) return { ok: false, error: "rate_limited" };
    if (e instanceof ApiError && e.status < 500) return { ok: false, error: "invalid_grant" };
    return { ok: false, error: "failed" };
  }
}

/** Clears the persisted bearer token. */
export async function signOut(): Promise<void> {
  await clearAuthToken();
}

/** Resolves the signed-in identity for the current token, or all-null if signed out. */
export function getMobileSession(): Promise<MobileSessionResponse> {
  return apiFetch<MobileSessionResponse>("/api/auth/mobile-session");
}
