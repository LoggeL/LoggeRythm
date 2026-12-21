import React from 'react';
import { StyleSheet, View } from 'react-native';
import { strings } from '../../localization';
import { spacing } from '../../theme';
import type { AppIconName } from '../AppIcon';
import { PlayerPill } from './PlayerPill';

export interface NowPlayingOutputPillsProps {
  devices: {
    icon: AppIconName;
    label: string;
    accessibilityLabel: string;
    /** Another device plays; its name is the live value of the pill. */
    remote: boolean;
  };
  onOpenDevices: () => void;
  /**
   * The running Jam. Starting or joining one lives in the device picker; this
   * pill is only the way back into it.
   */
  party: { name: string; onOpen: () => void } | null;
}

/** Where the music plays, at the start of the row under the transport. */
export function NowPlayingOutputPills({ devices, onOpenDevices, party }: NowPlayingOutputPillsProps) {
  return (
    <View style={styles.outputs}>
      <PlayerPill
        testID="now-playing-devices"
        icon={devices.icon}
        // The Jam next to it already names where the music comes from.
        label={party !== null && !devices.remote ? null : devices.label}
        accessibilityLabel={devices.accessibilityLabel}
        active={devices.remote}
        onPress={onOpenDevices}
      />
      {party === null ? null : (
        <PlayerPill
          testID="now-playing-jam"
          icon="account-group-outline"
          label={party.name}
          accessibilityLabel={strings.party.openParty}
          active
          onPress={party.onOpen}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  outputs: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
});
