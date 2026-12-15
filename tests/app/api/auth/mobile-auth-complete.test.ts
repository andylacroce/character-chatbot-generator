/** @jest-environment node */
import { asHandler } from "../../../helpers/asHandler";
const mockGetToken = jest.fn();
const mockSignCode = jest.fn();
jest.mock("next-auth/jwt", () => ({ getToken: (...args: unknown[]) => mockGetToken(...args) }));
const mockVerify = jest.fn();
jest.mock("../../../../src/utils/account/mobileAuthState", () => ({
  verifyMobileAuthState: (...args: unknown[]) => mockVerify(...args),
  signMobileAuthCode: (...args: unknown[]) => mockSignCode(...args),
}));
jest.mock("../../../../src/utils/logger", () => ({
  logEvent: jest.fn(),
  sanitizeLogMeta: (m: unknown) => m,
}));

import type { NextApiRequest, NextApiResponse } from "next";
import * as route from "../../../../src/app/api/auth/mobile-auth-complete/route";
const handler = asHandler(route);

const REDIRECT = "character-chatbot-mobile://auth";
const CHALLENGE = "A".repeat(43);

function run(query: Record<string, unknown>, method = "GET") {
  const res = {
    status: jest.fn().mockReturnThis(),
    send: jest.fn(),
    end: jest.fn(),
    redirect: jest.fn(),
    setHeader: jest.fn(),
  } as unknown as NextApiResponse;
  return (handler as (req: NextApiRequest, res: NextApiResponse) => Promise<void>)(
    { method, query, headers: {} } as unknown as NextApiRequest,
    res,
  ).then(() => res);
}

describe("mobile-auth-complete", () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...OLD_ENV, NEXTAUTH_SECRET: "secret" };
    mockVerify.mockResolvedValue({ redirectUri: REDIRECT, challenge: CHALLENGE });
    mockGetToken.mockResolvedValue({ sub: "u1", email: "a@b.c", name: "Ada", picture: "x" });
    mockSignCode.mockResolvedValue("auth-code");
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it("mints a code with only sub/email/name/challenge and redirects with ?code, never ?token", async () => {
    const res = await run({ state: "s" });
    expect(mockSignCode).toHaveBeenCalledWith({
      sub: "u1",
      email: "a@b.c",
      name: "Ada",
      challenge: CHALLENGE,
    });
    expect(res.redirect).toHaveBeenCalledWith(302, `${REDIRECT}?code=auth-code`);
    expect((res.redirect as jest.Mock).mock.calls[0][1]).not.toContain("token");
  });

  it("rejects a missing, invalid or expired state without minting anything", async () => {
    expect((await run({})).status).toHaveBeenCalledWith(400);
    mockVerify.mockResolvedValue(null);
    expect((await run({ state: "bad" })).status).toHaveBeenCalledWith(400);
    expect(mockSignCode).toHaveBeenCalledTimes(0);
  });

  it("redirects back with an error when sign-in did not complete", async () => {
    mockGetToken.mockResolvedValue(null);
    const res = await run({ state: "s" });
    expect(res.redirect).toHaveBeenCalledWith(302, `${REDIRECT}?error=not_signed_in`);
    expect(mockSignCode).toHaveBeenCalledTimes(0);
  });

  it("redirects back with an error when NEXTAUTH_SECRET is missing", async () => {
    delete process.env.NEXTAUTH_SECRET;
    const res = await run({ state: "s" });
    expect(res.redirect).toHaveBeenCalledWith(302, `${REDIRECT}?error=server_misconfigured`);
  });

  it("nulls non-string email/name claims", async () => {
    mockGetToken.mockResolvedValue({ sub: "u1", email: 1, name: {} });
    await run({ state: "s" });
    expect(mockSignCode.mock.calls[0][0]).toEqual({
      sub: "u1",
      email: null,
      name: null,
      challenge: CHALLENGE,
    });
  });
});
