/**
 * Character Wall paging, shared by the web gallery and the mobile Wall screen: loads
 * `GET /api/chars` a page at a time for a sort/group, and discards a slow response from a
 * query the visitor has since changed. Each platform supplies `fetchPage` (its own transport)
 * and the "near the end" trigger (web: an IntersectionObserver sentinel; mobile: onEndReached).
 * Call `reset()` from the control's event handler, alongside changing `sort`/`group`.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { CharacterEntry, CharsGroup, CharsResponse, CharsSort } from "./types";

export interface UseCharsPagesOptions {
  sort: CharsSort;
  group: CharsGroup;
  /** Must be referentially stable (a module constant or `useCallback`). */
  fetchPage(offset: number, sort: CharsSort, group: CharsGroup): Promise<CharsResponse>;
}

/** Wall paging state, see module doc above. */
export function useCharsPages({ sort, group, fetchPage }: UseCharsPagesOptions) {
  const [characters, setCharacters] = useState<CharacterEntry[]>([]);
  const [initialLoad, setInitialLoad] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const offsetRef = useRef(0);
  const loadingRef = useRef(false);
  const hasMoreRef = useRef(true);
  const queryVersionRef = useRef(0);

  const loadMore = useCallback(
    async (reset = false) => {
      if (loadingRef.current || (!reset && !hasMoreRef.current)) return;
      const queryVersion = queryVersionRef.current;
      const offset = reset ? 0 : offsetRef.current;
      loadingRef.current = true;
      setLoadingMore(true);
      try {
        const data = await fetchPage(offset, sort, group);
        if (queryVersion !== queryVersionRef.current) return;
        const page = Array.isArray(data?.characters) ? data.characters : [];
        setCharacters((prev) => (reset ? page : [...prev, ...page]));
        offsetRef.current = offset + page.length;
        hasMoreRef.current = Boolean(data?.hasMore);
      } catch {
        if (queryVersion !== queryVersionRef.current) return;
        setError(true);
        hasMoreRef.current = false;
      } finally {
        if (queryVersion === queryVersionRef.current) {
          loadingRef.current = false;
          setLoadingMore(false);
          setInitialLoad(false);
        }
      }
    },
    [fetchPage, sort, group],
  );

  // Starts the first request and the one each sort/group change produces; the state clearing
  // happens synchronously in `reset`, called from the control's event handler.
  useEffect(() => {
    void loadMore(true);
  }, [loadMore]);

  // A monotonically increasing version stops a slower response from a prior selection
  // replacing the current results when the visitor changes controls quickly.
  const reset = useCallback(() => {
    queryVersionRef.current += 1;
    loadingRef.current = false;
    hasMoreRef.current = true;
    offsetRef.current = 0;
    setCharacters([]);
    setError(false);
    setInitialLoad(true);
  }, []);

  return { characters, setCharacters, initialLoad, loadingMore, error, loadMore, reset };
}
