import React, { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { unhideItem, type HiddenItem, type HiddenKind } from '../../hidden/api';
import { refreshAutoBrowseAfterHiddenChange } from '../../hidden/autoBrowse';
import { hiddenStrings } from '../../hidden/hiddenStrings';
import {
  invalidateAfterHiddenChange,
  removeFromHiddenCache,
  useHiddenItems,
  useHiddenScope,
} from '../../hidden/queries';
import { layout, spacing } from '../../theme';
import {
  ActionButton,
  AppText,
  Artwork,
  BottomSheet,
  EmptyState,
  ErrorState,
  TrackRowSkeleton,
} from '../ui';

export interface HiddenItemsSheetProps {
  visible: boolean;
  onClose: () => void;
}

export type HiddenItemsLoad =
  | { status: 'loading' }
  | { status: 'error'; message: string; retrying: boolean }
  | { status: 'ready'; items: readonly HiddenItem[] };

export interface HiddenItemsSheetViewProps extends HiddenItemsSheetProps {
  load: HiddenItemsLoad;
  /** `${kind}:${id}` of the entry whose "Wieder anzeigen" is running. */
  busyKey: string | null;
  error: string | null;
  onRetry: () => void;
  onUnhide: (item: HiddenItem) => void;
}

export function hiddenItemKey(item: Pick<HiddenItem, 'kind' | 'id'>): string {
  return `${item.kind}:${item.id}`;
}

/**
 * Show a hidden item in recommendations again. Resolves once the server
 * stored it and the row left the cached list; what it filtered (hidden list,
 * Home, radio, suggestions) refetches in the background, and a failure of
 * that refresh goes to `onRefreshFailed`.
 */
export async function unhideHiddenItem(
  queryClient: QueryClient,
  scope: string,
  item: HiddenItem,
  onRefreshFailed: (cause: unknown) => void,
): Promise<void> {
  await unhideItem(item.kind, item.id);
  removeFromHiddenCache(queryClient, scope, item);
  void invalidateAfterHiddenChange(queryClient, scope).catch(onRefreshFailed);
  // Android Auto's inlined mixes follow too; its own failures go to diagnostics.
  void refreshAutoBrowseAfterHiddenChange();
}

interface HiddenRowProps {
  item: HiddenItem;
  busy: boolean;
  disabled: boolean;
  onUnhide: () => void;
}

function HiddenRow({ item, busy, disabled, onUnhide }: HiddenRowProps) {
  const copy = hiddenStrings.manage;
  const testID = `hidden-item-${item.kind}-${item.id}`;
  return (
    <View testID={testID} style={styles.row}>
      <Artwork
        uri={item.cover}
        size={layout.artwork.sm}
        shape={item.kind === 'artist' ? 'round' : 'square'}
        icon={item.kind === 'artist' ? 'account-music' : 'music-note'}
      />
      <View style={styles.copy}>
        <AppText variant="bodyStrong" numberOfLines={1}>{item.title}</AppText>
        {item.subtitle.length > 0 ? (
          <AppText variant="caption" color="secondary" numberOfLines={1}>{item.subtitle}</AppText>
        ) : null}
      </View>
      <ActionButton
        testID={`${testID}-unhide`}
        label={copy.unhide}
        accessibilityLabel={copy.unhideLabel(item.title)}
        variant="secondary"
        busy={busy}
        disabled={disabled}
        onPress={onUnhide}
      />
    </View>
  );
}

interface SectionProps {
  kind: HiddenKind;
  items: readonly HiddenItem[];
  busyKey: string | null;
  onUnhide: (item: HiddenItem) => void;
}

function HiddenSection({ kind, items, busyKey, onUnhide }: SectionProps) {
  const copy = hiddenStrings.manage;
  return (
    <View testID={`hidden-items-section-${kind}`} style={styles.section}>
      <AppText variant="label" color="secondary" accessibilityRole="header" style={styles.sectionTitle}>
        {kind === 'track' ? copy.tracksSection : copy.artistsSection}
      </AppText>
      {items.length === 0 ? (
        <AppText
          testID={`hidden-items-section-${kind}-empty`}
          variant="callout"
          color="secondary"
          style={styles.sectionEmpty}
        >
          {kind === 'track' ? copy.sectionEmptyTracks : copy.sectionEmptyArtists}
        </AppText>
      ) : (
        items.map((item) => (
          <HiddenRow
            key={hiddenItemKey(item)}
            item={item}
            busy={busyKey === hiddenItemKey(item)}
            disabled={busyKey !== null}
            onUnhide={() => onUnhide(item)}
          />
        ))
      )}
    </View>
  );
}

/** „Ausgeblendete Inhalte": hidden tracks and artists, each with „Wieder anzeigen". */
export function HiddenItemsSheetView({
  visible,
  onClose,
  load,
  busyKey,
  error,
  onRetry,
  onUnhide,
}: HiddenItemsSheetViewProps) {
  const copy = hiddenStrings.manage;
  let body: React.ReactNode;
  if (load.status === 'loading') {
    body = (
      <TrackRowSkeleton count={3} testID="hidden-items-loading" accessibilityLabel={copy.loading} />
    );
  } else if (load.status === 'error') {
    body = (
      <ErrorState
        layout="inline"
        testID="hidden-items-load-error"
        retryTestID="hidden-items-retry"
        message={load.message}
        onRetry={onRetry}
        retryBusy={load.retrying}
      />
    );
  } else if (load.items.length === 0) {
    body = (
      <EmptyState
        layout="inline"
        icon="eye-off-outline"
        testID="hidden-items-empty"
        title={copy.emptyTitle}
        message={copy.emptyBody}
      />
    );
  } else {
    const tracks = load.items.filter((item) => item.kind === 'track');
    const artists = load.items.filter((item) => item.kind === 'artist');
    body = (
      <ScrollView testID="hidden-items-list" style={styles.scroll} contentContainerStyle={styles.list}>
        <HiddenSection kind="track" items={tracks} busyKey={busyKey} onUnhide={onUnhide} />
        <HiddenSection kind="artist" items={artists} busyKey={busyKey} onUnhide={onUnhide} />
      </ScrollView>
    );
  }

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      closeLabel={copy.close}
      title={copy.title}
      testID="hidden-items-sheet"
    >
      {error !== null ? (
        <AppText
          testID="hidden-items-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          variant="callout"
          color="danger"
          style={styles.error}
        >
          {error}
        </AppText>
      ) : null}
      {body}
    </BottomSheet>
  );
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function HiddenItemsSheet({ visible, onClose }: HiddenItemsSheetProps) {
  const scope = useHiddenScope();
  const queryClient = useQueryClient();
  const hidden = useHiddenItems(scope, visible);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load: HiddenItemsLoad = hidden.isPending
    ? { status: 'loading' }
    : hidden.isError
      ? {
          status: 'error',
          message: `${hiddenStrings.manage.loadFailed} (${errorDetail(hidden.error)})`,
          retrying: hidden.isFetching,
        }
      : { status: 'ready', items: hidden.data };

  const unhide = (item: HiddenItem) => {
    if (busyKey !== null || scope === null) return;
    setError(null);
    setBusyKey(hiddenItemKey(item));
    void unhideHiddenItem(queryClient, scope, item, (cause: unknown) => {
      setError(`${hiddenStrings.actions.refreshFailed} (${errorDetail(cause)})`);
    })
      .catch((cause: unknown) => {
        setError(`${hiddenStrings.manage.unhideFailed} (${errorDetail(cause)})`);
      })
      .finally(() => setBusyKey(null));
  };

  return (
    <HiddenItemsSheetView
      visible={visible}
      onClose={onClose}
      load={load}
      busyKey={busyKey}
      error={error}
      onRetry={() => void hidden.refetch()}
      onUnhide={unhide}
    />
  );
}

const styles = StyleSheet.create({
  error: { paddingHorizontal: spacing.sm, paddingBottom: spacing.xs },
  scroll: { flexGrow: 0 },
  list: { paddingBottom: spacing.xs, gap: spacing.sm },
  section: { gap: spacing.xxs },
  sectionTitle: { paddingHorizontal: spacing.sm },
  sectionEmpty: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: layout.rowHeight,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  copy: { flex: 1, minWidth: 0, gap: spacing.xxs / 2 },
});
