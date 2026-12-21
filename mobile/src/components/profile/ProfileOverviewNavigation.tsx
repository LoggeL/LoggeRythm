import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { historyStrings } from '../../history/historyStrings';
import { triggerHaptic } from '../../hooks/useHaptics';
import { strings } from '../../localization';
import { sendToFriendStrings } from '../../localization/sendToFriendStrings';
import { accountStrings } from '../../screens/accountStrings';
import { useInboxUnreadCount, useSocialScope } from '../../social/sendToFriend/queries';
import InboxSheet from '../social/InboxSheet';
import { colors, layout, metrics, radii, spacing } from '../../theme';
import { TvFocusable, useTvEnvironment } from '../../tv';
import {
  androidUpdateAttention,
  useAndroidUpdateSnapshot,
  visibleAndroidUpdateStartupNotes,
  type AndroidUpdateSnapshot,
} from '../../update/androidUpdateStore';
import AppIcon, { type AppIconName } from '../AppIcon';
import { AppText, ListSeparator, SectionHeader, Surface } from '../ui';

export type ProfileAccountAppAttention = 'none' | 'update-available' | 'notice';

/**
 * Surfaces any Android update state that warrants a user's visit to Account &
 * App: an installable update (`update-available`), or a failure / startup note
 * the startup toast pointed to the profile for (`notice`).
 */
export function profileAccountAppAttention(
  snapshot: AndroidUpdateSnapshot,
): ProfileAccountAppAttention {
  if (!snapshot.supported) return 'none';
  const attention = androidUpdateAttention(snapshot);
  if (attention === 'update-available') return 'update-available';
  if (
    attention === 'install-failed'
    || visibleAndroidUpdateStartupNotes(snapshot).length > 0
    || snapshot.orphanedInstallFailure !== null
    || snapshot.check.kind === 'failed'
  ) {
    return 'notice';
  }
  return 'none';
}

/** "Gesendet an dich" entry: unread count from the inbox, and the sheet opener. */
export interface ProfileInboxEntry {
  unreadCount: number;
  onOpen: () => void;
}

export interface ProfileSettingsMenuProps {
  onOpenInsights: () => void;
  inbox?: ProfileInboxEntry;
  onOpenPlaybackSettings: () => void;
  onOpenDevicesStorageSettings: () => void;
  onOpenAccountAppSettings: () => void;
  /** Administrators only: adds the "Verwaltung" row. Android TV never lists it. */
  onOpenAdministration?: () => void;
  /** Required on Android TV, which lists the listening history instead of Insights. */
  onOpenHistory?: () => void;
  /** Android TV: the first row takes initial focus unless something above it does. */
  preferredFocus?: boolean;
}

export interface ProfileSettingsMenuViewProps extends ProfileSettingsMenuProps {
  accountAppAttention: ProfileAccountAppAttention;
}

interface SettingsMenuRow {
  readonly testID: string;
  readonly focusKey: string;
  readonly icon: AppIconName;
  readonly title: string;
  readonly summary: string;
  readonly attention: ProfileAccountAppAttention;
  /** Accent dot for unread content (the inbox); its count is in `summary`. */
  readonly unread?: boolean;
  readonly onPress: () => void;
}

const ROW_SEPARATOR_INSET = spacing.sm + layout.artwork.xs + spacing.sm;

/**
 * Pure presentation of Profile's navigation: the Insights entry on its own,
 * then one Surface with the three thematic settings pages and concise,
 * non-duplicated summaries. Player tools (sleep timer, audio effects, devices)
 * live in the player, not here. Administrators get a fourth row. Android TV gets one list: listening history and
 * the three settings pages.
 */
export function ProfileSettingsMenuView({
  onOpenInsights,
  inbox,
  onOpenPlaybackSettings,
  onOpenDevicesStorageSettings,
  onOpenAccountAppSettings,
  onOpenAdministration,
  onOpenHistory,
  preferredFocus = false,
  accountAppAttention,
}: ProfileSettingsMenuViewProps) {
  const tv = useTvEnvironment();
  const copy = accountStrings.profile;
  const insightsRow: SettingsMenuRow = {
    testID: 'profile-open-insights',
    focusKey: 'profile-open-insights',
    icon: 'chart-areaspline',
    title: copy.insightsTitle,
    summary: copy.insightsSummary,
    attention: 'none',
    onPress: onOpenInsights,
  };
  const inboxRow: SettingsMenuRow | null = inbox === undefined
    ? null
    : {
        testID: 'profile-open-inbox',
        focusKey: 'profile-open-inbox',
        icon: 'inbox-arrow-down',
        title: sendToFriendStrings.inbox.title,
        summary: inbox.unreadCount > 0
          ? sendToFriendStrings.inbox.unreadSummary(inbox.unreadCount)
          : sendToFriendStrings.inbox.summary,
        attention: 'none',
        unread: inbox.unreadCount > 0,
        onPress: inbox.onOpen,
      };
  const rows: readonly SettingsMenuRow[] = [
    {
      testID: 'profile-nav-playback',
      focusKey: 'profile-nav-playback',
      icon: 'tune-variant',
      title: copy.settingsPlaybackTitle,
      summary: copy.settingsPlaybackSummary,
      attention: 'none',
      onPress: onOpenPlaybackSettings,
    },
    {
      testID: 'profile-nav-devices-storage',
      focusKey: 'profile-nav-devices-storage',
      icon: 'devices',
      title: copy.settingsDevicesStorageTitle,
      summary: copy.settingsDevicesStorageSummary,
      attention: 'none',
      onPress: onOpenDevicesStorageSettings,
    },
    {
      testID: 'profile-nav-account-app',
      focusKey: 'profile-nav-account-app',
      icon: 'account-cog-outline',
      title: copy.settingsAccountAppTitle,
      summary: copy.settingsAccountAppSummary,
      attention: accountAppAttention,
      onPress: onOpenAccountAppSettings,
    },
  ];
  const adminRow: SettingsMenuRow | null = onOpenAdministration === undefined
    ? null
    : {
        testID: 'profile-nav-admin',
        focusKey: 'profile-nav-admin',
        icon: 'shield-account-outline',
        title: strings.admin.title,
        summary: strings.admin.subtitle,
        attention: 'none',
        onPress: onOpenAdministration,
      };

  const rowMinHeight = tv.isTv ? tv.minFocusTargetHeight : metrics.minimumTouchTarget;

  const renderRow = (row: SettingsMenuRow, rowPreferredFocus = false) => {
    const attentionLabel =
      row.attention === 'update-available'
        ? copy.settingsAccountAppUpdateAvailable
        : row.attention === 'notice'
          ? copy.settingsAccountAppUpdateNotice
          : null;
    const accessibilityLabel = attentionLabel !== null
      ? `${row.title}, ${attentionLabel}. ${row.summary}`
      : `${row.title}. ${row.summary}`;

    return (
      <TvFocusable
        testID={row.testID}
        focusKey={row.focusKey}
        preferredFocus={rowPreferredFocus}
        ringRadius="md"
        focusScale={1.01}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={copy.openSettings(row.title)}
        android_ripple={{ color: colors.fillStrong, borderless: false }}
        onPress={() => {
          triggerHaptic('tap');
          row.onPress();
        }}
        style={[styles.menuRow, { minHeight: rowMinHeight }]}
      >
        <View accessible={false} style={styles.rowGlyph}>
          <AppIcon name={row.icon} size={20} color={colors.accentSoft} />
        </View>
        <View style={styles.rowCopy}>
          <AppText variant="bodyStrong" numberOfLines={1}>
            {row.title}
          </AppText>
          <AppText variant="callout" color="secondary" numberOfLines={tv.isTv ? 1 : 2}>
            {row.summary}
          </AppText>
        </View>
        {row.attention !== 'none' ? (
          <View
            testID="profile-account-app-update-dot"
            accessible={false}
            importantForAccessibility="no"
            style={[
              styles.attentionDot,
              row.attention === 'notice' ? styles.attentionDotNotice : null,
            ]}
          />
        ) : row.unread === true ? (
          <View
            testID={`${row.testID}-unread-dot`}
            accessible={false}
            importantForAccessibility="no"
            style={styles.attentionDot}
          />
        ) : null}
        <AppIcon name="chevron-right" size={20} color={colors.textMuted} />
      </TvFocusable>
    );
  };

  if (tv.isTv) {
    if (onOpenHistory === undefined) {
      throw new Error('ProfileSettingsMenuView needs onOpenHistory on Android TV');
    }
    const [playbackRow, devicesRow, accountAppRow] = rows;
    const tvRows: readonly SettingsMenuRow[] = [
      {
        testID: 'profile-open-history',
        focusKey: 'profile-open-history',
        icon: 'history',
        title: historyStrings.title,
        summary: historyStrings.entrySummary,
        attention: 'none',
        onPress: onOpenHistory,
      },
      playbackRow,
      // TV keeps no downloads, so the page is about devices alone.
      {
        ...devicesRow,
        title: strings.connect.settingsTitle,
        summary: strings.connect.syncEnabledLabel,
      },
      { ...accountAppRow, summary: copy.settingsAccountAppTvSummary },
    ];
    return (
      <Surface testID="profile-settings-menu" style={styles.menuCard}>
        {tvRows.map((row, index) => (
          <React.Fragment key={row.testID}>
            {index > 0 ? <ListSeparator inset={ROW_SEPARATOR_INSET} /> : null}
            {renderRow(row, preferredFocus && index === 0)}
          </React.Fragment>
        ))}
      </Surface>
    );
  }

  return (
    <View style={styles.sections}>
      <Surface testID="profile-insights-entry" style={styles.menuCard}>
        {renderRow(insightsRow)}
        {inboxRow !== null ? (
          <>
            <ListSeparator inset={ROW_SEPARATOR_INSET} />
            {renderRow(inboxRow)}
          </>
        ) : null}
      </Surface>
      <View testID="profile-settings-section" style={styles.section}>
        <SectionHeader title={copy.settingsSectionTitle} padded={false} />
        <Surface testID="profile-settings-menu" style={styles.menuCard}>
          {(adminRow === null ? rows : [...rows, adminRow]).map((row, index) => (
            <React.Fragment key={row.testID}>
              {index > 0 ? <ListSeparator inset={ROW_SEPARATOR_INSET} /> : null}
              {renderRow(row)}
            </React.Fragment>
          ))}
        </Surface>
      </View>
    </View>
  );
}

/**
 * Settings navigation menu wired to live Android update attention state and
 * the "Gesendet an dich" inbox (unread count + its sheet).
 */
export function ProfileSettingsMenu(props: ProfileSettingsMenuProps) {
  const snapshot = useAndroidUpdateSnapshot();
  const unread = useInboxUnreadCount(useSocialScope());
  const [inboxOpen, setInboxOpen] = useState(false);
  return (
    <>
      <ProfileSettingsMenuView
        {...props}
        inbox={{ unreadCount: unread.data ?? 0, onOpen: () => setInboxOpen(true) }}
        accountAppAttention={profileAccountAppAttention(snapshot)}
      />
      <InboxSheet visible={inboxOpen} onClose={() => setInboxOpen(false)} />
    </>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: spacing.xs,
  },
  sections: {
    gap: layout.stackGap,
  },
  menuCard: {
    padding: spacing.xxs,
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs + 2,
    borderRadius: radii.md,
  },
  rowGlyph: {
    width: layout.artwork.xs,
    height: layout.artwork.xs,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSubtle,
  },
  rowCopy: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xxs / 2,
  },
  attentionDot: {
    width: metrics.badgeDot - metrics.badgeDotRing,
    height: metrics.badgeDot - metrics.badgeDotRing,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
  },
  attentionDotNotice: {
    backgroundColor: colors.warning,
  },
});
