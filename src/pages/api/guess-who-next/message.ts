/**
 * API endpoint for every turn of the guessing game's chat, both ordinary questions and
 * guesses at the hidden figure, typed into the same box (see CLAUDE.md's "Guessing
 * game" section). Each call classifies whether the player's message is a clear guess
 * attempt, an ambiguous one, or an ordinary question, then responds accordingly:
 *
 * - Not a guess: the current (named) character replies in character as usual.
 * - Ambiguous: the character asks the player to confirm what they mean, in character,
 *   rather than guessing on their behalf or answering as if nothing happened.
 * - A clear, correct guess: the hidden figure is revealed, the streak advances, and
 *   they become the new chat partner (a fresh hidden target is picked for them).
 * - A clear, incorrect guess: a first miss is tolerated; a second ends the run and
 *   reveals the hidden figure.
 * - An explicit request to give up (typed into the same box, not just the menu's Give
 *   Up button): no reply is generated for this turn; the client shows its own give-up
 *   confirmation and, once confirmed, calls /game/give-up as usual.
 *
 * Audio is synthesized for every reply the same way ordinary chat does, so the game has
 * audio parity with the main app. No streaming, and no server-side message persistence
 * in this phase, the client resends its own truncated conversation history each turn,
 * the same pattern pages/api/chat.ts uses for a guest's conversation.
 */

import type { NextApiRequest, NextApiResponse } from "next";
import { createRateLimiter, applyRateLimit } from "../../../utils/rateLimit";
import { verifyGameState, signGameState } from "../../../utils/guessWhoNextToken";
import { updateHighScoreIfBeaten } from "../../../utils/guessWhoNextHighScore";
import { recordGameResult } from "../../../utils/guessWhoNextLeaderboard";
import { getCurrentEnvironment } from "../../../utils/environment";
import { getGuestId } from "../../../utils/gameGuestIdentity";
import { recordEvent } from "../../../utils/analytics";
import {
  getGameReply,
  getGuessReactionReply,
  AMBIGUOUS_GUESS_NOTE,
} from "../../../utils/guessWhoNextReply";
import { classifyGuess } from "../../../utils/classifyGuess";
import { synthesizeReplyAudio } from "../../../utils/ttsReply";
import { getSessionUserId } from "../../../utils/getSessionUserId";
import { logEvent, sanitizeLogMeta } from "../../../utils/logger";
import { withRequestLog } from "../../../utils/withRequestLog";

/** Rate limiter: 10 requests per minute per IP, same tier as /api/chat. */
const gameMessageRateLimit = createRateLimiter({
  name: "guess-who-next-message",
  max: 10,
  message: "Too many game requests from this IP, please try again later.",
});

/**
 * Next.js API route handler for one turn of the guessing game's chat.
 *
 * @swagger
 * /game/message:
 *   post:
 *     summary: Send a question or a guess to the current chat partner
 *     description: >
 *       Verifies the caller's `gameToken` (rejecting an invalid/tampered/expired one
 *       with 400), classifies whether the message is a guess at the hidden figure the
 *       current partner is describing, and responds in character either way. A correct
 *       guess reveals the hidden figure and advances the streak, but deliberately does
 *       NOT generate the next character here — that's deferred to POST /game/continue,
 *       called once the player clicks "Continue" client-side, so judging a guess stays
 *       fast instead of blocking on a full persona+avatar+voice+reply+TTS pipeline before
 *       the player even sees they got it right. The existing `gameToken` stays valid and
 *       unchanged; /game/continue reads the still-hidden `nextCharacterName` from it. A
 *       second wrong guess ends the run. Rate limited to 10 requests/minute/IP.
 *     tags: [Game]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [gameToken, message]
 *             properties:
 *               gameToken:
 *                 type: string
 *               message:
 *                 type: string
 *               conversationHistory:
 *                 type: array
 *                 items:
 *                   type: string
 *     responses:
 *       200:
 *         description: The reply, plus guess-outcome fields when the message was judged as a guess
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 giveUpRequested:
 *                   type: boolean
 *                   description: >
 *                     Set when the player asked to give up via chat rather than via the
 *                     menu's Give Up button. No reply/audio is generated for this turn;
 *                     the client shows its own give-up confirmation instead, then calls
 *                     /game/give-up to actually end the run.
 *                 reply:
 *                   type: string
 *                 audioFileUrl:
 *                   type: string
 *                 correct:
 *                   type: boolean
 *                   description: On true, the client should call POST /game/continue (with the same gameToken) once the player clicks "Continue" to generate the next character.
 *                 gameOver:
 *                   type: boolean
 *                 revealedName:
 *                   type: string
 *                 streak:
 *                   type: integer
 *                 finalStreak:
 *                   type: integer
 *                 wrongGuessesRemaining:
 *                   type: integer
 *                 gameToken:
 *                   type: string
 *                   description: Only present when a wrong-but-tolerated guess bumped the token's internal wrong-guess count. Absent on a correct guess — that token stays valid as-is for /game/continue.
 *       400:
 *         description: Missing message, or invalid/expired game token
 *       405:
 *         description: Method not allowed
 *       429:
 *         description: Rate limit exceeded
 *       500:
 *         description: Failed to generate a reply
 */
async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await applyRateLimit(gameMessageRateLimit, req, res))) return;

  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    res.status(405).end(`Method ${req.method} Not Allowed`);
    return;
  }

  const { gameToken, message, conversationHistory } = req.body ?? {};

  if (!message || typeof message !== "string") {
    res.status(400).json({ error: "Message is required" });
    return;
  }

  const state = verifyGameState(gameToken);
  if (!state) {
    logEvent("info", "game_invalid_token", "Rejected an invalid or expired game token");
    res.status(400).json({ error: "Your game session has expired. Please start a new game." });
    return;
  }

  const history = Array.isArray(conversationHistory)
    ? conversationHistory.filter((entry): entry is string => typeof entry === "string")
    : [];
  const clueRound = Math.floor(history.length / 2) + 1;

  try {
    const classification = await classifyGuess(state.nextCharacterName, message, history);

    if (classification.status === "giveUp") {
      logEvent("info", "game_give_up_requested_via_chat", "Player asked to give up via chat");
      res.status(200).json({ giveUpRequested: true });
      return;
    }

    if (classification.status !== "clear") {
      const reply = await getGameReply(
        state.personaPrompt,
        history,
        message,
        clueRound,
        classification.status === "ambiguous" ? AMBIGUOUS_GUESS_NOTE : undefined,
      );
      const audioFileUrl = await synthesizeReplyAudio(
        reply,
        state.currentCharacterName,
        state.gender,
        state.voiceConfig,
      );
      res.status(200).json({ reply, audioFileUrl });
      return;
    }

    const userId = await getSessionUserId(req);

    if (classification.correct) {
      const revealedName = state.nextCharacterName;
      const newStreak = state.streak + 1;
      // Fire-and-forget: a streak only ever increases within a run, so the moment it's
      // incremented is also the moment it might be a new personal best — never throws
      // (see gameHighScore.ts), and a guest (userId null) is simply skipped.
      // A token issued to a guest or another account cannot credit this account.
      const eligibleUserId =
        userId && state.issuedForUserId === userId && state.environment === getCurrentEnvironment()
          ? userId
          : null;
      const eligibleGuestId =
        !userId &&
        state.issuedForGuestId &&
        state.issuedForGuestId === getGuestId(req) &&
        state.environment === getCurrentEnvironment()
          ? state.issuedForGuestId
          : null;
      const scoreWrite = Promise.all([
        eligibleUserId ? updateHighScoreIfBeaten(eligibleUserId, newStreak) : Promise.resolve(),
        state.runId && (eligibleUserId || eligibleGuestId)
          ? recordGameResult(eligibleUserId, eligibleGuestId, state.runId, newStreak)
          : Promise.resolve(),
      ]);
      const reactionReply = await getGuessReactionReply(
        state.personaPrompt,
        "correct",
        revealedName,
      );
      const reactionAudioFileUrl = await synthesizeReplyAudio(
        reactionReply,
        state.currentCharacterName,
        state.gender,
        state.voiceConfig,
      );
      await scoreWrite;

      logEvent(
        "info",
        "guess_who_next_guess_correct",
        "Correct guess, advancing streak",
        sanitizeLogMeta({ streak: newStreak }),
      );
      void recordEvent("guess_who_next_guess_correct", { streak: newStreak }, userId);

      // Deliberately not generating the next character here — see this handler's own
      // doc comment above. The existing gameToken is untouched and still decodes
      // `revealedName` (as nextCharacterName) and `usedNames`, which is exactly what
      // POST /game/continue needs once the player actually clicks "Continue".
      res.status(200).json({
        reply: reactionReply,
        audioFileUrl: reactionAudioFileUrl,
        gameToken: signGameState({ ...state, canContinue: true }),
        correct: true,
        gameOver: false,
        revealedName,
        streak: newStreak,
      });
      return;
    }

    if (state.wrongGuessCount >= 1) {
      const revealedName = state.nextCharacterName;
      const reactionReply = await getGuessReactionReply(
        state.personaPrompt,
        "finalWrong",
        revealedName,
      );
      const audioFileUrl = await synthesizeReplyAudio(
        reactionReply,
        state.currentCharacterName,
        state.gender,
        state.voiceConfig,
      );
      logEvent(
        "info",
        "game_over",
        "Guessing-game run ended on a second wrong guess",
        sanitizeLogMeta({ finalStreak: state.streak }),
      );
      void recordEvent("guess_who_next_guess_wrong", undefined, userId);
      void recordEvent(
        "guess_who_next_run_ended",
        { reason: "second_wrong", finalStreak: state.streak },
        userId,
      );
      res.status(200).json({
        reply: reactionReply,
        audioFileUrl,
        correct: false,
        gameOver: true,
        revealedName,
        finalStreak: state.streak,
      });
      return;
    }

    const reactionReply = await getGuessReactionReply(
      state.personaPrompt,
      "wrong",
      state.nextCharacterName,
    );
    const audioFileUrl = await synthesizeReplyAudio(
      reactionReply,
      state.currentCharacterName,
      state.gender,
      state.voiceConfig,
    );
    const newToken = signGameState({ ...state, wrongGuessCount: 1 });
    void recordEvent("guess_who_next_guess_wrong", undefined, userId);
    res.status(200).json({
      reply: reactionReply,
      audioFileUrl,
      correct: false,
      gameOver: false,
      wrongGuessesRemaining: 1,
      gameToken: newToken,
    });
  } catch (err) {
    logEvent(
      "error",
      "game_message_failed",
      "Failed to generate a guessing-game reply",
      sanitizeLogMeta({ error: err instanceof Error ? err.message : String(err) }),
    );
    res.status(500).json({ error: "Failed to generate a reply" });
  }
}

export default withRequestLog(handler);
