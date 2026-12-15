// authOptions.ts statically imports @auth/drizzle-adapter, which ships pure ESM and
// pulls in drizzle-orm transitively — neither is on Jest's transformIgnorePatterns
// allowlist (kept narrow, matching this repo's convention of mocking external SDKs at
// the boundary rather than executing them for real). Mock both unconditionally so the
// real ESM modules are never parsed by Jest, regardless of which test runs.
const fakeDb = { __db: true };
jest.mock("../../../src/db/client", () => ({ getDb: () => fakeDb }));
const fakeAdapter = { __adapter: true };
const mockDrizzleAdapter = jest.fn().mockReturnValue(fakeAdapter);
jest.mock("@auth/drizzle-adapter", () => ({
  DrizzleAdapter: (...args: unknown[]) => mockDrizzleAdapter(...args),
}));

describe("auth/authOptions", () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...OLD_ENV };
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it("has no adapter when DATABASE_URL is not configured", async () => {
    await jest.isolateModulesAsync(async () => {
      delete process.env.DATABASE_URL;
      const { authOptions } = require("../../../src/auth/authOptions");
      expect(authOptions.adapter).toBeUndefined();
      expect(mockDrizzleAdapter).not.toHaveBeenCalled();
    });
  });

  it("attaches a Drizzle adapter when DATABASE_URL is configured", async () => {
    await jest.isolateModulesAsync(async () => {
      process.env.DATABASE_URL = "postgres://user:pass@host/db";

      const { authOptions } = require("../../../src/auth/authOptions");

      expect(authOptions.adapter).toBe(fakeAdapter);
      expect(mockDrizzleAdapter).toHaveBeenCalledWith(
        fakeDb,
        expect.objectContaining({
          usersTable: expect.anything(),
          accountsTable: expect.anything(),
        }),
      );
    });
  });

  describe("signIn callback", () => {
    const load = async (run: (signIn: (args: unknown) => Promise<boolean>) => Promise<void>) =>
      jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        const { authOptions } = require("../../../src/auth/authOptions");
        await run(authOptions.callbacks.signIn);
      });

    it("lets a Google account in only when Google verified its email", async () => {
      await load(async (signIn) => {
        const google = { provider: "google" };
        await expect(signIn({ account: google, profile: { email_verified: true } })).resolves.toBe(
          true,
        );
        for (const profile of [{ email_verified: false }, {}, undefined]) {
          await expect(signIn({ account: google, profile })).resolves.toBe(false);
        }
      });
    });

    it("does not gate other providers", async () => {
      await load(async (signIn) => {
        await expect(signIn({ account: { provider: "email" }, profile: undefined })).resolves.toBe(
          true,
        );
        await expect(signIn({ account: null, profile: undefined })).resolves.toBe(true);
      });
    });
  });

  describe("preview stub provider", () => {
    it('is absent when VERCEL_ENV is not "preview", leaving Google as the real provider', async () => {
      await jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        delete process.env.VERCEL_ENV;
        const { authOptions } = require("../../../src/auth/authOptions");
        expect(authOptions.providers).toHaveLength(1);
        expect(
          authOptions.providers.some(
            (p: { id: string; options?: { id?: string } }) =>
              (p.options?.id ?? p.id) === "preview-stub",
          ),
        ).toBe(false);
        expect(authOptions.providers.some((p: { id: string }) => p.id === "google")).toBe(true);
      });
    });

    it("sets allowDangerousEmailAccountLinking on Google", async () => {
      // Deliberate opt-in (see authOptions.ts's doc comment) — kept even with a single
      // provider so re-adding a second one later doesn't need to revisit this decision.
      await jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        delete process.env.VERCEL_ENV;
        const { authOptions } = require("../../../src/auth/authOptions");
        type ProviderWithOptions = {
          id: string;
          options?: { allowDangerousEmailAccountLinking?: boolean };
        };
        const google = authOptions.providers.find((p: ProviderWithOptions) => p.id === "google");
        expect(google.options.allowDangerousEmailAccountLinking).toBe(true);
      });
    });

    it('is absent in production even if VERCEL_ENV were somehow "production"', async () => {
      await jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        process.env.VERCEL_ENV = "production";
        const { authOptions } = require("../../../src/auth/authOptions");
        expect(
          authOptions.providers.some(
            (p: { id: string; options?: { id?: string } }) =>
              (p.options?.id ?? p.id) === "preview-stub",
          ),
        ).toBe(false);
      });
    });

    it('replaces Google entirely (not adds alongside) when VERCEL_ENV is "preview"', async () => {
      await jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        process.env.VERCEL_ENV = "preview";
        const { authOptions } = require("../../../src/auth/authOptions");
        // Google is excluded on preview: it has no credentials configured there
        // and would just fail if offered alongside the stub.
        expect(authOptions.providers).toHaveLength(1);
        expect(
          authOptions.providers.some(
            (p: { id: string; options?: { id?: string } }) =>
              (p.options?.id ?? p.id) === "preview-stub",
          ),
        ).toBe(true);
        expect(authOptions.providers.some((p: { id: string }) => p.id === "google")).toBe(false);
      });
    });

    it("is added alongside Google under `next dev` (NODE_ENV=development, no VERCEL_ENV), never in production", async () => {
      const env = process.env as Record<string, string | undefined>;
      const saved = env.NODE_ENV;
      try {
        const ids = async (nodeEnv: string, vercelEnv?: string) => {
          let out: string[] = [];
          await jest.isolateModulesAsync(async () => {
            delete process.env.DATABASE_URL;
            env.NODE_ENV = nodeEnv;
            if (vercelEnv) env.VERCEL_ENV = vercelEnv;
            else delete env.VERCEL_ENV;
            const { authOptions } = require("../../../src/auth/authOptions");
            out = authOptions.providers.map(
              (p: { id: string; options?: { id?: string } }) => p.options?.id ?? p.id,
            );
          });
          return out;
        };
        expect(await ids("development")).toEqual(["google", "preview-stub"]);
        expect(await ids("production")).toEqual(["google"]);
        expect(await ids("development", "production")).toEqual(["google"]);
      } finally {
        env.NODE_ENV = saved;
        delete env.VERCEL_ENV;
      }
    });

    it("authorize() returns an ephemeral identity for a valid email on preview", async () => {
      await jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        process.env.VERCEL_ENV = "preview";
        const { authOptions } = require("../../../src/auth/authOptions");
        const stub = authOptions.providers.find(
          (p: { id: string; options?: { id?: string } }) =>
            (p.options?.id ?? p.id) === "preview-stub",
        );
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const user = await (stub as any).options.authorize({ email: "Test@Example.com  " });
        expect(user).toEqual({ id: "test@example.com", email: "test@example.com", name: "test" });
      });
    });

    it("authorize() rejects a missing email", async () => {
      await jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        process.env.VERCEL_ENV = "preview";
        const { authOptions } = require("../../../src/auth/authOptions");
        const stub = authOptions.providers.find(
          (p: { id: string; options?: { id?: string } }) =>
            (p.options?.id ?? p.id) === "preview-stub",
        );
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const user = await (stub as any).options.authorize({});
        expect(user).toBeNull();
      });
    });

    it("authorize() rejects even if VERCEL_ENV changed after the provider was built", async () => {
      await jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        process.env.VERCEL_ENV = "preview";
        const { authOptions } = require("../../../src/auth/authOptions");
        const stub = authOptions.providers.find(
          (p: { id: string; options?: { id?: string } }) =>
            (p.options?.id ?? p.id) === "preview-stub",
        );
        process.env.VERCEL_ENV = "production";
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const user = await (stub as any).options.authorize({ email: "test@example.com" });
        expect(user).toBeNull();
      });
    });
  });

  describe("email (magic-link) provider", () => {
    it("is absent when EMAIL_SERVER/EMAIL_FROM are not configured, even with an adapter", async () => {
      await jest.isolateModulesAsync(async () => {
        process.env.DATABASE_URL = "postgres://user:pass@host/db";
        delete process.env.EMAIL_SERVER;
        delete process.env.EMAIL_FROM;
        const { authOptions } = require("../../../src/auth/authOptions");
        expect(authOptions.providers.some((p: { id: string }) => p.id === "email")).toBe(false);
      });
    });

    it("is absent when EMAIL_SERVER/EMAIL_FROM are set but there is no adapter (no DATABASE_URL)", async () => {
      await jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        process.env.EMAIL_SERVER = "smtps://user:pass@smtp.example.com:465";
        process.env.EMAIL_FROM = "noreply@example.com";
        const { authOptions } = require("../../../src/auth/authOptions");
        expect(authOptions.providers.some((p: { id: string }) => p.id === "email")).toBe(false);
      });
    });

    it("is present when EMAIL_SERVER/EMAIL_FROM are set alongside a real adapter", async () => {
      await jest.isolateModulesAsync(async () => {
        process.env.DATABASE_URL = "postgres://user:pass@host/db";
        process.env.EMAIL_SERVER = "smtps://user:pass@smtp.example.com:465";
        process.env.EMAIL_FROM = "noreply@example.com";
        const { authOptions } = require("../../../src/auth/authOptions");
        const email = authOptions.providers.find((p: { id: string }) => p.id === "email");
        expect(email).toBeDefined();
        expect(email.options.server).toBe(process.env.EMAIL_SERVER);
        expect(email.options.from).toBe("noreply@example.com");
        expect(typeof email.options.sendVerificationRequest).toBe("function");
      });
    });

    it("is offered alongside Google on production, not just preview (no OAuth redirect restriction applies to it)", async () => {
      await jest.isolateModulesAsync(async () => {
        process.env.DATABASE_URL = "postgres://user:pass@host/db";
        process.env.EMAIL_SERVER = "smtps://user:pass@smtp.example.com:465";
        process.env.EMAIL_FROM = "noreply@example.com";
        delete process.env.VERCEL_ENV;
        const { authOptions } = require("../../../src/auth/authOptions");
        expect(authOptions.providers.some((p: { id: string }) => p.id === "google")).toBe(true);
        expect(authOptions.providers.some((p: { id: string }) => p.id === "email")).toBe(true);
      });
    });

    it("passes verificationTokensTable to the Drizzle adapter", async () => {
      await jest.isolateModulesAsync(async () => {
        process.env.DATABASE_URL = "postgres://user:pass@host/db";
        require("../../../src/auth/authOptions");
        expect(mockDrizzleAdapter).toHaveBeenCalledWith(
          fakeDb,
          expect.objectContaining({ verificationTokensTable: expect.anything() }),
        );
      });
    });
  });

  it("uses the JWT session strategy", async () => {
    await jest.isolateModulesAsync(async () => {
      delete process.env.DATABASE_URL;
      const { authOptions } = require("../../../src/auth/authOptions");
      expect(authOptions.session).toEqual({ strategy: "jwt" });
    });
  });

  describe("callbacks", () => {
    it("jwt callback copies user.id onto token.sub when a user is present", async () => {
      await jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        const { authOptions } = require("../../../src/auth/authOptions");
        const token = { sub: undefined } as { sub?: string };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = await (authOptions.callbacks as any).jwt({
          token,
          user: { id: "user-123" },
        });
        expect(result.sub).toBe("user-123");
      });
    });

    it("jwt callback leaves token unchanged when no user is present", async () => {
      await jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        const { authOptions } = require("../../../src/auth/authOptions");
        const token = { sub: "existing-sub" };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = await (authOptions.callbacks as any).jwt({ token });
        expect(result.sub).toBe("existing-sub");
      });
    });

    it("session callback copies token.sub onto session.user.id", async () => {
      await jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        const { authOptions } = require("../../../src/auth/authOptions");
        const session = { user: { email: "a@b.com" } } as { user: { email: string; id?: string } };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = await (authOptions.callbacks as any).session({
          session,
          token: { sub: "user-123" },
        });
        expect(result.user.id).toBe("user-123");
      });
    });

    it("session callback is a no-op when there is no session.user", async () => {
      await jest.isolateModulesAsync(async () => {
        delete process.env.DATABASE_URL;
        const { authOptions } = require("../../../src/auth/authOptions");
        const session = {} as { user?: { id?: string } };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = await (authOptions.callbacks as any).session({
          session,
          token: { sub: "user-123" },
        });
        expect(result.user).toBeUndefined();
      });
    });
  });
});
