import { describe, expect, it, vi } from 'vitest';
import { strings } from '../../localization';
import { byTestId, flatStyle, queryByTestId, textContent } from '../../test/render';
import { metrics } from '../../theme';
import { errorDetail, ErrorDetailView } from './ErrorDetail';

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));

describe('ErrorDetailView', () => {
  const render = (expanded: boolean, onToggle = vi.fn()) =>
    ErrorDetailView({ testID: 'cause', detail: 'HTTP 502: upstream', expanded, onToggle });

  it('keeps the cause behind one labelled, full-size toggle', () => {
    const onToggle = vi.fn();
    const closed = render(false, onToggle);
    const toggle = byTestId(closed, 'cause-toggle');
    expect(toggle.props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: strings.common.errorDetails,
      accessibilityState: { expanded: false },
    });
    expect(flatStyle(toggle.props.style).minHeight).toBe(metrics.minimumTouchTarget);
    expect(textContent(closed)).toEqual([strings.common.errorDetails]);
    (toggle.props.onPress as () => void)();
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it('shows the cause unchanged and selectable once opened', () => {
    const open = render(true);
    expect(byTestId(open, 'cause-toggle').props.accessibilityState).toEqual({ expanded: true });
    expect(byTestId(open, 'cause-text').props).toMatchObject({ selectable: true, children: 'HTTP 502: upstream' });
    expect(queryByTestId(render(false), 'cause-text')).toBeNull();
  });
});

describe('errorDetail', () => {
  it('reads the message of an error and stringifies anything else', () => {
    expect(errorDetail(new Error('boom'))).toBe('boom');
    expect(errorDetail('plain')).toBe('plain');
  });
});
