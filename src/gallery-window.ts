import { families } from './model-families';
import { readState } from './storage';

// Cards contain a 3:4 image, a 76px footer, two borders and a 12px row gap.
export function galleryRowHeight(width: number, columns: number) {
  const imageWidth = Math.max(1, (width - (columns - 1) * 12) / columns - 2);
  return (imageWidth * 4) / 3 + 90;
}

export function galleryWindow(
  count: number,
  columns: number,
  rowHeight: number,
  scrollTop: number,
  viewportHeight: number,
  overscan = 2,
) {
  const rows = Math.ceil(count / columns);
  if (count <= 80) return { start: 0, end: count, top: 0, bottom: 0 };
  const visibleRows = Math.ceil(viewportHeight / rowHeight);
  const maxFirst = Math.max(0, rows - visibleRows - overscan * 2);
  const first = Math.min(maxFirst, Math.max(0, Math.floor(scrollTop / rowHeight) - overscan));
  const last = Math.min(rows, Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan);
  return {
    start: first * columns,
    end: Math.min(count, Math.max(first + 1, last) * columns),
    top: first * rowHeight,
    bottom: Math.max(0, rows - Math.max(first + 1, last)) * rowHeight,
  };
}

export type GalleryView = {
  search: string;
  family: string;
  lora: string;
  scrollTop: number;
};

export const GALLERY_VIEW_KEY = 'cm-gallery-view';

export function readGalleryView(): GalleryView {
  const empty = { search: '', family: 'all', lora: 'all', scrollTop: 0 };
  try {
    const raw = readState<GalleryView | null>(GALLERY_VIEW_KEY, null);
    if (!raw || typeof raw !== 'object') return empty;
    return {
      search: typeof raw.search === 'string' ? raw.search : '',
      family: families.some((family) => family.id === raw.family) ? raw.family : 'all',
      lora: ['all', 'with_lora', 'without_lora'].includes(raw.lora) ? raw.lora : 'all',
      scrollTop:
        typeof raw.scrollTop === 'number' && Number.isFinite(raw.scrollTop)
          ? Math.max(0, raw.scrollTop)
          : 0,
    };
  } catch {
    return empty;
  }
}
