/** @jest-environment jsdom */
import { renderHook, act, waitFor } from "@testing-library/react";
import { savedChatConfirm, useSavedChats, type SavedChatsTransport } from "./useSavedChats";
import type { PersistedBot } from "./types";

const bot = (id: string, name: string) => ({ id, name }) as PersistedBot;

function setup(signedIn = true) {
  const transport: SavedChatsTransport = {
    list: jest.fn().mockResolvedValue([bot("1", "Ada"), bot("2", "Bo")]),
    remove: jest.fn().mockResolvedValue(undefined),
  };
  const clearLocal = jest.fn();
  const hook = renderHook(() => useSavedChats({ signedIn, transport, clearLocal }));
  return { transport, clearLocal, ...hook };
}

describe("useSavedChats", () => {
  it("loads only when signed in", async () => {
    const guest = setup(false);
    expect(guest.transport.list).not.toHaveBeenCalled();
    const user = setup();
    await waitFor(() => expect(user.result.current.bots).toHaveLength(2));
  });

  it("falls back to an empty list when loading fails", async () => {
    const { result, transport, rerender } = setup();
    (transport.list as jest.Mock).mockRejectedValue(new Error("x"));
    await act(() => result.current.refresh());
    rerender();
    expect(result.current.bots).toEqual([]);
  });

  it("removes one chat server then locally, and all of them", async () => {
    const { result, transport, clearLocal } = setup();
    await waitFor(() => expect(result.current.bots).toHaveLength(2));
    await act(() => result.current.remove(result.current.bots![0]));
    expect(transport.remove).toHaveBeenCalledWith("1");
    expect(clearLocal).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }));
    expect(result.current.bots).toHaveLength(1);
    await act(() => result.current.remove());
    expect(transport.remove).toHaveBeenLastCalledWith(undefined);
    expect(result.current.bots).toEqual([]);
  });

  it("keeps the list and local data when the server refuses", async () => {
    const { result, transport, clearLocal } = setup();
    await waitFor(() => expect(result.current.bots).toHaveLength(2));
    (transport.remove as jest.Mock).mockRejectedValue(new Error("no"));
    await expect(act(() => result.current.remove(result.current.bots![0]))).rejects.toThrow();
    expect(clearLocal).not.toHaveBeenCalled();
    expect(result.current.bots).toHaveLength(2);
  });
});

describe("savedChatConfirm", () => {
  it("names the character for one chat and uses the clear-all copy otherwise", () => {
    expect(savedChatConfirm(bot("1", "Ada")).title).toContain("Ada");
    expect(savedChatConfirm().title).not.toContain("{name}");
  });
});
