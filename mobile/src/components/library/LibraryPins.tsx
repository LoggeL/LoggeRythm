import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { resolveServerUrl } from '../../api/url';
import { libraryPinKey, type LibraryPin } from '../../data/libraryPinsModel';
import { libraryStrings } from '../../screens/libraryStrings';
import { colors, layout, metrics, opacity, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import {
  AppText,
  Artwork,
  BottomSheet,
  createFocusRingController,
  FocusRingOverlay,
  IconButton,
} from '../ui';
import { DragReorderList } from './DragReorderList';
import {
  libraryPinGridRows,
  libraryPinKindLabel,
  libraryPinSubtitle,
  libraryPinTitle,
} from './libraryPinsModel';
import { SheetActionRow } from './SheetActionRow';

const TILE_ARTWORK = 44;

function PinArtwork({ pin, apiBase, size }: { pin: LibraryPin; apiBase: string; size: number }) {
  switch (pin.kind) {
    case 'liked':
      return (
        <View style={[styles.glyph, styles.likedGlyph, { width: size, height: size }]}>
          <AppIcon name="heart" color={colors.onAccent} size={Math.round(size / 2)} />
        </View>
      );
    case 'folder':
      return (
        <View style={[styles.glyph, styles.folderGlyph, { width: size, height: size }]}>
          <AppIcon name="folder-outline" color={colors.textPrimary} size={Math.round(size / 2)} />
        </View>
      );
    case 'artist':
      return <Artwork uri={pin.cover} size={size} shape="round" icon="account-music" />;
    case 'album':
      return <Artwork uri={pin.cover} size={size} shape="square" radius="sm" icon="album" />;
    case 'playlist':
      return (
        <Artwork
          uri={pin.cover === null ? null : resolveServerUrl(pin.cover, apiBase)}
          size={size}
          shape="square"
          radius="sm"
          icon="playlist-music"
        />
      );
  }
}

/** What the screen sets on the one item that takes initial D-pad focus on TV. */
export interface LibraryEntryFocusProps {
  hasTVPreferredFocus?: boolean;
  onFocus?: () => void;
}

export interface LibraryPinTileProps extends LibraryEntryFocusProps {
  pin: LibraryPin;
  apiBase: string;
  onPress: (pin: LibraryPin) => void;
}

/** A compact cover tile of the „Angeheftet“ grid. */
export function LibraryPinTile({
  pin,
  apiBase,
  onPress,
  hasTVPreferredFocus,
  onFocus,
}: LibraryPinTileProps) {
  const focusController = createFocusRingController();
  const title = libraryPinTitle(pin);
  return (
    <Pressable
      testID={`library-pin-${pin.kind}-${pin.item_id}`}
      focusable
      hasTVPreferredFocus={hasTVPreferredFocus}
      accessibilityRole="button"
      accessibilityLabel={libraryStrings.pins.open(title, libraryPinKindLabel(pin.kind))}
      onFocus={() => {
        focusController.setFocused(true);
        onFocus?.();
      }}
      onBlur={() => focusController.setFocused(false)}
      onPress={() => onPress(pin)}
      style={({ pressed }) => [styles.tile, pressed ? styles.pressed : null]}
    >
      <PinArtwork pin={pin} apiBase={apiBase} size={TILE_ARTWORK} />
      <View style={styles.copy}>
        <AppText variant="label" numberOfLines={1}>{title}</AppText>
        <AppText variant="caption" color="muted" numberOfLines={1}>
          {libraryPinSubtitle(pin)}
        </AppText>
      </View>
      <FocusRingOverlay controller={focusController} borderRadius={radii.md} />
    </Pressable>
  );
}

export interface LibraryPinnedGridProps {
  pins: readonly LibraryPin[];
  apiBase: string;
  onOpenPin: (pin: LibraryPin) => void;
  /** Opens „Angeheftete sortieren“; omitted where dragging is unavailable (TV). */
  onSort?: () => void;
  /** Gap between the two columns; TV passes its grid gap so the columns line up. */
  columnGap?: number;
  /** TV initial focus, applied to the first tile. */
  firstTileFocus?: LibraryEntryFocusProps;
}

/** „Angeheftet“: the pinned items as a two-column grid at the top of „Alle“. */
export function LibraryPinnedGrid({
  pins,
  apiBase,
  onOpenPin,
  onSort,
  columnGap,
  firstTileFocus,
}: LibraryPinnedGridProps) {
  if (pins.length === 0) {
    throw new Error('LibraryPinnedGrid must not be rendered without pins');
  }
  return (
    <View testID="library-pinned" style={styles.block}>
      <View style={styles.heading}>
        <AppText accessibilityRole="header" variant="section" numberOfLines={1} style={styles.title}>
          {libraryStrings.pins.title}
        </AppText>
        {onSort === undefined || pins.length < 2 ? null : (
          <IconButton
            testID="library-pinned-sort"
            icon="swap-vertical"
            size="sm"
            accessibilityLabel={libraryStrings.pins.sort}
            onPress={onSort}
          />
        )}
      </View>
      {libraryPinGridRows(pins).map((row) => (
        <View
          key={row.map(libraryPinKey).join('|')}
          style={columnGap === undefined ? styles.row : [styles.row, { gap: columnGap }]}
        >
          {row.map((pin) => (
            <View key={libraryPinKey(pin)} style={styles.cell}>
              <LibraryPinTile
                pin={pin}
                apiBase={apiBase}
                onPress={onOpenPin}
                {...(pin === pins[0] ? firstTileFocus : undefined)}
              />
            </View>
          ))}
          {row.length === 1 ? <View style={styles.cell} /> : null}
        </View>
      ))}
    </View>
  );
}

/** The small pin glyph on a pinned row in its normal Library section. */
export function LibraryPinnedGlyph({ testID }: { testID?: string }) {
  return (
    <View testID={testID} accessible accessibilityLabel={libraryStrings.pins.pinnedBadge}>
      <AppIcon name="pin" color={colors.accentSoft} size={16} />
    </View>
  );
}

/** What the pin controls need from `useLibraryPinToggle`. */
export interface LibraryPinControlState {
  pinned: boolean;
  /** Pin state and target are known: the toggle may run. */
  ready: boolean;
  /** Loading the pin state failed: the control turns into a retry. */
  failed: boolean;
  loading: boolean;
  busy: boolean;
  toggle: () => void;
  retry: () => void;
}

export interface LibraryPinActionRowProps {
  state: LibraryPinControlState;
  testID: string;
  /** The item is not in the library yet: what to do before it can be pinned. */
  blockedHint?: string;
}

/** „Anheften“ / „Lösen“ inside an actions sheet. */
export function LibraryPinActionRow({ state, testID, blockedHint }: LibraryPinActionRowProps) {
  if (state.failed) {
    return (
      <SheetActionRow
        testID={testID}
        icon="alert-circle-outline"
        tone="danger"
        label={libraryStrings.pins.loadFailed}
        description={libraryStrings.common.retry}
        disabled={state.loading}
        onPress={state.retry}
      />
    );
  }
  return (
    <SheetActionRow
      testID={testID}
      icon={state.pinned ? 'pin-off-outline' : 'pin-outline'}
      label={state.pinned ? libraryStrings.pins.unpin : libraryStrings.pins.pin}
      description={
        blockedHint ?? (state.pinned ? libraryStrings.pins.unpinHint : libraryStrings.pins.pinHint)
      }
      disabled={blockedHint !== undefined || !state.ready || state.busy}
      onPress={state.toggle}
    />
  );
}

export interface LibraryPinButtonProps {
  state: LibraryPinControlState;
  /** The item's name for the screen-reader label. */
  title: string;
  testID: string;
}

/** The round pin toggle of a hero (album, artist, Lieblingstitel). */
export function LibraryPinButton({ state, title, testID }: LibraryPinButtonProps) {
  if (state.failed) {
    return (
      <IconButton
        testID={testID}
        icon="alert-circle-outline"
        variant="tonal"
        color={colors.danger}
        accessibilityLabel={libraryStrings.pins.loadFailed}
        accessibilityHint={libraryStrings.common.retry}
        busy={state.loading}
        onPress={state.retry}
      />
    );
  }
  return (
    <IconButton
      testID={testID}
      icon={state.pinned ? 'pin' : 'pin-outline'}
      variant="tonal"
      selected={state.pinned}
      disabled={!state.ready || state.busy}
      busy={!state.ready && state.loading}
      haptic="tap"
      accessibilityLabel={
        state.pinned ? libraryStrings.pins.unpinItem(title) : libraryStrings.pins.pinItem(title)
      }
      onPress={state.toggle}
    />
  );
}

export interface LibraryPinOrderSheetProps {
  visible: boolean;
  onClose: () => void;
  pins: readonly LibraryPin[];
  apiBase: string;
  busy: boolean;
  error: string | null;
  onReorder: (next: LibraryPin[]) => void;
}

/** „Angeheftete sortieren“: the pinned tiles as rows with drag handles. */
export function LibraryPinOrderSheet({
  visible,
  onClose,
  pins,
  apiBase,
  busy,
  error,
  onReorder,
}: LibraryPinOrderSheetProps) {
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      closeLabel={libraryStrings.common.dismiss}
      title={libraryStrings.pins.sort}
      testID="library-pin-order"
      contentStyle={styles.sheet}
    >
      <AppText variant="callout" color="secondary" style={styles.notice}>
        {libraryStrings.pins.sortHint}
      </AppText>
      {error === null ? null : (
        <AppText
          testID="library-pin-order-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          variant="callout"
          color="danger"
          style={styles.notice}
        >
          {error}
        </AppText>
      )}
      <DragReorderList
        testID="library-pin-order-list"
        items={pins}
        keyOf={libraryPinKey}
        labelOf={libraryPinTitle}
        disabled={busy}
        style={styles.orderList}
        contentContainerStyle={styles.sheetContent}
        onReorder={onReorder}
        renderRow={(pin, { handle }) => (
          <View style={styles.orderRow}>
            <PinArtwork pin={pin} apiBase={apiBase} size={layout.artwork.md} />
            <View style={styles.copy}>
              <AppText variant="bodyStrong" numberOfLines={1}>{libraryPinTitle(pin)}</AppText>
              <AppText variant="callout" color="secondary" numberOfLines={1}>
                {libraryPinSubtitle(pin)}
              </AppText>
            </View>
            {handle}
          </View>
        )}
      />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  block: {
    gap: spacing.xs,
    paddingHorizontal: layout.pagePadding,
    paddingTop: spacing.xs,
  },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: metrics.minimumTouchTarget,
  },
  title: { flex: 1 },
  row: { flexDirection: 'row', gap: spacing.xs },
  cell: { flex: 1, minWidth: 0 },
  tile: {
    minHeight: metrics.minimumTouchTarget + spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    padding: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surface,
  },
  copy: { flex: 1, minWidth: 0, gap: spacing.xxs / 2 },
  pressed: { opacity: opacity.pressed },
  glyph: { borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center' },
  likedGlyph: { backgroundColor: colors.accent },
  folderGlyph: { backgroundColor: colors.fill },
  sheet: { paddingHorizontal: spacing.sm },
  sheetContent: { gap: spacing.xs, paddingBottom: spacing.xs },
  notice: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  orderList: { maxHeight: 440 },
  orderRow: {
    minHeight: layout.rowHeight,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
  },
});
