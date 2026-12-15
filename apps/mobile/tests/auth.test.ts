import * as WebBrowser from "expo-web-browser";
import * as Linking from "expo-linking";
import { isRunningInExpoGo } from "expo";

jest.mock("expo", () => ({
  ...jest.requireActual("expo"),
  isRunningInExpoGo: jest.fn(() => false),
}));
jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { hostUri: "10.0.0.39:8081" } },
}));

jest.mock("expo-crypto", () => ({
  getRandomBytes: jest.fn((n: number) => new Uint8Array(n).map((_, i) => i * 7)),
  digestStringAsync: jest.fn(() => Promise.resolve("ab+/cd==")),
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  CryptoEncoding: { BASE64: "base64" },
}));

jest.mock("../src/authToken", () => ({
  setAuthToken: jest.fn(() => Promise.resolve()),
  clearAuthToken: jest.fn(() => Promise.resolve()),
  loadAuthToken: jest.fn(() => Promise.resolve(null)),
  getCachedAuthToken: jest.fn(() => null),
}));

import { getMobileSession, signIn, signOut } from "../src/auth";
import { clearAuthToken, setAuthToken } from "../src/authToken";
import { API_BASE_URL, ApiError, apiFetch } from "../src/api";

jest.mock("../src/api", () => ({
  ...jest.requireActual("../src/api"),
  apiFetch: jest.fn(),
}));

describe("auth", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("signIn", () => {
    it("returns cancelled when the user dismisses the tab", async () => {
      (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValueOnce({ type: "cancel" });
      await expect(signIn()).resolves.toEqual({ ok: false, error: "cancelled" });
    });

    it("returns cancelled on a dismiss result too", async () => {
      (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValueOnce({ type: "dismiss" });
      await expect(signIn()).resolves.toEqual({ ok: false, error: "cancelled" });
    });

    it("returns failed on any other non-success result", async () => {
      (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValueOnce({ type: "locked" });
      await expect(signIn()).resolves.toEqual({ ok: false, error: "failed" });
    });

    it("returns failed on success with no url", async () => {
      (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValueOnce({ type: "success" });
      await expect(signIn()).resolves.toEqual({ ok: false, error: "failed" });
    });

    it("surfaces a backend-reported error query param", async () => {
      (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValueOnce({
        type: "success",
        url: "character-chatbot-mobile://auth?error=access_denied",
      });
      (Linking.parse as jest.Mock).mockReturnValueOnce({
        queryParams: { error: "access_denied" },
      });
      await expect(signIn()).resolves.toEqual({ ok: false, error: "access_denied" });
    });

    it("returns missing_code when success carries neither code nor error", async () => {
      (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValueOnce({
        type: "success",
        url: "character-chatbot-mobile://auth",
      });
      (Linking.parse as jest.Mock).mockReturnValueOnce({ queryParams: {} });
      await expect(signIn()).resolves.toEqual({ ok: false, error: "missing_code" });
      expect(apiFetch).not.toHaveBeenCalled();
    });

    function succeedWithCode() {
      (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValueOnce({
        type: "success",
        url: "character-chatbot-mobile://auth?code=the-code",
      });
      (Linking.parse as jest.Mock).mockReturnValueOnce({ queryParams: { code: "the-code" } });
    }

    it("redeems the code with the PKCE verifier, persists the token and returns ok", async () => {
      succeedWithCode();
      (apiFetch as jest.Mock).mockResolvedValueOnce({ token: "abc123" });

      await expect(signIn()).resolves.toEqual({ ok: true });

      const [path, options] = (apiFetch as jest.Mock).mock.calls[0];
      expect(path).toBe("/api/auth/mobile-token");
      expect(options.method).toBe("POST");
      const body = JSON.parse(options.body);
      expect(body.code).toBe("the-code");
      expect(body.code_verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(setAuthToken).toHaveBeenCalledWith("abc123");
    });

    it("sends an S256 challenge in the start URL, base64url without padding", async () => {
      (Linking.createURL as jest.Mock).mockReturnValueOnce("character-chatbot-mobile://auth");
      (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValueOnce({ type: "cancel" });

      await signIn();

      expect(WebBrowser.openAuthSessionAsync).toHaveBeenCalledWith(
        `${API_BASE_URL}/api/auth/mobile-auth-start?redirect_uri=${encodeURIComponent(
          "character-chatbot-mobile://auth",
        )}&code_challenge=ab-_cd&code_challenge_method=S256`,
        "character-chatbot-mobile://auth",
      );
    });

    it("returns through Expo Go's exp://<dev host>/--/auth URL, not the app's own scheme", async () => {
      (isRunningInExpoGo as jest.Mock).mockReturnValueOnce(true);
      (WebBrowser.openAuthSessionAsync as jest.Mock).mockResolvedValueOnce({ type: "cancel" });

      await signIn();

      expect(WebBrowser.openAuthSessionAsync).toHaveBeenCalledWith(
        expect.stringContaining(encodeURIComponent("exp://10.0.0.39:8081/--/auth")),
        "exp://10.0.0.39:8081/--/auth",
      );
    });

    it("returns missing_token when the exchange returns no token", async () => {
      succeedWithCode();
      (apiFetch as jest.Mock).mockResolvedValueOnce({ token: "" });
      await expect(signIn()).resolves.toEqual({ ok: false, error: "missing_token" });
      expect(setAuthToken).not.toHaveBeenCalled();
    });

    it.each([
      [new ApiError(400, '{"error":"invalid_grant"}'), "invalid_grant"],
      [new ApiError(429, "slow down"), "rate_limited"],
      [new ApiError(500, "boom"), "failed"],
      [new Error("network"), "failed"],
    ])("maps an exchange failure (%#) to %s", async (failure, expected) => {
      succeedWithCode();
      (apiFetch as jest.Mock).mockRejectedValueOnce(failure);
      await expect(signIn()).resolves.toEqual({ ok: false, error: expected });
      expect(setAuthToken).not.toHaveBeenCalled();
    });
  });

  describe("signOut", () => {
    it("clears the persisted token", async () => {
      await signOut();
      expect(clearAuthToken).toHaveBeenCalled();
    });
  });

  describe("getMobileSession", () => {
    it("fetches the mobile session endpoint", async () => {
      (apiFetch as jest.Mock).mockResolvedValueOnce({ userId: null, email: null, name: null });
      await getMobileSession();
      expect(apiFetch).toHaveBeenCalledWith("/api/auth/mobile-session");
    });
  });
});
