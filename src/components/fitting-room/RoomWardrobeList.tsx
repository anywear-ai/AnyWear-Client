import { Check } from 'lucide-react';
import { useMemo, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/mobile/TouchButton';
import { Card, CardContent } from '@/components/ui/card';
import { Collapsible, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Label } from '@/components/ui/label';
import {
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { TrackedSelect as Select } from '@/mobile/TrackedSelect';
import { Skeleton } from '@/components/ui/skeleton';
import { useGetWardrobe, useGetWardrobeCategories } from '../../api/endpoints/wardrobe/wardrobe';
import CachedImage from '../CachedImage';
import { getPrimaryImageRendition } from '../../lib/image-utils';
import type { GetWardrobe200Item } from '../../api/model/getWardrobe200Item';
import type { GetWardrobeParams } from '../../api/model/getWardrobeParams';

/**
 * The only filter dimensions this list may send. The registry fixes the room's
 * `Wardrobe` area to `GET /wardrobe`'s existing `category`, `color` and `material`
 * parameters: no new dimension, no contract change, and never `archive_status`,
 * because a room lists the active wardrobe and the Storage Box lives elsewhere.
 */
type RoomWardrobeFilters = Pick<GetWardrobeParams, 'category' | 'color' | 'material'>;

interface RoomWardrobeListProps {
  /**
   * Stages or unstages one wardrobe item in the open room — never a tick. The
   * page decides which write runs from whether the id is already staged.
   */
  onToggle: (itemId: string) => void;
  /** The ids staged in the open room, so a tile can state its own membership. */
  stagedIds: string[];
  /** Both writes are held by one flag, so one press is one request. */
  isMutating?: boolean;
}

function styleAttribute(item: GetWardrobe200Item, key: 'color' | 'material'): string | null {
  const attributes = item.styleAttributes;
  if (!attributes || typeof attributes !== 'object') return null;
  const value = (attributes as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim() ? value : null;
}

function itemLabel(item: GetWardrobe200Item): string {
  return item.name || item.category || 'wardrobe item';
}

function distinct(values: Array<string | null>): string[] {
  return [...new Set(values.filter((value): value is string => value !== null))].sort((a, b) => a.localeCompare(b));
}

const ALL = 'all';

function FilterSelect({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: string[];
  onChange: (next: string) => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select
        value={value === '' ? ALL : value}
        onValueChange={(next) => onChange(next === null || next === ALL ? '' : next)}
      >
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All</SelectItem>
          {options.map((option) => (
            <SelectItem key={option} value={option}>{option}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/**
 * Issue 313 — the room's `Wardrobe` area. Issue 351 made the card the control.
 *
 * It lists the caller's active wardrobe with `GET /wardrobe`, filtered only by
 * the three tag parameters the interface already has. The search box narrows the
 * list the page already fetched: it sends no request and adds no parameter. Each
 * card is one toggle button over its own image, name and tag line: activating it
 * stages the piece in `To try on`, activating it again takes it out. Ticking
 * happens there, which is what keeps "which pieces exist in the room" and "which
 * pieces are being tried" two separate facts.
 *
 * An archived piece is absent rather than marked: this is a picking surface, so
 * the Storage Box's own wording and restore path stay in the Wardrobe tab.
 */
export default function RoomWardrobeList({ onToggle, stagedIds, isMutating = false }: RoomWardrobeListProps) {
  const [category, setCategory] = useState('');
  const [color, setColor] = useState('');
  const [material, setMaterial] = useState('');
  const [search, setSearch] = useState('');

  // The object identity is memoised because the generated query key is derived
  // from it; only the three permitted parameters are ever present.
  const filters: RoomWardrobeFilters = useMemo(
    () => ({
      ...(category ? { category } : {}),
      ...(color ? { color } : {}),
      ...(material ? { material } : {}),
    }),
    [category, color, material],
  );

  const { data: wardrobeData, isLoading } = useGetWardrobe(filters);
  const { data: categoriesResponse } = useGetWardrobeCategories();

  const items = useMemo(
    () => (Array.isArray(wardrobeData) ? wardrobeData : []),
    [wardrobeData],
  );
  const categories = categoriesResponse?.categories ?? [];

  // The active list is already archived-free; this guard keeps a stale cached
  // response from painting a Storage Box piece on a picking surface. An archived
  // piece is absent here, not marked — the badge belongs to `To try on`.
  const activeItems = useMemo(
    () => items.filter((item) => (item.archivedAt ?? null) === null),
    [items],
  );

  // Options come from what has been read, so the selects never offer a value the
  // wardrobe cannot answer. The "All" entry always stays, so a narrowing is undoable.
  const colorOptions = useMemo(() => distinct(activeItems.map((item) => styleAttribute(item, 'color'))), [activeItems]);
  const materialOptions = useMemo(() => distinct(activeItems.map((item) => styleAttribute(item, 'material'))), [activeItems]);

  const visibleItems = useMemo(() => {
    const query = search.trim().toLowerCase();
    return activeItems.filter((item) => {
      if (!query) return true;
      return [item.name, item.category, styleAttribute(item, 'color'), styleAttribute(item, 'material')]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(query));
    });
  }, [activeItems, search]);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <label htmlFor="room-wardrobe-search" className="sr-only">Search wardrobe pieces</label>
        <div className="min-w-48 flex-1">
          <Input
            id="room-wardrobe-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search your wardrobe..."
          />
        </div>
        <FilterSelect
          id="room-wardrobe-color"
          label="Color"
          value={color}
          options={colorOptions}
          onChange={setColor}
        />
        <FilterSelect
          id="room-wardrobe-material"
          label="Material"
          value={material}
          options={materialOptions}
          onChange={setMaterial}
        />
      </div>

      {categories.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter wardrobe by category">
          <Button
            type="button"
            size="sm"
            variant={category === '' ? 'default' : 'outline'}
            onClick={() => setCategory('')}
            aria-pressed={category === ''}
          >
            All
          </Button>
          {categories.map((entry) => (
            <Button
              key={entry}
              type="button"
              size="sm"
              variant={category === entry ? 'default' : 'outline'}
              onClick={() => setCategory(entry)}
              aria-pressed={category === entry}
            >
              {entry}
            </Button>
          ))}
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
          {[1, 2, 3, 4].map((index) => (
            <Skeleton key={index}><span className="block aspect-[4/5]" /></Skeleton>
          ))}
        </div>
      ) : visibleItems.length === 0 ? (
        <Card>
          <CardContent>
            <div className="text-center">
              <p className="text-sm text-muted-foreground">
                {activeItems.length === 0
                  ? 'Your wardrobe is empty. Add pieces in the Wardrobe tab first.'
                  : 'No pieces match this search or filter.'}
              </p>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div
          data-testid="room-wardrobe-grid"
          role="group"
          aria-label="Wardrobe pieces"
          className="grid max-h-96 grid-cols-2 gap-3 overflow-y-auto sm:grid-cols-3 md:grid-cols-4"
        >
          {visibleItems.map((item) => {
            const tileImage = getPrimaryImageRendition(item.images, 'thumb');
            const itemColor = styleAttribute(item, 'color');
            const itemMaterial = styleAttribute(item, 'material');
            const label = itemLabel(item);
            const staged = stagedIds.includes(item.id);
            return (
              <Collapsible key={item.id}>
                <CollapsibleTrigger
                  nativeButton={false}
                  disabled={isMutating}
                  render={(
                    <Item
                      variant={staged ? 'muted' : 'outline'}
                      aria-pressed={staged}
                      aria-label={staged ? `Remove ${label} from try on` : `Add ${label} to try on`}
                      onClick={() => {
                        if (!isMutating) onToggle(item.id);
                      }}
                    />
                  )}
                >
                  <ItemMedia variant="image">
                    {tileImage ? (
                      <CachedImage
                        src={tileImage.src}
                        cacheKey={tileImage.cacheKey}
                        alt=""
                      />
                    ) : (
                      <span className="text-xs text-muted-foreground">No Image</span>
                    )}
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <div data-bounded-title className="min-w-0 flex-1">
                      <ItemTitle className="w-full min-w-0">
                        <span className="block w-full min-w-0 truncate">{label}</span>
                      </ItemTitle>
                    </div>
                    <ItemDescription>{[item.category, itemColor, itemMaterial].filter(Boolean).join(' • ')}</ItemDescription>
                  </ItemContent>
                  {staged && (
                    <span className="shrink-0">
                      <Badge>
                        <Check aria-hidden="true" />
                        Selected
                      </Badge>
                    </span>
                  )}
                </CollapsibleTrigger>
              </Collapsible>
            );
          })}
        </div>
      )}
    </div>
  );
}
