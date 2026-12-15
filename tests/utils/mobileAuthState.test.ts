// next-auth/jwt pulls in an ESM-only jose that Jest can't load, so a stand-in that, like the
// real one, binds a token to its secret and salt and rejects anything else.
jest.mock("next-auth/jwt", () => ({
  encode: async ({ token, secret, salt }: { token: object; secret: string; salt: string }) =>
    Buffer.from(JSON.stringify({ token, secret, salt })).toString("base64url"),
  decode: async ({ token, secret, salt }: { token: string; secret: string; salt: string }) => {
    const parsed = JSON.parse(Buffer.from(token, "base64url").toString());
    if (parsed.secret !== secret || parsed.salt !== salt) throw new Error("bad token");
    return parsed.token;
  },
}));

import {
  signMobileAuthState,
  verifyMobileAuthState,
  isAllowedRedirectUri,
} from "../../src/utils/account/mobileAuthState";

describe("mobileAuthState", () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    process.env = { ...OLD_ENV, NEXTAUTH_SECRET: "test-secret-for-state" };
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it("round-trips a redirect URI through the signed state", async () => {
    const state = await signMobileAuthState("character-chatbot-mobile://auth");
    await expect(verifyMobileAuthState(state)).resolves.toEqual({
      redirectUri: "character-chatbot-mobile://auth",
    });
  });

  it("rejects a validly signed state whose redirectUri is not a string", async () => {
    const forged = Buffer.from(
      JSON.stringify({
        token: { redirectUri: 42 },
        secret: "test-secret-for-state",
        salt: "mobile-auth-state",
      }),
    ).toString("base64url");
    await expect(verifyMobileAuthState(forged)).resolves.toBeNull();
  });

  it("fails closed when NEXTAUTH_SECRET is missing", async () => {
    delete process.env.NEXTAUTH_SECRET;
    await expect(signMobileAuthState("character-chatbot-mobile://auth")).rejects.toThrow();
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
    const state = await signMobileAuthState("character-chatbot-mobile://auth");
    await expect(verifyMobileAuthState(`${state.slice(0, -4)}AAAA`)).resolves.toBeNull();
    process.env.NEXTAUTH_SECRET = "a-different-secret";
    await expect(verifyMobileAuthState(state)).resolves.toBeNull();
  });
});
