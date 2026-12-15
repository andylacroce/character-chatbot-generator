/** @jest-environment node */
import { asHandler } from "../../../helpers/asHandler";
import { signGameState } from "../../../../src/utils/game/token";
import {
  GAMES_UNDER_TEST,
  makeReq,
  makeRes,
  makeState,
  sentJson,
} from "../../../helpers/gameRoute";

const mockLogEvent = jest.fn();
jest.mock("../../../../src/utils/logger", () => ({
  __esModule: true,
  logEvent: (...args: unknown[]) => mockLogEvent(...args),
  sanitizeLogMeta: (m: unknown) => m,
  generateRequestId: () => "test-id",
}));

const mockRecordEvent = jest.fn();
jest.mock("../../../../src/utils/analytics", () => ({
  recordEvent: (...args: unknown[]) => mockRecordEvent(...args),
}));

const mockGetSessionUserId = jest.fn();
jest.mock("../../../../src/utils/account/getSessionUserId", () => ({
  getSessionUserId: (...args: unknown[]) => mockGetSessionUserId(...args),
}));

const mockMarkRunEnded = jest.fn();
jest.mock("../../../../src/utils/game/scores", () => ({
  ...jest.requireActual("../../../../src/utils/game/scores"),
  markRunEnded: (...args: unknown[]) => mockMarkRunEnded(...args),
}));

jest.mock("../../../../src/utils/environment", () => ({ getCurrentEnvironment: () => "test" }));

const handler = asHandler(require("../../../../src/app/api/[game]/give-up/route"));

describe.each(GAMES_UNDER_TEST)("$slug/give-up API", (game) => {
  const prefix = game.eventPrefix;

  async function giveUp(body: Record<string, unknown> | undefined, method = "POST") {
    const res = makeRes();
    await handler(makeReq(game, body, method), res);
    return res;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetSessionUserId.mockResolvedValue(null);
  });

  it("returns 405 for non-POST methods", async () => {
    expect((await giveUp(undefined, "GET")).status).toHaveBeenCalledWith(405);
  });

  it("returns 400 for a missing, invalid or expired token", async () => {
    for (const body of [undefined, { [game.tokenField]: "not-a-real-token" }]) {
      const res = await giveUp(body);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(sentJson(res).error).toMatch(/expired|new game/i);
    }
  });

  it("rejects a token minted for the other game", async () => {
    const other = GAMES_UNDER_TEST.find((candidate) => candidate.id !== game.id)!;
    const res = await giveUp({ [game.tokenField]: signGameState(makeState(other)) });
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("reveals the hidden name straight from the token, with no Claude call", async () => {
    const res = await giveUp({ [game.tokenField]: signGameState(makeState(game)) });

    expect(res.status).toHaveBeenCalledWith(200);
    const json = sentJson(res);
    expect(json).toMatchObject({ revealedName: "Irene Adler", finalStreak: 2, gameOver: true });
    // Only a hidden-speaker game has an already-generated avatar to release with the name.
    if (game.hidesSpeaker) {
      expect(json).toMatchObject({ avatarUrl: "https://example.com/avatar.png", gender: "female" });
    } else {
      expect(json.avatarUrl).toBeUndefined();
    }
    expect(mockLogEvent).toHaveBeenCalledWith(
      "info",
      `${prefix}_gave_up`,
      expect.any(String),
      expect.anything(),
    );
  });

  it("ends the run for the token's owner so the revealed answer can't be replayed as a win", async () => {
    mockGetSessionUserId.mockResolvedValue("user-1");
    await giveUp({
      [game.tokenField]: signGameState(makeState(game, { issuedForUserId: "user-1" })),
    });
    expect(mockMarkRunEnded).toHaveBeenCalledWith(
      expect.objectContaining({ id: game.id }),
      { userId: "user-1" },
      "run-1",
      2,
    );
  });

  it("does not mark a run ended for a caller the token wasn't issued to", async () => {
    mockGetSessionUserId.mockResolvedValue("user-2");
    await giveUp({
      [game.tokenField]: signGameState(makeState(game, { issuedForUserId: "user-1" })),
    });
    expect(mockMarkRunEnded).not.toHaveBeenCalled();
  });

  it.each<[string | null, string]>([
    [null, "a guest"],
    ["user-1", "a signed-in user"],
  ])("credits the run-end event to the token's owner (%s: %s)", async (userId) => {
    mockGetSessionUserId.mockResolvedValue(userId);
    await giveUp({
      [game.tokenField]: signGameState(makeState(game, { issuedForUserId: userId })),
    });
    expect(mockRecordEvent).toHaveBeenCalledWith(
      `${prefix}_run_ended`,
      { reason: "give_up", finalStreak: 2 },
      userId,
    );
  });

  it("refuses to reveal the answer of a token issued to someone else", async () => {
    mockGetSessionUserId.mockResolvedValue(null);
    const res = await giveUp({
      [game.tokenField]: signGameState(makeState(game, { issuedForUserId: "user-1" })),
    });
    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockRecordEvent).not.toHaveBeenCalled();
  });
});
