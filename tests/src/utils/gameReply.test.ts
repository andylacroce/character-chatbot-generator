const mockCreate = jest.fn();
jest.mock("@anthropic-ai/sdk", () => ({
  default: function AnthropicMock() {
    return { messages: { create: mockCreate } };
  },
  __esModule: true,
}));

jest.mock("../../../src/utils/claude/claudeModelSelector", () => ({
  getClaudeModel: (_: string) => "claude-test",
}));

const mockLogEvent = jest.fn();
const mockSanitize = jest.fn((m: unknown) => m);
jest.mock("../../../src/utils/logger", () => ({
  logEvent: (...args: unknown[]) => mockLogEvent(...(args as unknown[])),
  sanitizeLogMeta: (m: unknown) => mockSanitize(m),
}));

// Required (not statically imported) after the mocks above are registered — a static
// import of a module that transitively constructs the (mocked) Anthropic client at
// import time gets hoisted above the `const mockCreate = jest.fn()` declarations by the
// CommonJS transform, causing a "Cannot access before initialization" TDZ error. Every
// other Anthropic-mocking test file in this repo (e.g. validate-character.test.ts,
// generate-avatar.test.ts) avoids this the same way.
const {
  getGameReply,
  getOpeningReply,
  getGuessReactionReply,
} = require("../../../src/utils/game/gameReply");

describe("gameReply", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("getGameReply", () => {
    it("returns the stripped/formatted reply text on the happy path", async () => {
      mockCreate.mockResolvedValueOnce({
        content: [{ type: "text", text: "*smiles* Hello, detective." }],
      });
      const reply = await getGameReply("You are a mystery character.", [], "Who are you?", 1);
      expect(reply).toBe("Hello, detective.");
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "claude-test",
          max_tokens: 220,
        }),
      );
    });

    describe("hidden-name guard", () => {
      const say = (text: string) =>
        mockCreate.mockResolvedValueOnce({ content: [{ type: "text", text }] });

      it("regenerates once when the reply names the hidden character unprompted", async () => {
        say("I am Bagheera, a panther.");
        say("I am a panther of the jungle.");
        const reply = await getGameReply("persona", [], "Who are you?", 1, undefined, "Bagheera");
        expect(reply).toBe("I am a panther of the jungle.");
        expect(mockCreate).toHaveBeenCalledTimes(2);
      });

      it("falls back to a neutral line when the retry leaks again", async () => {
        say("Bagheera here.");
        say("Call me Bagheera.");
        const reply = await getGameReply("persona", [], "Who are you?", 1, undefined, "Bagheera");
        expect(reply).toMatch(/work out for yourself/);
      });

      it("falls back to the neutral line when the retry is declined", async () => {
        say("Bagheera here.");
        mockCreate.mockResolvedValueOnce({ content: [], stop_reason: "refusal" });
        const reply = await getGameReply("persona", [], "Who are you?", 1, undefined, "Bagheera");
        expect(reply).toMatch(/work out for yourself/);
      });

      it("ignores the qualifier, matches whole words only, and allows names the player said", async () => {
        say("What a never-ending story.");
        expect(await getGameReply("persona", [], "hi", 1, undefined, "Eve (Garden of Eden)")).toBe(
          "What a never-ending story.",
        );
        say("Yes, Eve it is.");
        expect(await getGameReply("persona", [], "Is it Eve?", 1, undefined, "Eve")).toBe(
          "Yes, Eve it is.",
        );
        expect(mockCreate).toHaveBeenCalledTimes(2);
      });
    });

    it("throws ClaudeRefusalError when Claude declines, before the empty-content check", async () => {
      mockCreate.mockResolvedValueOnce({
        content: [],
        stop_reason: "refusal",
        stop_details: { type: "refusal", category: "cyber" },
      });
      await expect(getGameReply("persona", [], "hi", 1)).rejects.toMatchObject({
        name: "ClaudeRefusalError",
        category: "cyber",
      });
    });

    it("throws when Claude's response has no text content", async () => {
      mockCreate.mockResolvedValueOnce({ content: [{ type: "image" }] });
      await expect(getGameReply("persona", [], "hi", 1)).rejects.toThrow(
        "Generated game reply is empty.",
      );
    });

    it("throws when the response is not a valid Claude response shape", async () => {
      mockCreate.mockResolvedValueOnce({ notContent: true });
      await expect(getGameReply("persona", [], "hi", 1)).rejects.toThrow(
        "Invalid response from Claude",
      );
    });

    it("throws when the reply text is empty after trimming", async () => {
      mockCreate.mockResolvedValueOnce({ content: [{ type: "text", text: "   " }] });
      await expect(getGameReply("persona", [], "hi", 1)).rejects.toThrow(
        "Generated game reply is empty.",
      );
    });
  });

  describe("getOpeningReply", () => {
    it("returns whatever getGameReply would return on the happy path", async () => {
      mockCreate.mockResolvedValueOnce({
        content: [{ type: "text", text: "Greetings, mortal." }],
      });
      const reply = await getOpeningReply("persona prompt");
      expect(reply).toBe("Greetings, mortal.");
    });

    it("resolves to the fallback string and logs a warn event when the Claude call rejects", async () => {
      mockCreate.mockRejectedValueOnce(new Error("network blip"));
      const reply = await getOpeningReply("persona prompt");
      expect(reply).toBe("Hello there! Great to meet you, ask me anything.");
      expect(mockLogEvent).toHaveBeenCalledWith(
        "warn",
        "game_opening_reply_fallback",
        "Failed to generate a round's opening reply, using fallback",
        expect.any(Object),
      );
    });

    it("lets the hard spend cap through instead of falling back", async () => {
      const { SpendCapError } = require("../../../src/utils/claude/spendGuard");
      mockCreate.mockRejectedValueOnce(new SpendCapError());
      await expect(getOpeningReply("persona prompt")).rejects.toBeInstanceOf(SpendCapError);
    });

    it("never throws even when the underlying reply is empty", async () => {
      mockCreate.mockResolvedValueOnce({ content: [{ type: "text", text: "" }] });
      const reply = await getOpeningReply("persona prompt");
      expect(reply).toBe("Hello there! Great to meet you, ask me anything.");
      expect(mockLogEvent).toHaveBeenCalledWith(
        "warn",
        "game_opening_reply_fallback",
        expect.any(String),
        expect.any(Object),
      );
    });
  });

  describe("getGuessReactionReply", () => {
    it("generates a correct reaction from the confirmed verdict without receiving the raw guess", async () => {
      mockCreate.mockResolvedValueOnce({
        content: [{ type: "text", text: "Indeed, Venus was the one!" }],
      });

      const reply = await getGuessReactionReply("You are Athena.", "correct", "Venus");

      expect(reply).toBe("Indeed, Venus was the one!");
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          system: expect.stringMatching(
            /verdict is authoritative[\s\S]*same individual[\s\S]*Venus/i,
          ),
          messages: [
            {
              role: "user",
              content: expect.stringMatching(/confirmed game outcome[\s\S]*not revisit/i),
            },
          ],
        }),
      );
      expect(JSON.stringify(mockCreate.mock.calls[0][0])).not.toContain("Aphrodite");
    });

    it("falls back to an unambiguous correct reaction when generation fails", async () => {
      mockCreate.mockRejectedValueOnce(new Error("network blip"));

      const reply = await getGuessReactionReply("You are Athena.", "correct", "Venus");

      expect(reply).toBe("You got it, it was Venus!");
      expect(mockLogEvent).toHaveBeenCalledWith(
        "warn",
        "game_guess_reaction_fallback",
        expect.any(String),
        expect.objectContaining({ outcome: "correct" }),
      );
    });

    it.each([
      ["finalWrong", "Not quite. I was actually thinking of Venus."],
      ["wrong", "Not quite, want to try again?"],
    ])("falls back to a %s template when generation fails", async (outcome, expected) => {
      mockCreate.mockRejectedValueOnce(new Error("network blip"));

      await expect(getGuessReactionReply("You are Athena.", outcome, "Venus")).resolves.toBe(
        expected,
      );
    });
  });
});
