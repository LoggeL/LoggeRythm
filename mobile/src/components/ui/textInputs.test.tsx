import { describe, expect, it, vi } from 'vitest';
import { strings } from '../../localization';
import { byTestId, flatStyle, queryByTestId } from '../../test/render';
import { metrics } from '../../theme';
import { SearchField } from './SearchField';
import { TextField } from './TextField';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));

describe('SearchField', () => {
  it('names the input, keeps 48dp targets and clears with one tap while there is text', () => {
    const onChangeText = vi.fn();
    const field = SearchField({ testID: 'filter', label: 'Titel filtern', value: 'daft', onChangeText });
    const input = byTestId(field, 'filter');
    expect(input.type).toBe('TextInput');
    expect(input.props).toMatchObject({ accessibilityLabel: 'Titel filtern', value: 'daft', returnKeyType: 'search' });
    expect(flatStyle(input.props.style).minHeight).toBe(metrics.minimumTouchTarget);

    const clear = byTestId(field, 'filter-clear');
    expect(clear.props.accessibilityLabel).toBe(strings.common.clearInput);
    expect(flatStyle(clear.props.style)).toMatchObject({
      width: metrics.minimumTouchTarget,
      height: metrics.minimumTouchTarget,
    });
    (clear.props.onPress as () => void)();
    expect(onChangeText).toHaveBeenCalledExactlyOnceWith('');

    expect(queryByTestId(SearchField({ testID: 'filter', label: 'x', value: '', onChangeText }), 'filter-clear'))
      .toBeNull();
    expect(
      queryByTestId(
        SearchField({ testID: 'filter', label: 'x', value: 'daft', onChangeText, editable: false }),
        'filter-clear',
      ),
    ).toBeNull();
  });
});

describe('TextField', () => {
  it('passes input props through and keeps the caller\'s focus handlers', () => {
    const onFocus = vi.fn();
    const onSubmitEditing = vi.fn();
    const input = byTestId(
      TextField({ testID: 'name', label: 'Name', value: 'Jam', maxLength: 80, onFocus, onSubmitEditing }),
      'name',
    );
    expect(input.props).toMatchObject({ accessibilityLabel: 'Name', value: 'Jam', maxLength: 80, onSubmitEditing });
    expect(flatStyle(input.props.style).minHeight).toBe(metrics.minimumTouchTarget);
    (input.props.onFocus as (event: unknown) => void)({});
    expect(onFocus).toHaveBeenCalledOnce();
  });
});
