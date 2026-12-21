import React from 'react';
import { StyleSheet, type TextInput, type TextStyle } from 'react-native';
import { strings } from '../../localization';
import { layout, metrics, spacing } from '../../theme';
import { SearchField } from '../ui';

interface SearchBarProps {
  value: string;
  onChangeText: (value: string) => void;
  onSubmit: () => void;
  /** Optional TV horizontal margin override. */
  marginHorizontal?: number;
  /** Optional TV minimum height override. */
  minHeight?: number;
  /** Optional 10-foot TV typography override. */
  inputTextStyle?: TextStyle;
  /** Optional TV focus callback for focus memory. */
  onInputFocus?: () => void;
  /** Optional TV preferred focus flag (strictly pass `tv.isTv` gated from screen). */
  hasTVPreferredFocus?: boolean;
  /** Optional ref to focus the underlying TextInput for TV focus return. */
  inputRef?: React.Ref<TextInput>;
}

/** The field of the Search tab: a slightly taller SearchField on the page gutter. */
export function SearchBar({
  value,
  onChangeText,
  onSubmit,
  marginHorizontal,
  minHeight,
  inputTextStyle,
  onInputFocus,
  hasTVPreferredFocus,
  inputRef,
}: SearchBarProps) {
  return (
    <SearchField
      testID="search-input"
      clearTestID="search-clear"
      label={strings.search.inputLabel}
      placeholder={strings.search.placeholder}
      value={value}
      onChangeText={onChangeText}
      onSubmitEditing={onSubmit}
      onFocus={onInputFocus}
      hasTVPreferredFocus={hasTVPreferredFocus}
      inputRef={inputRef}
      style={[
        styles.bar,
        marginHorizontal === undefined ? null : { marginHorizontal },
        minHeight === undefined ? null : { minHeight: minHeight + spacing.xs },
      ]}
      inputStyle={[minHeight === undefined ? null : { minHeight }, inputTextStyle]}
    />
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: metrics.minimumTouchTarget + spacing.xs,
    marginHorizontal: layout.pagePadding,
  },
});
