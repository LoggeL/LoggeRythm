import React, { createContext, useContext, type ReactNode } from 'react';
import { StyleSheet } from 'react-native';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
  type EdgeInsets,
} from 'react-native-safe-area-context';

const WindowInsetsContext = createContext<EdgeInsets | null>(null);

/**
 * The area below the connectivity banner. It measures its own safe area, so
 * screens keep no status bar gap while the banner already covers that strip.
 * The insets of the whole window stay available through useWindowInsets.
 */
export function BelowBannerArea({ children }: { children: ReactNode }) {
  const windowInsets = useSafeAreaInsets();
  return (
    <WindowInsetsContext.Provider value={windowInsets}>
      <SafeAreaProvider style={styles.area}>{children}</SafeAreaProvider>
    </WindowInsetsContext.Provider>
  );
}

/** Safe-area insets of the whole window, for full-screen modals that cover the banner too. */
export function useWindowInsets(): EdgeInsets {
  const insets = useContext(WindowInsetsContext);
  if (insets === null) throw new Error('useWindowInsets requires BelowBannerArea above it');
  return insets;
}

const styles = StyleSheet.create({ area: { flex: 1 } });
