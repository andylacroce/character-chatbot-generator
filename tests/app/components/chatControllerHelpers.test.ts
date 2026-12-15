import {
  getStoredUserName,
  profileApiCall,
  safeFocus,
} from "../../../src/app/components/chat/chatControllerHelpers";
import { logEvent } from "../../../src/utils/logger";
import storage from "../../../src/utils/storage";

jest.mock("../../../src/utils/logger", () => ({
  logEvent: jest.fn(),
  sanitizeLogMeta: (m: unknown) => m,
}));

const mockLog = logEvent as jest.MockedFunction<typeof logEvent>;

describe("chatControllerHelpers", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    storage.removeItem("chatbot-user-name");
  });

  describe("getStoredUserName", () => {
    it("returns undefined when no name is stored, and the name when one is", () => {
      expect(getStoredUserName()).toBeUndefined();
      storage.setItem("chatbot-user-name", "Ada");
      expect(getStoredUserName()).toBe("Ada");
    });
  });

  describe("safeFocus", () => {
    afterEach(() => jest.useRealTimers());

    it("focuses an attached input on the next tick", () => {
      jest.useFakeTimers();
      const input = document.createElement("input");
      document.body.appendChild(input);
      const focus = jest.spyOn(input, "focus");
      safeFocus({ current: input });
      expect(focus).not.toHaveBeenCalled();
      jest.runAllTimers();
      expect(focus).toHaveBeenCalled();
      input.remove();
    });

    it("does nothing for a null or detached input", () => {
      jest.useFakeTimers();
      const detached = document.createElement("input");
      const focus = jest.spyOn(detached, "focus");
      safeFocus({ current: null });
      safeFocus({ current: detached });
      jest.runAllTimers();
      expect(focus).not.toHaveBeenCalled();
    });
  });

  describe("profileApiCall", () => {
    it("returns the result and logs the timing outside production", async () => {
      await expect(profileApiCall("Label", async () => 42)).resolves.toBe(42);
      expect(mockLog).toHaveBeenCalledWith(
        "info",
        "chat_api_timing",
        "Label completed",
        expect.objectContaining({ operation: "Label" }),
      );
    });

    it("still logs and rethrows when the call fails", async () => {
      await expect(
        profileApiCall("Bad", async () => {
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      expect(mockLog).toHaveBeenCalledWith(
        "info",
        "chat_api_timing",
        "Bad completed",
        expect.anything(),
      );
    });
  });
});
