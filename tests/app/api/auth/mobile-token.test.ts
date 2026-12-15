/** @jest-environment node */
import { createHash } from "crypto";
import { asHandler } from "../../../helpers/asHandler";
const mockEncode = jest.fn();
jest.mock("next-auth/jwt", () => ({ encode: (...args: unknown[]) => mockEncode(...args) }));
const mockVerifyCode = jest.fn();
jest.mock("../../../../src/utils/account/mobileAuthState", () => ({
  verifyMobileAuthCode: (...args: unknown[]) => mockVerifyCode(...args),
}));
jest.mock("../../../../src/utils/logger", () => ({
  logEvent: jest.fn(),
  sanitizeLogMeta: (m: unknown) => m,
}));

import type { NextApiRequest, NextApiResponse } from "next";
import * as route from "../../../../src/app/api/auth/mobile-token/route";
const handler = asHandler(route);

const VERIFIER = "v".repeat(43);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

function run(body: unknown, method = "POST") {
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
    end: jest.fn(),
    setHeader: jest.fn(),
  } as unknown as NextApiResponse;
  return (handler as (req: NextApiRequest, res: NextApiResponse) => Promise<void>)(
    { method, body, headers: {}, query: {} } as unknown as NextApiRequest,
    res,
  ).then(() => res);
}

describe("mobile-token", () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...OLD_ENV, NEXTAUTH_SECRET: "secret" };
    mockVerifyCode.mockResolvedValue({
      sub: "u1",
      email: "a@b.c",
      name: "Ada",
      challenge: CHALLENGE,
    });
    mockEncode.mockResolvedValue("bearer-token");
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it("exchanges a code and the right verifier for a 30-day bearer token", async () => {
    const res = await run({ code: "c", code_verifier: VERIFIER });
    expect(mockEncode).toHaveBeenCalledWith({
      token: { sub: "u1", email: "a@b.c", name: "Ada" },
      secret: "secret",
      maxAge: 30 * 24 * 60 * 60,
    });
    expect(res.json).toHaveBeenCalledWith({ token: "bearer-token" });
  });

  it("rejects a wrong verifier without minting a token", async () => {
    const res = await run({ code: "c", code_verifier: "w".repeat(43) });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "invalid_grant" });
    expect(mockEncode).not.toHaveBeenCalled();
  });

  it("rejects an expired, tampered or wrong-salt code (including a state token)", async () => {
    mockVerifyCode.mockResolvedValue(null);
    const res = await run({ code: "state-token", code_verifier: VERIFIER });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "invalid_grant" });
    expect(mockEncode).not.toHaveBeenCalled();
  });

  it.each([
    [{}],
    [{ code: "c" }],
    [{ code_verifier: VERIFIER }],
    [{ code: 1, code_verifier: VERIFIER }],
    [{ code: "", code_verifier: VERIFIER }],
    [{ code: "c".repeat(4097), code_verifier: VERIFIER }],
    [{ code: "c", code_verifier: "v".repeat(129) }],
  ])("rejects missing or oversized fields %#", async (body) => {
    const res = await run(body);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "invalid_request" });
    expect(mockVerifyCode).not.toHaveBeenCalled();
  });

  it("returns 500 when NEXTAUTH_SECRET is missing", async () => {
    delete process.env.NEXTAUTH_SECRET;
    const res = await run({ code: "c", code_verifier: VERIFIER });
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: "server_misconfigured" });
  });

  it("serves POST only", async () => {
    const res = await run(undefined, "GET");
    expect(res.status).toHaveBeenCalledWith(405);
  });
});
