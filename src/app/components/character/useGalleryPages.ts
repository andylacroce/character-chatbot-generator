import { useCallback, useEffect, useRef } from "react";
import {
  useCharsPages,
  type CharsResponse,
  type CharsGroup,
  type CharsSort,
} from "character-chatbot-shared";
import { authenticatedFetch } from "../../../utils/api";
import { PAGE_SIZE, type GalleryGroup, type GallerySort } from "./charsGalleryHelpers";

/** Fetches one Wall page; the shared paging hook's web transport. */
async function fetchPage(
  offset: number,
  sort: CharsSort,
  group: CharsGroup,
): Promise<CharsResponse> {
  const res = await authenticatedFetch(
    `/api/chars?limit=${PAGE_SIZE}&offset=${offset}&sort=${sort}&group=${group}`,
  );
  return res.json();
}

/**
 * Loads the Character Wall a page at a time for the given sort/group, with infinite
 * scroll. `sentinelCallbackRef` goes on the element whose entering view loads the next
 * page; `resetGalleryQuery` clears everything when the visitor changes a control.
 */
export function useGalleryPages(sortBy: GallerySort, groupBy: GalleryGroup) {
  const { characters, setCharacters, initialLoad, loadingMore, error, loadMore, reset } =
    useCharsPages({ sort: sortBy, group: groupBy, fetchPage });

  // Always call the *latest* loadMore from the observer below without needing to
  // recreate that observer every time loadMore's identity changes.
  const loadMoreRef = useRef(loadMore);
  useEffect(() => {
    loadMoreRef.current = loadMore;
  }, [loadMore]);

  // Infinite scroll: fetch the next page when the sentinel enters view. A callback
  // ref (not useRef + a useEffect keyed on the sentinel) because the sentinel <div>
  // only exists once characters.length > 0 — a plain effect keyed on `loadMore`
  // would run once at mount, while the ref is still null, and never re-run once the
  // element actually appears (loadMore's identity doesn't change at that point). A
  // callback ref fires exactly when the DOM node itself is created or removed,
  // regardless of what else did or didn't change on that render.
  const sentinelObserverRef = useRef<IntersectionObserver | null>(null);
  const sentinelNodeRef = useRef<HTMLDivElement | null>(null);
  const sentinelCallbackRef = useCallback((node: HTMLDivElement | null) => {
    sentinelObserverRef.current?.disconnect();
    sentinelObserverRef.current = null;
    sentinelNodeRef.current = node;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) loadMoreRef.current();
      },
      { rootMargin: "400px" },
    );
    observer.observe(node);
    sentinelObserverRef.current = observer;
  }, []);

  // A page that doesn't grow the sentinel past the viewport (e.g. every group
  // collapsed, so a "grouped" page is just a few short headings; or simply a tall
  // viewport) never delivers a fresh intersection callback after the first one —
  // IntersectionObserver only fires on a threshold *crossing*, and a sentinel that
  // stays continuously visible across a content update never crosses back out.
  // Re-observing forces a fresh check of the current state, so pagination keeps
  // going instead of silently stalling after a page or two.
  useEffect(() => {
    const observer = sentinelObserverRef.current;
    const node = sentinelNodeRef.current;
    if (!observer || !node) return;
    observer.unobserve(node);
    observer.observe(node);
  }, [characters]);

  return {
    characters,
    setCharacters,
    initialLoad,
    loadingMore,
    error,
    resetGalleryQuery: reset,
    sentinelCallbackRef,
  };
}
