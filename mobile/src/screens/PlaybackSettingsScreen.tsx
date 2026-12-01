import React from 'react';
import AutoplayPanel from '../components/profile/AutoplayPanel';
import PlaybackSettingsPanel from '../components/profile/PlaybackSettingsPanel';
import { ProfileSettingsShell } from '../components/profile/ProfileChrome';
import { SleepTimerPanel } from '../components/profile/ProfileSections';

/**
 * Thematic Playback settings screen: groups account-synced playback options
 * (Crossfade, DJ transitions, Audio quality, Equalizer & Effects; listening
 * activity lives under Account & App → Privacy) together with the local Sleep Timer.
 */
export default function PlaybackSettingsScreen() {
  const playbackPanel = <PlaybackSettingsPanel hideHeader />;
  const deviceSettings = (
    <>
      <AutoplayPanel />
      <SleepTimerPanel />
    </>
  );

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
