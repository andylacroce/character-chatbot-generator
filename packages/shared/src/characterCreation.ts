/**
 * Character conversation setup shared by web and mobile: the personality -> portrait
 * -> voice pipeline, and the platform-agnostic pieces of the creation flow around it (see
 * useCharacterCreation.ts). Each platform supplies a CreationTransport for its requests.
 */

import type { Bot, CharacterValidationResult, CharacterVoiceConfig } from "./types";

/** Which pipeline stage is running. */
export type CreationStep = "personality" | "avatar" | "voice" | null;

/**
 * Logs a creation event. `debug` events are development diagnostics a platform may drop in
 * production; `info`/`warn`/`error` always matter.
 */
export type CreationLogger = (
  level: "debug" | "info" | "warn" | "error",
  event: string,
  message: string,
  meta?: Record<string, unknown>,
) => void;

/** The requests creation needs. Personality and portrait resolve null on a non-2xx reply. */
export interface CreationTransport {
  /** Fails open to a safe, recognized result on any error, like the server does. */
  validate(name: string): Promise<CharacterValidationResult>;
  /** A random character name, with the platform's own fallback on error. */
  randomName(): Promise<string>;
  generatePersonality(request: { name: string }): Promise<{
    personality?: string;
    correctedName?: string;
    personalitySignature?: string;
  } | null>;
  generateAvatar(request: {
    name: string;
    skipPersistence: boolean;
  }): Promise<{ avatarUrl?: string; gender?: string | null } | null>;
  getVoiceConfig(
    name: string,
    gender: string | null,
    voiceContext?: string,
  ): Promise<CharacterVoiceConfig>;
}

export interface GenerateCharacterOptions {
  onProgress: (step: CreationStep) => void;
  setLoadingMessage: (message: string | null) => void;
  /** Per-run cancellation token; a cancelled run throws `Error("cancelled")`. */
  cancelToken: { cancelled: boolean } | null;
  /**
   * True when the user clicked through a copyright warning: the portrait skips the shared
   * cache and durable storage, and the character is never saved to their account.
   */
  skipPersistence?: boolean;
  log?: CreationLogger;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Runs the personality -> portrait -> voice pipeline. A portrait failure degrades (the
 * silhouette), but a missing server-signed personality (including a refused name) or a missing
 * voice fails the run: there is no unsigned generic persona to fall back to.
 */
export async function generateCharacter(
  transport: CreationTransport,
  originalName: string,
  {
    onProgress,
    setLoadingMessage,
    cancelToken,
    skipPersistence = false,
    log = () => {},
  }: GenerateCharacterOptions,
): Promise<Bot> {
  const checkCancelled = () => {
    if (cancelToken?.cancelled) throw new Error("cancelled");
  };
  let correctedName = originalName;

  onProgress("personality");
  setLoadingMessage("Creating personality");
  checkCancelled();
  let data: Awaited<ReturnType<CreationTransport["generatePersonality"]>>;
  try {
    data = await transport.generatePersonality({ name: originalName });
  } catch (err) {
    if (cancelToken?.cancelled) throw err;
    log("warn", "bot_personality_generation_failed", "Personality generation failed", {
      characterName: originalName,
      error: errorText(err),
    });
    throw err;
  }
  checkCancelled();
  if (!data?.personality) {
    log("warn", "bot_personality_generation_failed", "Personality generation failed", {
      characterName: originalName,
      error: "no personality returned",
    });
    throw new Error("Personality generation failed");
  }
  const { personality, personalitySignature } = data;
  if (data.correctedName) correctedName = data.correctedName;
  log("debug", "bot_personality_generated", "Personality generated", {
    characterName: correctedName,
    originalName,
  });

  onProgress("avatar");
  setLoadingMessage("Generating portrait");
  let avatarUrl = "/silhouette.svg";
  let gender: string | null = null;
  checkCancelled();
  try {
    const data = await transport.generateAvatar({
      name: correctedName,
      skipPersistence,
    });
    checkCancelled();
    if (data) {
      if (data.avatarUrl) {
        avatarUrl = data.avatarUrl;
        if (data.avatarUrl === "/silhouette.svg") setLoadingMessage("Using default image");
      }
      gender = data.gender || null;
    } else {
      setLoadingMessage("Using default image");
    }
  } catch (err) {
    if (cancelToken?.cancelled) throw err;
    setLoadingMessage("Using default image");
  }

  onProgress("voice");
  setLoadingMessage("Selecting voice");
  let voiceConfig: CharacterVoiceConfig | null = null;
  checkCancelled();
  try {
    voiceConfig = await transport.getVoiceConfig(correctedName, gender, personality);
    log("debug", "bot_voice_config_generated", "Voice config generated", {
      characterName: correctedName,
      voiceName: voiceConfig?.name,
    });
  } catch (err) {
    log("warn", "bot_voice_config_generation_failed", "Voice config generation failed", {
      characterName: correctedName,
      error: errorText(err),
    });
    setLoadingMessage("Using default voice");
  }
  checkCancelled();
  if (!voiceConfig) {
    throw new Error("Failed to generate a consistent voice for this character. Please try again.");
  }
  return {
    name: correctedName,
    personality,
    personalitySignature,
    avatarUrl,
    voiceConfig,
    gender,
    skipPersistence,
  };
}

/** Fallback when picking a random character fails on either platform. */
export const DEFAULT_RANDOM_NAME = "Sherlock Holmes";

/** The validation result when the check itself fails: safe and recognized, like the server. */
export function failOpenValidation(name: string): CharacterValidationResult {
  return {
    characterName: name,
    isPublicDomain: true,
    isSafe: true,
    warningLevel: "none",
    recognized: true,
  };
}

/**
 * The name from a `/api/random-character` response: the API's chosen `name`, else a random
 * one of its `suggestions`, else the default.
 */
export function pickRandomName(data: unknown): string {
  const { name, suggestions } = (data ?? {}) as { name?: unknown; suggestions?: unknown };
  if (typeof name === "string" && name.trim()) return name.trim();
  if (Array.isArray(suggestions) && suggestions.length > 0) {
    const choice = suggestions[Math.floor(Math.random() * suggestions.length)];
    if (typeof choice === "string" && choice.trim()) return choice.trim();
  }
  return DEFAULT_RANDOM_NAME;
}
