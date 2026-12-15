import {
  INTRO_PROMPT,
  buildChatRequest,
  chatReplyMessage,
  formatChatHistory,
  formatTranscriptText,
  longerHistory,
  parseChatMessages,
  retryWithBackoff,
  httpError,
  isRetryable,
  chatErrorMessage,
  SPEND_CAP,
  REPLY_DECLINED,
} from "./chat";
import type { CharacterVoiceConfig } from "./types";

const voice = {
  languageCodes: ["en-GB"],
  name: "en-GB-Wavenet-B",
} as unknown as CharacterVoiceConfig;
const bot = { name: "Ada", personality: "Witty.", gender: "female" };

describe("formatChatHistory", () => {
  it("labels the bot's turns Bot: and everything else User:", () => {
    const out = formatChatHistory(
      [
        { sender: "User", text: "hi" },
        { sender: "Ada", text: "hello" },
        { sender: "Someone Named Pat", text: "yo" },
      ],
      "Ada",
    );
    expect(out).toEqual(["User: hi", "Bot: hello", "User: yo"]);
  });

  it("keeps only the 20 most recent turns", () => {
    const messages = Array.from({ length: 25 }, (_, i) => ({ sender: "User", text: `m${i}` }));
    const out = formatChatHistory(messages, "Ada");
    expect(out).toHaveLength(20);
    expect(out[0]).toBe("User: m5");
    expect(out[19]).toBe("User: m24");
  });
});

describe("parseChatMessages", () => {
  it("drops malformed entries and keeps valid turns", () => {
    const raw = [
      { sender: "User", text: "ok" },
      null,
      3,
      { sender: "User" },
      { text: "x" },
      { sender: 1, text: "y" },
    ];
    expect(parseChatMessages(raw)).toEqual([{ sender: "User", text: "ok" }]);
  });

  it.each([null, undefined, "str", 7, { sender: "User", text: "a" }])(
    "returns [] for non-array %p",
    (raw) => {
      expect(parseChatMessages(raw)).toEqual([]);
    },
  );
});

describe("longerHistory", () => {
  it("adopts the server list only when strictly longer", () => {
    const local = [{ sender: "User", text: "a" }];
    const longer = [...local, { sender: "Ada", text: "b" }];
    expect(longerHistory(local, longer)).toBe(longer);
    expect(longerHistory(longer, local)).toBe(longer);
    expect(longerHistory(local, [{ sender: "Ada", text: "other" }])).toBe(local);
  });
});

describe("buildChatRequest", () => {
  it("builds an ordinary turn with formatted history and no isIntro key", () => {
    const req = buildChatRequest({
      bot,
      voiceConfig: voice,
      message: "hi",
      history: [{ sender: "Ada", text: "hello" }],
      userName: "Pat",
    });
    expect(req).toEqual({
      message: "hi",
      personality: "Witty.",
      botName: "Ada",
      gender: "female",
      conversationHistory: ["Bot: hello"],
      voiceConfig: voice,
      userName: "Pat",
    });
    expect("isIntro" in req).toBe(false);
  });

  it("builds the intro with empty history and isIntro set", () => {
    const req = buildChatRequest({
      bot: { ...bot, gender: null },
      voiceConfig: voice,
      message: INTRO_PROMPT,
      isIntro: true,
    });
    expect(req).toMatchObject({
      message: INTRO_PROMPT,
      conversationHistory: [],
      isIntro: true,
      gender: undefined,
    });
  });
});

describe("chatReplyMessage", () => {
  it("builds the bot's turn with its audio", () => {
    expect(chatReplyMessage("Ada", { reply: "Hello.", audioFileUrl: "/a.mp3" })).toEqual({
      sender: "Ada",
      text: "Hello.",
      audioFileUrl: "/a.mp3",
    });
  });

  it.each([{}, { reply: "" }, { reply: 7 }])("rejects a missing or empty reply: %j", (response) => {
    expect(() => chatReplyMessage("Ada", response)).toThrow("missing reply");
  });
});

describe("retryWithBackoff", () => {
  it("returns the first success without retrying", async () => {
    const fn = jest.fn().mockResolvedValue("ok");
    await expect(retryWithBackoff(fn, { delayMs: 1 })).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries transient failures and reports each attempt", async () => {
    const fn = jest.fn().mockRejectedValueOnce(new Error("a")).mockResolvedValue("ok");
    const onAttempt = jest.fn();
    await expect(retryWithBackoff(fn, { delayMs: 1, onAttempt })).resolves.toBe("ok");
    expect(onAttempt.mock.calls).toEqual([[0], [1]]);
  });

  it("gives up after the configured retries and rethrows the last error", async () => {
    const fn = jest.fn().mockRejectedValue(new Error("down"));
    await expect(retryWithBackoff(fn, { retries: 2, delayMs: 1 })).rejects.toThrow("down");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("does not retry a 4xx (validation or rate limit) but does retry a 5xx", async () => {
    const rejected = jest.fn().mockRejectedValue(httpError(429));
    await expect(retryWithBackoff(rejected, { delayMs: 1 })).rejects.toThrow("HTTP 429");
    expect(rejected).toHaveBeenCalledTimes(1);

    const flaky = jest.fn().mockRejectedValueOnce(httpError(503)).mockResolvedValue("ok");
    await expect(retryWithBackoff(flaky, { delayMs: 1 })).resolves.toBe("ok");
    expect(flaky).toHaveBeenCalledTimes(2);
  });
});

describe("spend cap", () => {
  const capped = httpError(503, SPEND_CAP);

  it("is not retried, unlike other 5xx", () => {
    expect(isRetryable(capped)).toBe(false);
    expect(isRetryable(httpError(503))).toBe(true);
  });

  it("has its own user-facing message", () => {
    expect(chatErrorMessage(capped)).toMatch(/resting for today/);
  });
});

describe("declined reply", () => {
  const declined = httpError(422, REPLY_DECLINED);

  it("is not retried", () => {
    expect(isRetryable(declined)).toBe(false);
  });

  it("has its own user-facing message", () => {
    expect(chatErrorMessage(declined)).toMatch(/can't respond to that/);
  });
});

describe("formatTranscriptText", () => {
  it("labels turns with the character and the visitor's name, defaulting to Me", () => {
    const messages = [
      { sender: "Ada", text: "Hello." },
      { sender: "User", text: "Hi" },
    ];
    expect(formatTranscriptText(messages, "Ada", "Sam")).toBe(
      "Conversation with Ada\n\nAda: Hello.\n\nSam: Hi",
    );
    expect(formatTranscriptText(messages, "Ada")).toContain("Me: Hi");
  });
});
