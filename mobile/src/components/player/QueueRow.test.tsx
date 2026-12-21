import { describe, expect, it, vi } from 'vitest';
import type { Track } from '../../api/types';
import { strings } from '../../localization';
import { libraryStrings } from '../../screens/libraryStrings';
import { byTestId, flatStyle, queryByTestId } from '../../test/render';
import { colors, metrics, opacity } from '../../theme';
import { QueueRow, type QueueRowProps } from './QueueRow';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Image: 'Image',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../TrackStateIndicator', () => ({ default: 'TrackStateIndicator' }));
vi.mock('../track/TrackIdentityLinks', () => ({ default: 'TrackIdentityLinks' }));

const track: Track = {
  id: '7',
  title: 'Digital Love',
  artist: 'Daft Punk',
  artist_id: 27,
  artists: [{ id: 27, name: 'Daft Punk' }],
  album: 'Discovery',
  album_id: 302127,
  cover: 'https://example.test/cover.jpg',
  duration_sec: 301,
  preview_url: null,
  rank: 1,
  release_date: '2001-03-07',
};

function row(overrides: Partial<QueueRowProps> = {}) {
  return QueueRow({
    track,
    testID: 'queue-row-a',
    active: false,
    presentation: { playback: 'inactive' } as QueueRowProps['presentation'],
    disabled: false,
    canMoveUp: true,
    canMoveDown: false,
    onSkip: vi.fn(),
    onMoveUp: vi.fn(),
    onMoveDown: vi.fn(),
    onRemove: vi.fn(),
    onTrackActions: vi.fn(),
    onOpenAlbum: vi.fn(),
    onOpenArtist: vi.fn(),
    ...overrides,
  });
}

describe('QueueRow', () => {
  it('badges a Smart Shuffle suggestion without its own like or add buttons', () => {
    const rendered = row({ recommended: true });
    expect(byTestId(rendered, 'queue-row-a-recommendation-badge').props.children).toBe(
      libraryStrings.playlist.recommendationBadge,
    );
    expect(queryByTestId(rendered, 'queue-row-a-like')).toBeNull();
    expect(queryByTestId(rendered, 'queue-row-a-add-to-playlist')).toBeNull();
    expect(queryByTestId(row(), 'queue-row-a-recommendation')).toBeNull();
  });

  it('keeps the state marker on the subtitle line instead of giving it a third one', () => {
    const details = byTestId(row(), 'queue-row-a-details');
    expect(flatStyle(details.props.style).flexDirection).toBe('row');
    expect(flatStyle(byTestId(details, 'queue-row-a-subtitle').props.style).flexShrink).toBe(1);
    expect(queryByTestId(details, 'queue-row-a-state')).not.toBeNull();
  });

  it('opens the track actions on a long press of the track body while a tap still skips', () => {
    const onSkip = vi.fn();
    const onTrackActions = vi.fn();
    const rendered = row({ onSkip, onTrackActions, dragHandlers: {} });
    const body = byTestId(rendered, 'queue-row-a-track');

    (body.props.onLongPress as () => void)();
    expect(onTrackActions).toHaveBeenCalledOnce();
    expect(onSkip).not.toHaveBeenCalled();

    (body.props.onPress as () => void)();
    expect(onSkip).toHaveBeenCalledOnce();
    expect(onTrackActions).toHaveBeenCalledOnce();
  });

  it('exposes the track actions as the TalkBack action "Titeloptionen"', () => {
    const onTrackActions = vi.fn();
    const onSkip = vi.fn();
    const body = byTestId(row({ onTrackActions, onSkip }), 'queue-row-a-track');
    expect(strings.queue.trackOptions).toBe('Titeloptionen');
    expect(body.props.accessibilityActions).toEqual([
      { name: 'longpress', label: strings.queue.trackOptions },
    ]);
    const act = body.props.onAccessibilityAction as (event: unknown) => void;
    act({ nativeEvent: { actionName: 'activate' } });
    expect(onTrackActions).not.toHaveBeenCalled();
    act({ nativeEvent: { actionName: 'longpress' } });
    expect(onTrackActions).toHaveBeenCalledOnce();
    expect(onSkip).not.toHaveBeenCalled();
  });

  it('offers the track actions on the playing row too', () => {
    const onTrackActions = vi.fn();
    const body = byTestId(row({ active: true, onTrackActions }), 'queue-row-a-track');
    (body.props.onLongPress as () => void)();
    expect(onTrackActions).toHaveBeenCalledOnce();
  });

  it('blocks the TalkBack track action while a queue mutation runs', () => {
    const onTrackActions = vi.fn();
    const body = byTestId(row({ disabled: true, onTrackActions }), 'queue-row-a-track');
    expect(body.props.disabled).toBe(true);
    (body.props.onAccessibilityAction as (event: unknown) => void)({
      nativeEvent: { actionName: 'longpress' },
    });
    expect(onTrackActions).not.toHaveBeenCalled();
  });

  it('starts a drag only from the handle, never from the long-pressable body', () => {
    const onStartShouldSetResponder = vi.fn(() => true);
    const rendered = row({ dragHandlers: { onStartShouldSetResponder } });
    const body = byTestId(rendered, 'queue-row-a-track');
    const handle = byTestId(rendered, 'queue-row-a-drag-handle');
    expect(body.props.onStartShouldSetResponder).toBeUndefined();
    expect(handle.props.onStartShouldSetResponder).toBe(onStartShouldSetResponder);
    expect(handle.props.onLongPress).toBeUndefined();
  });

  it('exposes skip, reorder and remove as separate labelled controls', () => {
    const onSkip = vi.fn();
    const onMoveUp = vi.fn();
    const onRemove = vi.fn();
    const rendered = row({ onSkip, onMoveUp, onRemove, moveControlsOpen: true });
    const skip = byTestId(rendered, 'queue-row-a-track');
    const up = byTestId(rendered, 'queue-row-a-move-up');
    const down = byTestId(rendered, 'queue-row-a-move-down');
    const remove = byTestId(rendered, 'queue-row-a-remove');

    expect(skip.props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: strings.queue.skipLabel(track.title, track.artist, false),
      accessibilityHint: strings.queue.skipHint,
      accessibilityState: { selected: false, busy: false, disabled: false },
    });
    expect(up.props.accessibilityLabel).toBe(strings.queue.moveUp(track.title));
    expect(up.props.disabled).toBe(false);
    expect(down.props.accessibilityLabel).toBe(strings.queue.moveDown(track.title));
    expect(down.props.disabled).toBe(true);
    expect(remove.props.accessibilityLabel).toBe(strings.queue.remove(track.title));

    (skip.props.onPress as () => void)();
    (up.props.onPress as () => void)();
    (remove.props.onPress as () => void)();
    expect(onSkip).toHaveBeenCalledOnce();
    expect(onMoveUp).toHaveBeenCalledOnce();
    expect(onRemove).toHaveBeenCalledOnce();
  });

  it('lays every control out as a full, non-overlapping 48dp target', () => {
    const rendered = row({ dragHandlers: {}, moveControlsOpen: true });

    for (const suffix of ['remove', 'drag-handle', 'move-up', 'move-down']) {
      const style = flatStyle(byTestId(rendered, `queue-row-a-${suffix}`).props.style);
      expect(style.minWidth ?? style.width).toBe(metrics.minimumTouchTarget);
      expect(style.minHeight ?? style.height).toBe(metrics.minimumTouchTarget);
      // No negative margin may pull a control under its neighbour: the later
      // sibling (ultimately the destructive remove) would win the overlap.
      for (const margin of ['margin', 'marginLeft', 'marginRight', 'marginHorizontal'] as const) {
        expect(Number(style[margin] ?? 0)).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('highlights the loaded item and offers no reorder/remove controls for it', () => {
    const rendered = row({
      active: true,
      presentation: { playback: 'buffering' } as QueueRowProps['presentation'],
    });
    const skip = byTestId(rendered, 'queue-row-a-track');

    expect(flatStyle(byTestId(rendered, 'queue-row-a').props.style).backgroundColor)
      .toBe(colors.accentSubtle);
    expect(skip.props.accessibilityLabel)
      .toBe(strings.queue.skipLabel(track.title, track.artist, true));
    expect(skip.props.accessibilityHint).toBeUndefined();
    expect(skip.props.accessibilityState).toEqual({ selected: true, busy: true, disabled: false });
    expect(queryByTestId(rendered, 'queue-row-a-move-up')).toBeNull();
    expect(queryByTestId(rendered, 'queue-row-a-move-down')).toBeNull();
    expect(queryByTestId(rendered, 'queue-row-a-remove')).toBeNull();
    expect(queryByTestId(rendered, 'queue-row-a-drag-handle')).toBeNull();
    expect(
      queryByTestId(row({ active: true, moveControlsOpen: true }), 'queue-row-a-move-controls'),
    ).toBeNull();
  });

  it('offers a drag handle that carries the gesture and a non-drag way to the move buttons', () => {
    const dragHandlers = {
      onStartShouldSetResponder: vi.fn(() => true),
      onResponderMove: vi.fn(),
      onResponderRelease: vi.fn(),
    };
    const onToggleMoveControls = vi.fn();
    const rendered = row({ dragHandlers, onToggleMoveControls });
    const handle = byTestId(rendered, 'queue-row-a-drag-handle');

    expect(handle.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'button',
      accessibilityLabel: strings.queue.reorder(track.title),
      accessibilityHint: strings.queue.reorderHint,
      accessibilityState: { disabled: false, expanded: false },
      accessibilityActions: [{ name: 'activate' }],
      ...dragHandlers,
    });
    // The move buttons stay out of the row until the handle is tapped.
    expect(queryByTestId(rendered, 'queue-row-a-move-up')).toBeNull();
    expect(queryByTestId(rendered, 'queue-row-a-move-down')).toBeNull();

    const activate = handle.props.onAccessibilityAction as (event: unknown) => void;
    activate({ nativeEvent: { actionName: 'longpress' } });
    expect(onToggleMoveControls).not.toHaveBeenCalled();
    activate({ nativeEvent: { actionName: 'activate' } });
    expect(onToggleMoveControls).toHaveBeenCalledOnce();

    const open = row({ dragHandlers, moveControlsOpen: true });
    expect(byTestId(open, 'queue-row-a-drag-handle').props.accessibilityState)
      .toEqual({ disabled: false, expanded: true });
    expect(byTestId(open, 'queue-row-a-move-controls')).not.toBeNull();
  });

  it('disables the handle of a row that has nowhere to move', () => {
    const onToggleMoveControls = vi.fn();
    const handle = byTestId(row({ onToggleMoveControls }), 'queue-row-a-drag-handle');

    expect(handle.props.accessibilityState).toEqual({ disabled: true, expanded: false });
    expect(handle.props.onStartShouldSetResponder).toBeUndefined();
    expect(flatStyle(handle.props.style).opacity).toBe(opacity.disabled);
    (handle.props.onAccessibilityAction as (event: unknown) => void)({
      nativeEvent: { actionName: 'activate' },
    });
    expect(onToggleMoveControls).not.toHaveBeenCalled();
  });

  it('dims the row in the list while its floating copy is being dragged', () => {
    expect(flatStyle(byTestId(row(), 'queue-row-a').props.style).opacity).toBeUndefined();
    const dragging = byTestId(row({ dragging: true }), 'queue-row-a');
    expect(flatStyle(dragging.props.style).opacity).toBe(opacity.disabled);
    // Measured for drag-and-drop, so Android must keep the view.
    expect(dragging.props.collapsable).toBe(false);
  });

  it('makes the full row body (cover + title + subtitle) the skip target', () => {
    const rendered = row();
    const skip = byTestId(rendered, 'queue-row-a-track');
    expect(flatStyle(skip.props.style)).toMatchObject({
      flex: 1,
      flexDirection: 'row',
    });
    expect(byTestId(skip, 'queue-row-a-title').props.children).toBe(track.title);
    expect(byTestId(skip, 'queue-row-a-subtitle').props.children).toContain(track.artist);
  });

  it('offers only play and remove on Android TV', () => {
    const onRemove = vi.fn();
    const rendered = row({
      isTv: true,
      canMoveUp: true,
      canMoveDown: true,
      moveControlsOpen: true,
      onRemove,
    });

    expect(queryByTestId(rendered, 'queue-row-a-drag-handle')).toBeNull();
    expect(queryByTestId(rendered, 'queue-row-a-move-up')).toBeNull();
    expect(queryByTestId(rendered, 'queue-row-a-move-down')).toBeNull();
    const remove = byTestId(rendered, 'queue-row-a-remove');
    expect(remove.props.focusable).toBe(true);
    (remove.props.onPress as () => void)();
    expect(onRemove).toHaveBeenCalledOnce();
  });

  it('blocks every control while a queue mutation is running', () => {
    const dragHandlers = { onStartShouldSetResponder: vi.fn(() => true) };
    const rendered = row({
      disabled: true,
      canMoveDown: true,
      dragHandlers,
      moveControlsOpen: true,
    });

    for (const suffix of ['track', 'move-up', 'move-down', 'remove']) {
      expect(byTestId(rendered, `queue-row-a-${suffix}`).props.disabled).toBe(true);
    }
    const handle = byTestId(rendered, 'queue-row-a-drag-handle');
    expect(handle.props.accessibilityState).toEqual({ disabled: true, expanded: true });
    expect(handle.props.onStartShouldSetResponder).toBeUndefined();
  });
});
