/**
 * Mobile sign-in bridge, token leg (PKCE). The app redeems the short-lived authorization
 * code mobile-auth-complete/route.ts redirected it with, proving it started the sign-in by
 * presenting the code verifier whose SHA-256 is the challenge baked into the code. Only
 * then is the bearer session token minted and returned in a JSON body, never in a URL.
 *
 * Lives under /api/auth/ so proxy.ts's bypass for that path applies, like mobile-session:
 * the code plus verifier is the credential here.
 */

import type { NextRequest } from "next/server";
import { createHash, timingSafeEqual } from "crypto";
import { encode } from "next-auth/jwt";
import { verifyMobileAuthCode } from "../../../../utils/account/mobileAuthState";
import { logEvent, sanitizeLogMeta } from "../../../../utils/logger";
import { readJson, withRoute } from "../../../../utils/server/withRoute";

const LIMIT = {
  name: "mobile-token",
  max: 10,
  message: "Too many requests from this IP, please try again later.",
};

const TOKEN_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
/** Bound on `code` (a JWE is a few hundred characters) and `code_verifier` (RFC 7636: 43-128). */
const MAX_CODE_LENGTH = 4096;
const MAX_VERIFIER_LENGTH = 128;

/** A JSON OAuth-style error body. */
function error(status: number, code: string): Response {
  return Response.json({ error: code }, { status });
}

/** True when base64url(SHA-256(verifier)) equals the challenge, in constant time. */
function verifierMatches(verifier: string, challenge: string): boolean {
  const expected = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const actual = Buffer.from(challenge);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Exchanges an authorization code and PKCE verifier for the mobile bearer token.
 *
 * @swagger
 * /auth/mobile-token:
 *   post:
 *     summary: Exchange a mobile sign-in code for a bearer token
 *     description: >
 *       Redeems the short-lived code from /auth/mobile-auth-complete together with the
 *       PKCE code verifier, and returns the bearer token the app sends as
 *       `Authorization: Bearer`.
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code, code_verifier]
 *             properties:
 *               code:
 *                 type: string
 *               code_verifier:
 *                 type: string
 *     responses:
 *       200:
 *         description: The bearer token
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 token:
 *                   type: string
 *       400:
 *         description: invalid_request (missing or oversized fields) or invalid_grant (code expired, tampered or verifier mismatch)
 *       429:
 *         description: Rate limit exceeded
 *       500:
 *         description: server_misconfigured
 */
export const POST = withRoute(LIMIT, async (req: NextRequest) => {
  const body = await readJson(req);
  const { code, code_verifier: verifier } = body;
  if (
    typeof code !== "string" ||
    typeof verifier !== "string" ||
    !code ||
    !verifier ||
    code.length > MAX_CODE_LENGTH ||
    verifier.length > MAX_VERIFIER_LENGTH
  ) {
    return error(400, "invalid_request");
  }

  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) {
    logEvent("error", "mobile_token_misconfigured", "Missing NEXTAUTH_SECRET", {});
    return error(500, "server_misconfigured");
  }

  const claims = await verifyMobileAuthCode(code);
  if (!claims || !verifierMatches(verifier, claims.challenge)) {
    logEvent("info", "mobile_token_invalid_grant", "Rejected mobile authorization code");
    return error(400, "invalid_grant");
  }

  const token = await encode({
    token: { sub: claims.sub, email: claims.email, name: claims.name },
    secret,
    maxAge: TOKEN_MAX_AGE_SECONDS,
  });

  logEvent("info", "mobile_token_issued", "Mobile bearer token issued", sanitizeLogMeta({}));
  return Response.json({ token });
});
