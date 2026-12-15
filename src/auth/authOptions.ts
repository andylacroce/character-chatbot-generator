/**
 * NextAuth (v4) configuration: Google sign-in, JWT sessions.
 *
 * The Drizzle adapter is only attached when DATABASE_URL is configured — same
 * degrade-gracefully shape as VERCEL_BLOB_READ_WRITE_TOKEN and the Upstash rate-limit
 * store elsewhere in this repo. Without it, sign-in still works (JWT session, no DB
 * write); with it, a `users`/`accounts` row is created/linked on first sign-in.
 *
 * Google's OAuth redirect URI is exact-match only (no wildcards), so real sign-in can
 * only ever work on the one static production domain — not Vercel preview deployments,
 * whose URL changes on every push. On preview (VERCEL_ENV === "preview" — set by Vercel
 * itself, never client-controlled), Google is swapped out entirely for a stub
 * Credentials provider: an unverified, ephemeral identity (no DB write — NextAuth's
 * adapter hooks aren't invoked for Credentials sign-ins anyway) good enough to exercise
 * signed-in UI on a preview deployment. Swapped, not added alongside — Google has no
 * client_id configured on preview and would just fail if offered there too.
 *
 * Facebook sign-in (issue #832) was built, shipped, then disabled here (issue #832
 * follow-up) — not a bug, a deliberate rollback. Meta's Publish flow gates any app
 * (regardless of which login product/use-case it registers, standard "Facebook Login"
 * included) behind Meta Business Portfolio verification, which in practice demands
 * formal business documents (EIN letter, business registration/license, articles of
 * incorporation, etc.) that an individual developer without a registered business
 * doesn't have. Without completing that, the app could only ever admit Facebook's own
 * added testers, never the general public — not an acceptable tradeoff for this app's
 * primary (Google) sign-in path to carry that dead weight. The code was removed rather
 * than left dark behind a flag: `FacebookProvider`, its CSP `form-action` entry, and its
 * account-linking rationale all only make sense together, and a disabled-but-present
 * provider is exactly the kind of speculative surface this repo avoids (see CLAUDE.md's
 * "don't design for hypothetical future requirements"). Re-adding it later — if EIN-based
 * business verification is completed, or Meta changes this requirement — means restoring
 * `next-auth/providers/facebook`, its two env vars, and the `https://www.facebook.com`
 * CSP `form-action` entry; git history for this file has the exact prior shape.
 *
 * The Google provider sets `allowDangerousEmailAccountLinking: true`. This mattered when
 * Facebook was also active (so the same person signing in with either provider landed on
 * one account instead of NextAuth's default OAuthAccountNotLinked error) and is left in
 * place now — harmless with a single provider, and avoids a churn revert if a second
 * provider is added again later. Without it, NextAuth refuses to link a new provider to
 * an existing `users` row sharing its email — a genuine account-takeover guard (see
 * next-auth's own callback-handler.ts), since a same-email match alone doesn't prove the
 * same person controls both accounts on an untrusted provider. Don't extend this flag to
 * a future provider without first confirming that provider verifies email ownership too.
 *
 * Magic-link sign-in (Email provider) is a second, independent addition alongside
 * Google — unlike Google/Facebook it has no OAuth redirect-URI restriction, so it's
 * offered on every environment (including preview) whenever it's configured, not just
 * swapped in on production. It's gated on `EMAIL_SERVER`/`EMAIL_FROM` *and* `adapter`
 * being present — same degrade-gracefully shape as the adapter itself — since Auth.js
 * needs somewhere to persist the one-time token (`verificationTokens`, see
 * src/db/schema.ts) between "link sent" and "link clicked". `EMAIL_SERVER` is a plain
 * SMTP connection string (`smtp://user:pass@host:port`) handed straight to
 * `nodemailer.createTransport` — deliberately provider-agnostic (Gmail with an App
 * Password, Resend's SMTP endpoint, anything else) rather than hardcoding one vendor's
 * API, so switching providers later is an env var change, not a code change.
 */

import type { NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import CredentialsProvider from "next-auth/providers/credentials";
import EmailProvider from "next-auth/providers/email";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { getDb } from "../db/client";
import { users, accounts, verificationTokens } from "../db/schema";
import { sendVerificationRequest } from "../utils/account/magicLinkEmail";
import { logEvent, sanitizeLogMeta } from "../utils/logger";

const adapter = process.env.DATABASE_URL
  ? DrizzleAdapter(getDb(), {
      usersTable: users,
      accountsTable: accounts,
      verificationTokensTable: verificationTokens,
    })
  : undefined;

const isPreview = process.env.VERCEL_ENV === "preview";
// `next dev` only (NODE_ENV is "development" nowhere else; VERCEL_ENV is unset locally).
// Lets a phone or emulator reach sign-in over the LAN, where Google's exact-match redirect
// URI can't work. Added alongside Google, so localhost Google sign-in still works.
/** True only under `next dev` (never on Vercel or in production). */
const isLocalDev = () => process.env.NODE_ENV === "development" && !process.env.VERCEL_ENV;

/** Email-only Credentials provider for previews and local dev. */
const stubProvider = () =>
  CredentialsProvider({
    id: "preview-stub",
    name: isLocalDev() ? "Local dev (no real login)" : "Preview (no real login)",
    credentials: {
      email: { label: "Email", type: "email" },
    },
    async authorize(credentials) {
      // Redundant guard: must never issue a session outside a Vercel preview
      // deployment or `next dev`, even if this were somehow reached another way.
      if (process.env.VERCEL_ENV !== "preview" && !isLocalDev()) return null;
      const email = credentials?.email?.trim().toLowerCase();
      if (!email) return null;
      return { id: email, email, name: email.split("@")[0] };
    },
  });

const providers: NextAuthOptions["providers"] = isPreview
  ? [stubProvider()]
  : [
      GoogleProvider({
        clientId: process.env.GOOGLE_CLIENT_ID || "",
        clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
        // See the account-linking note above `providers` — deliberate, not a default.
        allowDangerousEmailAccountLinking: true,
      }),
    ];

if (isLocalDev()) providers.push(stubProvider());

if (adapter && process.env.EMAIL_SERVER && process.env.EMAIL_FROM) {
  providers.push(
    EmailProvider({
      server: process.env.EMAIL_SERVER,
      from: process.env.EMAIL_FROM,
      // Branded to match the app's palette/fonts instead of next-auth's generic default
      // (which reads "Sign in to <raw host>" on an unstyled gray/blue template) — see
      // src/utils/account/magicLinkEmail.ts.
      sendVerificationRequest,
    }),
  );
}

export const authOptions: NextAuthOptions = {
  adapter,
  providers,
  session: { strategy: "jwt" },
  secret: process.env.NEXTAUTH_SECRET,
  // Custom sign-in page (app/auth/signin/), styled to match the rest of the app instead
  // of NextAuth's generic default-rendered picker. Web's own sign-in entry point
  // (SignInModal.tsx, an in-app lightbox) never navigates here — this exists for the
  // mobile sign-in bridge (app/api/auth/mobile-auth-start/route.ts), which has no in-app
  // lightbox context to render into and must send the browser tab it opens somewhere.
  // No separate `pages.error` is configured, so a failed attempt also redirects back
  // here with `?error=<code>`, which AuthSignInPage.tsx reads and displays.
  pages: {
    signIn: "/auth/signin",
  },
  // NextAuth's default logger writes straight to console, bypassing this app's
  // structured logEvent format — that would make adapter/DB failures (a failed
  // users/accounts write on sign-in, a bad verification token) invisible to the
  // same log queries every other route's failures show up in. `code` identifies
  // the specific NextAuth error/warning (e.g. "adapter_error_getUserByAccount");
  // kept in meta rather than the event name so this stays one greppable event.
  logger: {
    error(code, metadata) {
      const err = metadata instanceof Error ? metadata : (metadata as { error?: Error })?.error;
      logEvent(
        "error",
        "auth_error",
        "NextAuth error",
        sanitizeLogMeta({
          code,
          error: err instanceof Error ? err.message : String(metadata),
        }),
      );
    },
    warn(code) {
      logEvent("warn", "auth_warning", "NextAuth warning", sanitizeLogMeta({ code }));
    },
  },
  callbacks: {
    // Google accounts link to existing users by email (allowDangerousEmailAccountLinking),
    // and admin access keys off the email, so only a Google-verified address may sign in.
    async signIn({ account, profile }) {
      if (account?.provider !== "google") return true;
      return (profile as { email_verified?: boolean } | undefined)?.email_verified === true;
    },
    async jwt({ token, user }) {
      if (user) token.sub = user.id;
      return token;
    },
    async session({ session, token }) {
      if (session.user && token.sub) session.user.id = token.sub;
      return session;
    },
  },
};
