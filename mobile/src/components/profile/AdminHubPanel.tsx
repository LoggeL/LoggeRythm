import React, { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { strings } from '../../localization';
import { layout, spacing } from '../../theme';
import type { AppIconName } from '../AppIcon';
import { FilterChip } from '../ui';
import { ADMIN_HUB_TABS, type AdminHubTab } from './adminFormat';
import { AdminStatusSection } from './AdminStatusSection';
import { AdminStorageSection } from './AdminStorageSection';
import { AdminUsageSection } from './AdminUsageSection';
import { AdminUsersSection } from './AdminUsersSection';

export interface AdminHubPanelProps {
  scope: string;
  apiBase: string;
  currentUserId: number;
}

const TAB_ICONS: Record<AdminHubTab, AppIconName> = {
  usage: 'chart-areaspline',
  users: 'account-group-outline',
  storage: 'database-outline',
  status: 'heart-pulse',
};

/**
 * The administration hub (AdministrationScreen, administrators only; the page
 * title is in the stack header). Renders one active sub-tab at a time, so only
 * the active section fires its queries. No card of its own: the page is the
 * frame, and the sections bring their cards.
 */
export default function AdminHubPanel({
  scope,
  apiBase,
  currentUserId,
}: AdminHubPanelProps) {
  const [activeTab, setActiveTab] = useState<AdminHubTab>('usage');

  return (
    <View testID="profile-admin" style={styles.hub}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole="tablist"
        accessibilityLabel={strings.admin.tabsLabel}
        contentContainerStyle={styles.tabs}
      >
        {ADMIN_HUB_TABS.map((tab) => (
          <FilterChip
            key={tab}
            testID={`profile-admin-tab-${tab}`}
            icon={TAB_ICONS[tab]}
            label={strings.admin.tabs[tab]}
            selected={activeTab === tab}
            accessibilityRole="tab"
            onPress={() => setActiveTab(tab)}
          />
        ))}
      </ScrollView>

      {activeTab === 'usage' ? (
        <AdminUsageSection scope={scope} apiBase={apiBase} />
      ) : null}
      {activeTab === 'users' ? (
        <AdminUsersSection
          scope={scope}
          apiBase={apiBase}
          currentUserId={currentUserId}
        />
      ) : null}
      {activeTab === 'storage' ? <AdminStorageSection scope={scope} /> : null}
      {activeTab === 'status' ? (
        <AdminStatusSection scope={scope} onNavigateTab={setActiveTab} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  hub: { gap: layout.stackGap },
  tabs: { flexDirection: 'row', gap: spacing.xs },
});
