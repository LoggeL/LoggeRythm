import React from 'react';
import HiddenItemsPanel from '../components/hidden/HiddenItemsPanel';
import AutoResumeHeadphonesPanel from '../components/profile/AutoResumeHeadphonesPanel';
import AutoplayPanel from '../components/profile/AutoplayPanel';
import PlaybackSettingsPanel from '../components/profile/PlaybackSettingsPanel';
import { ProfileSettingsShell } from '../components/profile/ProfileChrome';

/**
 * Thematic Playback settings screen: groups account-synced playback options
 * (Crossfade, DJ transitions; listening activity lives under Account & App →
 * Privacy) together with the local Autoplay toggle, the device-local
 * „Weiterspielen, wenn Kopfhörer verbunden werden" and „Ausgeblendete
 * Inhalte" (tracks/artists hidden from mixes and radio). The sleep timer
 * lives in the Now Playing player; audio quality and Equalizer & Effects in
 * its Klang sheet.
 */
export default function PlaybackSettingsScreen() {
  const playbackPanel = <PlaybackSettingsPanel hideHeader />;
  const deviceSettings = (
    <>
      <AutoplayPanel />
      <AutoResumeHeadphonesPanel />
      <HiddenItemsPanel />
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
