/** @jest-environment jsdom */
import { renderHook, act, waitFor } from "@testing-library/react";
import { useCharsPages } from "./useCharsPages";
import type { CharacterEntry, CharsResponse } from "./types";

const entry = (name: string) => ({ name, avatarUrl: "", category: "history" }) as CharacterEntry;
const page = (names: string[], hasMore: boolean): CharsResponse => ({
  characters: names.map(entry),
  hasMore,
});

describe("useCharsPages", () => {
  it("loads the first page, then appends the next at the right offset until exhausted", async () => {
    const fetchPage = jest
      .fn()
      .mockResolvedValueOnce(page(["A", "B"], true))
      .mockResolvedValueOnce(page(["C"], false));
    const { result } = renderHook(() =>
      useCharsPages({ sort: "newest", group: "none", fetchPage }),
    );
    await waitFor(() => expect(result.current.characters).toHaveLength(2));
    expect(result.current.initialLoad).toBe(false);

    await act(() => result.current.loadMore());
    expect(fetchPage).toHaveBeenLastCalledWith(2, "newest", "none");
    expect(result.current.characters.map((c) => c.name)).toEqual(["A", "B", "C"]);

    await act(() => result.current.loadMore());
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("refetches from the start when sort changes, dropping a stale in-flight response", async () => {
    let resolveSlow: (r: CharsResponse) => void = () => {};
    const fetchPage = jest.fn((_o: number, sort: string) =>
      sort === "newest"
        ? new Promise<CharsResponse>((r) => (resolveSlow = r))
        : Promise.resolve(page(["Z"], false)),
    );
    const { result, rerender } = renderHook(
      ({ sort }) => useCharsPages({ sort, group: "none", fetchPage }),
      { initialProps: { sort: "newest" as "newest" | "oldest" } },
    );
    act(() => result.current.reset());
    rerender({ sort: "oldest" });
    await waitFor(() => expect(result.current.characters.map((c) => c.name)).toEqual(["Z"]));

    await act(async () => resolveSlow(page(["STALE"], false)));
    expect(result.current.characters.map((c) => c.name)).toEqual(["Z"]);
  });

  it("reports an error and stops paging when the fetch fails", async () => {
    const fetchPage = jest.fn().mockRejectedValue(new Error("down"));
    const { result } = renderHook(() =>
      useCharsPages({ sort: "newest", group: "none", fetchPage }),
    );
    await waitFor(() => expect(result.current.error).toBe(true));
    expect(result.current.initialLoad).toBe(false);
    await act(() => result.current.loadMore());
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });
});
