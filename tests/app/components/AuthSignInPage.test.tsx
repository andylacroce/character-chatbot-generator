import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import AuthSignInPage from "@/src/app/components/account/AuthSignInPage";

const mockSignIn = jest.fn();
const mockGetProviders = jest.fn();

jest.mock("next-auth/react", () => ({
  signIn: (...args: unknown[]) => mockSignIn(...args),
  getProviders: () => mockGetProviders(),
}));
jest.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("callbackUrl=%2Fchat"),
}));

describe("AuthSignInPage", () => {
  beforeEach(() => jest.clearAllMocks());

  it("offers Google and the magic link on a normal deployment", async () => {
    mockGetProviders.mockResolvedValue({ google: { id: "google" }, email: { id: "email" } });
    render(<AuthSignInPage />);
    expect(
      await screen.findByRole("button", { name: /continue with google/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /send magic link/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /no real login/i })).toBeNull();
  });

  it("shows only the email-only stub when it is available, and signs in as the typed email", async () => {
    mockGetProviders.mockResolvedValue({
      google: { id: "google" },
      email: { id: "email" },
      "preview-stub": { id: "preview-stub" },
    });
    render(<AuthSignInPage />);
    const submit = await screen.findByRole("button", { name: /no real login/i });
    expect(screen.queryByRole("button", { name: /continue with google/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /send magic link/i })).toBeNull();

    fireEvent.change(screen.getByLabelText("Test email address"), {
      target: { value: " tester@example.com " },
    });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(mockSignIn).toHaveBeenCalledWith("preview-stub", {
        email: "tester@example.com",
        callbackUrl: "/chat",
      }),
    );
  });
});
