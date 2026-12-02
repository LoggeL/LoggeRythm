import React, { useCallback, useMemo } from 'react';
import {
  Animated,
  FlatList,
  StyleSheet,
  View,
  type AccessibilityActionEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { folderStrings } from '../../localization/folderStrings';
import { moveRow } from '../../screens/queueDragModel';
import { useQueueDrag, type QueueDragRow } from '../../screens/useQueueDrag';
import { colors, elevation, metrics, opacity, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';

export interface DragReorderRowState {
  /** Trailing drag handle to place in the row. */
  handle: React.ReactNode;
  /** The copy that follows the finger. */
  floating: boolean;
}

export interface DragReorderListProps<T> {
  items: readonly T[];
  keyOf: (item: T) => string;
  /** Accessible name of an item for its handle ("Move “name”"). */
  labelOf: (item: T) => string;
  /** A save is running: no drag may start. */
  disabled: boolean;
  renderRow: (item: T, state: DragReorderRowState) => React.ReactElement;
  /** The complete new order after one row moved. */
  onReorder: (next: T[]) => void;
  testID: string;
  ListHeaderComponent?: React.ReactElement;
  contentContainerStyle?: StyleProp<ViewStyle>;
  style?: StyleProp<ViewStyle>;
}

/**
 * A flat list whose rows are reordered by dragging their trailing handle. It
 * reuses the queue's drag controller: every row shares one origin and there
 * is no loaded item, so any row may move anywhere. Screen readers move a row
 * one step with the handle's "Move up"/"Move down" actions.
 */
export function DragReorderList<T>({
  items,
  keyOf,
  labelOf,
  disabled,
  renderRow,
  onReorder,
  testID,
  ListHeaderComponent,
  contentContainerStyle,
  style,
}: DragReorderListProps<T>) {
  const rows = useMemo(
    (): QueueDragRow[] => items.map((item) => ({ stableId: keyOf(item), origin: 'context' })),
    [items, keyOf],
  );
  const move = useCallback(
    (fromIndex: number, toIndex: number) => onReorder(moveRow(items, fromIndex, toIndex)),
    [items, onReorder],
  );
  // The view refs are taken out of the controller so the hooks linter does not
  // treat the whole object as a ref.
  const { attachFrame, attachList, ...drag } = useQueueDrag({
    rows,
    activeIndex: null,
    disabled,
    onDrop: move,
    // A tap on the handle is not a reorder; the row itself handles taps.
    onTap: () => undefined,
  });
  const { attachRow, draggingId, handlersFor } = drag;
  // FlatList scrolls by offset; the drag controller asks for a scroll responder.
  const attachFlatList = useCallback(
    (list: FlatList<T> | null) =>
      attachList(
        list === null
          ? null
          : {
              getScrollResponder: () => ({
                scrollTo: ({ y, animated }) => list.scrollToOffset({ offset: y, animated }),
              }),
            },
      ),
    [attachList],
  );

  const renderItem = useCallback(
    (item: T, index: number, floating: boolean) => {
      const key = keyOf(item);
      const canMove = !disabled && items.length > 1;
      const handle = (
        <View
          testID={`${testID}-handle-${key}`}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={folderStrings.dragHandle(labelOf(item))}
          accessibilityHint={folderStrings.reorderHint}
          accessibilityState={{ disabled: !canMove }}
          accessibilityActions={[
            { name: 'increment', label: folderStrings.moveDown },
            { name: 'decrement', label: folderStrings.moveUp },
          ]}
          onAccessibilityAction={(event: AccessibilityActionEvent) => {
            if (!canMove) return;
            if (event.nativeEvent.actionName === 'decrement' && index > 0) move(index, index - 1);
            if (event.nativeEvent.actionName === 'increment' && index < items.length - 1) {
              move(index, index + 1);
            }
          }}
          {...(canMove && !floating ? handlersFor(key) : null)}
          style={[styles.handle, canMove ? null : styles.handleDisabled]}
        >
          <AppIcon name="drag-horizontal-variant" color={colors.textSecondary} size={24} />
        </View>
      );
      const row = renderRow(item, { handle, floating });
      if (floating) return row;
      return (
        <View
          ref={attachRow(key)}
          // Measured for drag-and-drop: Android must not flatten this view away.
          collapsable={false}
          style={draggingId === key ? styles.dragging : null}
        >
          {row}
        </View>
      );
    },
    [attachRow, disabled, draggingId, handlersFor, items.length, keyOf, labelOf, move, renderRow, testID],
  );

  const draggedIndex =
    draggingId === null ? -1 : items.findIndex((item) => keyOf(item) === draggingId);

  return (
    <View
      ref={attachFrame}
      collapsable={false}
      onLayout={drag.onFrameLayout}
      style={[styles.frame, style]}
    >
      <FlatList<T>
        ref={attachFlatList}
        testID={testID}
        data={items}
        keyExtractor={keyOf}
        renderItem={({ item, index }) => renderItem(item, index, false)}
        removeClippedSubviews={false}
        onScroll={drag.onScroll}
        scrollEventThrottle={16}
        onContentSizeChange={drag.onContentSizeChange}
        ListHeaderComponent={ListHeaderComponent}
        contentContainerStyle={contentContainerStyle}
      />
      <View
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        style={styles.dragLayer}
      >
        <Animated.View
          testID={`${testID}-drop-indicator`}
          style={[
            styles.dropIndicator,
            { opacity: drag.indicatorOpacity, transform: [{ translateY: drag.indicatorTop }] },
          ]}
        />
        {draggedIndex >= 0 ? (
          <Animated.View
            testID={`${testID}-ghost`}
            style={[styles.ghost, { transform: [{ translateY: drag.ghostTop }] }]}
          >
            {renderItem(items[draggedIndex], draggedIndex, true)}
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { flexShrink: 1 },
  handle: {
    minWidth: metrics.minimumTouchTarget,
    minHeight: metrics.minimumTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  handleDisabled: { opacity: opacity.disabled },
  dragging: { opacity: opacity.disabled },
  dragLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    overflow: 'hidden',
  },
  ghost: {
    position: 'absolute',
    top: 0,
    right: 0,
    left: 0,
    borderRadius: radii.card,
    backgroundColor: colors.surfaceElevated,
    ...elevation.floating,
  },
  dropIndicator: {
    position: 'absolute',
    top: -spacing.xxs / 4,
    right: spacing.md,
    left: spacing.md,
    height: spacing.xxs / 2,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
  },
});
