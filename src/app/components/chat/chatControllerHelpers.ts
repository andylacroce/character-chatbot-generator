import React from "react";
import storage from "../../../utils/storage";
import { logEvent } from "../../../utils/logger";
import { STORAGE_KEYS } from "character-chatbot-shared";

/**
 * The visitor's own preferred name (see useUserName.ts), read directly from localStorage
 * here rather than threaded through as a prop — a signed-in user's server-stored value
 * takes precedence server-side once set, so the client never needs to know which source
 * will actually apply.
 */
export function getStoredUserName(): string | undefined {
  return storage.getItem(STORAGE_KEYS.userName) || undefined;
}

/** Defers focusing an input to avoid synchronous DOM updates inside async callbacks. */
export const safeFocus = (ref: React.RefObject<HTMLInputElement | null>) => {
  try {
    const el = ref?.current;
    if (!el || typeof el.focus !== "function") return;
    if (typeof document !== "undefined" && !document.contains(el)) return;
    setTimeout(() => {
      try {
        el.focus();
      } catch {}
    }, 0);
  } catch {}
};

/** Runs `fn` and, outside production, logs how long it took under `label`. */
export const profileApiCall = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    const end = performance.now();
    if (typeof window !== "undefined" && process.env.NODE_ENV !== "production") {
      logEvent("info", "chat_api_timing", `${label} completed`, {
        duration: Math.round(end - start),
        operation: label,
      });
    }
  }
};
