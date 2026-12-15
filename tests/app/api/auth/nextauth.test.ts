/** @jest-environment node */
import { NextRequest } from "next/server";

const mockAuthHandler = jest.fn();

jest.mock("next-auth", () => ({
  __esModule: true,
  default:
    () =>
    (...a: unknown[]) =>
      mockAuthHandler(...a),
}));
jest.mock("../../../../src/auth/authOptions", () => ({ authOptions: {} }));
jest.mock("../../../../src/utils/server/withRoute", () => ({
  withRoute: (limit: unknown, handler: unknown) => {
    return (...args: unknown[]) => {
      (handler as (...a: unknown[]) => unknown)(...args);
      return limit ? "limited" : "unlimited";
    };
  },
}));

import { GET, POST } from "../../../../src/app/api/auth/[...nextauth]/route";

const ctx = { params: Promise.resolve({ nextauth: [] }) };
const req = (path: string) => new NextRequest(`http://localhost${path}`);

describe("Auth.js route rate limiting", () => {
  it("limits sign-in POSTs and OAuth/email callbacks", () => {
    expect(POST(req("/api/auth/signin/email"), ctx)).toBe("limited");
    expect(GET(req("/api/auth/callback/google"), ctx)).toBe("limited");
  });

  it("leaves session and CSRF reads unlimited", () => {
    expect(GET(req("/api/auth/session"), ctx)).toBe("unlimited");
    expect(GET(req("/api/auth/csrf"), ctx)).toBe("unlimited");
  });
});
