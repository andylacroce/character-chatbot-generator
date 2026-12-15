/**
 * A signed-in user's saved characters (the "Past chats" list), shared by the web history page and
 * the mobile History screen: load, refresh, and delete one or all. Each platform supplies its own
 * request functions and local-storage cleanup, plus its own confirmation UI (see `savedChatConfirm`
 * for the shared wording).
 */

import { useCallback, useEffect, useState } from "react";
import { CLEAR_HISTORY_CONFIRM, DELETE_CHAT_CONFIRM } from "./account";
import { displayCharacterName } from "./validation";
import type { PersistedBot } from "./types";

export interface SavedChatsTransport {
  list(): Promise<PersistedBot[]>;
  /** Deletes one saved chat by id, or all of them when `id` is omitted. Throws on failure. */
  remove(id?: string): Promise<void>;
}

export interface UseSavedChatsOptions {
  signedIn: boolean;
  /** Must be referentially stable (a module constant): a new object each render reloads the list. */
  transport: SavedChatsTransport;
  /** Drops this device's copy of one chat's data (`bot`), or of every chat when omitted. */
  clearLocal(bot?: PersistedBot): void | Promise<void>;
}

/** Confirmation copy for deleting `bot`'s chat, or for clearing every chat when `bot` is omitted. */
export function savedChatConfirm(bot?: PersistedBot) {
  return bot
    ? {
        ...DELETE_CHAT_CONFIRM,
        title: DELETE_CHAT_CONFIRM.title.replace("{name}", displayCharacterName(bot.name)),
      }
    : CLEAR_HISTORY_CONFIRM;
}

/** Saved-chats list state, see module doc above. `bots` is null until the first load settles. */
export function useSavedChats({ signedIn, transport, clearLocal }: UseSavedChatsOptions) {
  const [bots, setBots] = useState<PersistedBot[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const fetchBots = useCallback(
    () => transport.list().catch(() => [] as PersistedBot[]),
    [transport],
  );

  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    void fetchBots().then((list) => live && setBots(list));
    return () => {
      live = false;
    };
  }, [signedIn, fetchBots]);

  const refresh = async () => {
    setRefreshing(true);
    setBots(await fetchBots());
    setRefreshing(false);
  };

  /** Deletes one chat (`bot`) or all, server first, then locally. Throws if the server refuses. */
  const remove = async (bot?: PersistedBot) => {
    await transport.remove(bot?.id);
    await clearLocal(bot);
    setBots((prev) => (bot ? (prev ?? []).filter((b) => b.id !== bot.id) : []));
  };

  return { bots, refreshing, refresh, remove };
}
