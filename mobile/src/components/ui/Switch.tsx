import React from 'react';
import { StyleSheet, Switch as NativeSwitch, View } from 'react-native';
import { colors } from '../../theme';

export interface SwitchProps {
  value: boolean;
}

/**
 * Switch is the platform switch in the app's colours: a light thumb on the lime
 * track when on. Android's thumb is larger than its track, so a dark one would
 * vanish into the card and leave half a switch. It only shows a state. The row around it (SwitchRow) owns the
 * press and the accessibility node, so touches and screen readers skip it and
 * one tap can never toggle twice.
 */
export function Switch({ value }: SwitchProps) {
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={styles.wrap}
    >
      <NativeSwitch
        accessible={false}
        focusable={false}
        value={value}
        trackColor={{ false: colors.border, true: colors.accentSolid }}
        thumbColor={value ? colors.textPrimary : colors.textSecondary}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexShrink: 0 },
});
