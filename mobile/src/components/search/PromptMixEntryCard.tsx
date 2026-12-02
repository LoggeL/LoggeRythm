import React from 'react';
import { StyleSheet, View } from 'react-native';
import { promptMixStrings } from '../../localization/promptMixStrings';
import { colors, layout, radii, spacing } from '../../theme';
import AppIcon from '../AppIcon';
import { AppText, Card } from '../ui';

export interface PromptMixEntryCardProps {
  onPress: () => void;
  /** Optional 16:9 Android TV gutter override. */
  paddingHorizontal?: number;
}

/** „Mix beschreiben" at the top of Search's browse mode, above the genre tiles. */
export function PromptMixEntryCard({ onPress, paddingHorizontal }: PromptMixEntryCardProps) {
  const copy = promptMixStrings;
  return (
    <View style={{ paddingHorizontal: paddingHorizontal ?? layout.pagePadding }}>
      <Card
        testID="search-prompt-mix-card"
        onPress={onPress}
        accessibilityLabel={copy.entryAccessibility}
        style={styles.card}
      >
        <View style={styles.icon}>
          <AppIcon name="creation" color={colors.onAccent} size={24} />
        </View>
        <View style={styles.copy}>
          <AppText variant="bodyStrong">{copy.title}</AppText>
          <AppText variant="callout" color="secondary" numberOfLines={2}>
            {copy.entryHint}
          </AppText>
        </View>
        <AppIcon name="chevron-right" color={colors.textSecondary} size={22} />
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  icon: {
    width: 44,
    height: 44,
    borderRadius: radii.md,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  copy: { flex: 1, gap: spacing.xxs },
});
