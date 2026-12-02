import React from 'react';
import AutoplayPanel from '../components/profile/AutoplayPanel';
import PlaybackSettingsPanel from '../components/profile/PlaybackSettingsPanel';
import { ProfileSettingsShell } from '../components/profile/ProfileChrome';

/**
 * Thematic Playback settings screen: groups account-synced playback options
 * (Crossfade, DJ transitions; listening activity lives under Account & App →
 * Privacy) together with the local Autoplay toggle. The sleep timer lives in
 * the Now Playing player; audio quality and Equalizer & Effects in its Klang sheet.
 */
export default function PlaybackSettingsScreen() {
  const playbackPanel = <PlaybackSettingsPanel hideHeader />;
  const deviceSettings = <AutoplayPanel />;

  return (
    <ProfileSettingsShell
      testID="profile-playback-screen"
      scrollTestID="profile-playback-scroll"
      tvScope="profile-playback"
      tvLeft={playbackPanel}
      tvRight={deviceSettings}
    >
      {playbackPanel}
      {deviceSettings}
    </ProfileSettingsShell>
  );
}
