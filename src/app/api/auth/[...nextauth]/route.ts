/**
 * Auth.js (NextAuth v4) catch-all route: sign-in, callback, sign-out, session, CSRF.
 * Config lives in src/auth/authOptions.ts; this file just mounts it.
 */

import NextAuth from "next-auth";
import type { NextRequest } from "next/server";
import { authOptions } from "../../../../auth/authOptions";
import { withRoute } from "../../../../utils/server/withRoute";

const authHandler = NextAuth(authOptions);

// Session and CSRF reads are polled by every page, so they stay unlimited. Sign-in, the
// magic-link request (a POST that sends email) and the OAuth callback are the abusable ones.
const limited = withRoute(
  { name: "auth", max: 20, message: "Too many sign-in attempts. Please wait a moment." },
  authHandler,
);
const unlimited = withRoute(null, authHandler);

/** Auth.js GET: the OAuth/email callback is rate limited, session/CSRF/provider reads are not. */
export const GET = (req: NextRequest, ctx: { params: Promise<{ nextauth: string[] }> }) =>
  (req.nextUrl.pathname.startsWith("/api/auth/callback/") ? limited : unlimited)(req, ctx);

/** Auth.js POST (sign-in, magic-link request, sign-out): rate limited per IP. */
export const POST = limited;
