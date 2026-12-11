import { strings } from '../localization';
import type { BrowseCategory, BrowseItem } from './playerPort';
import type { Track } from '../api/types';

const PAGE_SIZE = 100;
const CHILD_LIMIT = 1_000;
// The native 5,000 nodes include the root and a folder loaded on demand.
// Encrypted playback state also shares a 2 MB envelope with the active queue.
const INDEX_NODE_LIMIT = 5_000 - CHILD_LIMIT - 1;
const INDEX_BYTE_LIMIT = 1_000_000;

/**
 * Keep the first page playable on the device for the music alarm and car Play.
 * Subsequent ranges are authenticated folders. Their tracks enter the native
 * tree only while the driver is browsing that page.
 */
export function likedBrowseItems(
  likes: readonly Track[],
  toItem: (track: Track, mediaId: string) => BrowseItem,
): BrowseItem[] {
  const song = (track: Track, i: number) => toItem(track, `liked:${i}:${track.id}`);
  if (likes.length <= PAGE_SIZE) return likes.map(song);
  const items: BrowseItem[] = [];
  for (let offset = 0; offset < likes.length; offset += PAGE_SIZE) {
    const end = Math.min(offset + PAGE_SIZE, likes.length);
    items.push({
      mediaId: offset === 0 ? 'liked-page:first' : `catalog:likes:${offset}:${end - offset}`,
      title: strings.player.autoBrowseRange(offset + 1, end),
      mediaType: 'playlist',
      children: offset === 0 ? likes.slice(0, end).map(song) : [],
    });
  }
  return items;
}

function pageItems(items: readonly BrowseItem[], parent: string): readonly BrowseItem[] {
  if (items.length <= CHILD_LIMIT) return items;
  const pages: BrowseItem[] = [];
  for (let offset = 0; offset < items.length; offset += PAGE_SIZE) {
    const end = Math.min(offset + PAGE_SIZE, items.length);
    pages.push({
      mediaId: `page:${parent}:${offset}`,
      title: strings.player.autoBrowseRange(offset + 1, end),
      mediaType: 'folder_mixed',
      children: items.slice(offset, end),
    });
  }
  return pages;
}

// Conservative UTF-8 upper bound including the codec's per-node allowance.
// Count only direct fields. Descendants consume their own budget below.
function estimatedBytes(item: BrowseItem | BrowseCategory): number {
  const json = JSON.stringify({ ...item, children: undefined, items: undefined });
  return 224 + json.length + 2 * (json.match(/[\u0080-\uffff]/g)?.length ?? 0);
}

/**
 * Use the spare capacity of small sections before apportioning the remainder
 * to large libraries. Never drop a top-level category. Indicate the exact
 * range on each parent when the device cannot carry its complete contents.
 */
export function carBrowseIndex(categories: readonly BrowseCategory[]): BrowseCategory[] {
  let remainingNodes = INDEX_NODE_LIMIT - categories.length;
  let remainingBytes = INDEX_BYTE_LIMIT - categories.reduce((sum, item) => sum + estimatedBytes(item), 0);
  const result = new Map<string, BrowseCategory>();
  function subtreeSize(items: readonly BrowseItem[]): number {
    return items.reduce((sum, item) => sum + 1 + (item.children ? subtreeSize(item.children) : 0), 0);
  }
  const ordered = categories.map((category) => ({ category, size: subtreeSize(category.items) }))
    .sort((a, b) => a.size - b.size);
  for (const [index, { category }] of ordered.entries()) {
    const sectionsLeft = ordered.length - index;
    let nodes = Math.floor(remainingNodes / sectionsLeft);
    let bytes = Math.floor(remainingBytes / sectionsLeft);
    function fit(items: readonly BrowseItem[], parent: string): { visible: BrowseItem[]; shown: number } {
      const rows = pageItems(items, parent);
      const visible: BrowseItem[] = [];
      let shown = 0;
      for (const row of rows) {
        const cost = estimatedBytes(row);
        if (nodes < 1 || bytes < cost || visible.length === CHILD_LIMIT) break;
        nodes -= 1;
        bytes -= cost;
        remainingNodes -= 1;
        remainingBytes -= cost;
        if (!row.children?.length) {
          visible.push(row);
          shown += 1;
          continue;
        }
        const nested = fit(row.children, row.mediaId);
        if (nested.shown === 0) break;
        visible.push({
          ...row,
          children: nested.visible,
          ...(nested.shown === row.children.length ? {} : rows === items
            ? { artist: strings.player.autoBrowseLimited(nested.shown, row.children.length) }
            : { title: strings.player.autoBrowseRange(shown + 1, shown + nested.shown) }),
        });
        shown += rows === items ? 1 : nested.shown;
        if (nested.shown < row.children.length) break;
      }
      return { visible, shown };
    }
    const { visible, shown } = fit(category.items, category.mediaId);
    result.set(category.mediaId, {
      ...category,
      items: visible,
      ...(shown < category.items.length
        ? { title: `${category.title} · ${strings.player.autoBrowseLimited(shown, category.items.length)}` }
        : {}),
    });
  }
  return categories.map((category) => result.get(category.mediaId)!);
}
