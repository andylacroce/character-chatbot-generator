// next-auth/jwt pulls in an ESM-only jose that Jest can't load, so a stand-in that, like the
// real one, binds a token to its secret and salt and rejects anything else.
jest.mock("next-auth/jwt", () => ({
  encode: async ({
    token,
    secret,
    salt,
    maxAge,
  }: {
    token: object;
    secret: string;
    salt: string;
    maxAge: number;
  }) =>
    Buffer.from(
      JSON.stringify({ token, secret, salt, expires: Date.now() + maxAge * 1000 }),
    ).toString("base64url"),
  decode: async ({ token, secret, salt }: { token: string; secret: string; salt: string }) => {
    const parsed = JSON.parse(Buffer.from(token, "base64url").toString());
    if (parsed.secret !== secret || parsed.salt !== salt) throw new Error("bad token");
    if (Date.now() > parsed.expires) throw new Error("expired");
    return parsed.token;
  },
}));

import {
  signMobileAuthState,
  verifyMobileAuthState,
  signMobileAuthCode,
  verifyMobileAuthCode,
  isAllowedRedirectUri,
} from "../../src/utils/account/mobileAuthState";

const CHALLENGE = "A".repeat(43);

describe("mobileAuthState", () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    process.env = { ...OLD_ENV, NEXTAUTH_SECRET: "test-secret-for-state" };
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it("round-trips a redirect URI through the signed state", async () => {
    const state = await signMobileAuthState("character-chatbot-mobile://auth", CHALLENGE);
    await expect(verifyMobileAuthState(state)).resolves.toEqual({
      redirectUri: "character-chatbot-mobile://auth",
      challenge: CHALLENGE,
    });
  });

  it("rejects a validly signed state whose redirectUri is not a string", async () => {
    const forged = Buffer.from(
      JSON.stringify({
        token: { redirectUri: 42, challenge: CHALLENGE },
        secret: "test-secret-for-state",
        salt: "mobile-auth-state",
      }),
    ).toString("base64url");
    await expect(verifyMobileAuthState(forged)).resolves.toBeNull();
  });

  it("fails closed when NEXTAUTH_SECRET is missing", async () => {
    delete process.env.NEXTAUTH_SECRET;
    await expect(
      signMobileAuthState("character-chatbot-mobile://auth", CHALLENGE),
    ).rejects.toThrow();
    await expect(verifyMobileAuthState("anything")).resolves.toBeNull();
  });

  it("allows Expo Go redirects only outside production", () => {
    const exp = "exp://abc.exp.direct/--/auth";
    expect(isAllowedRedirectUri(exp)).toBe(true);
    process.env.VERCEL_ENV = "production";
    expect(isAllowedRedirectUri(exp)).toBe(false);
    expect(isAllowedRedirectUri("character-chatbot-mobile://auth")).toBe(true);
    delete process.env.VERCEL_ENV;
  });

  it("rejects garbage, a tampered state, and a state signed with another secret", async () => {
    await expect(verifyMobileAuthState("not-a-jwe")).resolves.toBeNull();
    const state = await signMobileAuthState("character-chatbot-mobile://auth", CHALLENGE);
    await expect(verifyMobileAuthState(`${state.slice(0, -4)}AAAA`)).resolves.toBeNull();
    process.env.NEXTAUTH_SECRET = "a-different-secret";
    await expect(verifyMobileAuthState(state)).resolves.toBeNull();
  });

  it("rejects a state whose challenge is missing or malformed", async () => {
    for (const challenge of [undefined, "short", `${"A".repeat(42)}=`]) {
      const forged = Buffer.from(
        JSON.stringify({
          token: { redirectUri: "character-chatbot-mobile://auth", challenge },
          secret: "test-secret-for-state",
          salt: "mobile-auth-state",
          expires: Date.now() + 1000,
        }),
      ).toString("base64url");
      await expect(verifyMobileAuthState(forged)).resolves.toBeNull();
    }
  });

  describe("authorization code", () => {
    const claims = { sub: "u1", email: "a@b.c", name: "Ada", challenge: CHALLENGE };

    it("round-trips its claims", async () => {
      const code = await signMobileAuthCode(claims);
      await expect(verifyMobileAuthCode(code)).resolves.toEqual(claims);
    });

    it("gives each code a unique id", async () => {
      expect(await signMobileAuthCode(claims)).not.toBe(await signMobileAuthCode(claims));
    });

    it("is not interchangeable with a state token", async () => {
      const state = await signMobileAuthState("character-chatbot-mobile://auth", CHALLENGE);
      await expect(verifyMobileAuthCode(state)).resolves.toBeNull();
      const code = await signMobileAuthCode(claims);
      await expect(verifyMobileAuthState(code)).resolves.toBeNull();
    });

    it("expires after 60 seconds", async () => {
      const code = await signMobileAuthCode(claims);
      const now = Date.now();
      const spy = jest.spyOn(Date, "now").mockReturnValue(now + 61_000);
      await expect(verifyMobileAuthCode(code)).resolves.toBeNull();
      spy.mockRestore();
      await expect(verifyMobileAuthCode(code)).resolves.toEqual(claims);
    });

    it("nulls non-string email/name and rejects a code with no subject", async () => {
      const forge = (token: object) =>
        Buffer.from(
          JSON.stringify({
            token,
            secret: "test-secret-for-state",
            salt: "mobile-auth-code",
            expires: Date.now() + 1000,
          }),
        ).toString("base64url");
      await expect(
        verifyMobileAuthCode(forge({ sub: "u1", email: 1, name: {}, challenge: CHALLENGE })),
      ).resolves.toEqual({ sub: "u1", email: null, name: null, challenge: CHALLENGE });
      await expect(verifyMobileAuthCode(forge({ challenge: CHALLENGE }))).resolves.toBeNull();
    });

    it("fails closed when NEXTAUTH_SECRET is missing", async () => {
      delete process.env.NEXTAUTH_SECRET;
      await expect(signMobileAuthCode(claims)).rejects.toThrow();
      await expect(verifyMobileAuthCode("anything")).resolves.toBeNull();
    });
  });
});
