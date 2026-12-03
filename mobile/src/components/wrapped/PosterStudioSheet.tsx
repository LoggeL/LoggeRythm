import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { ExhibitId, WallId, WrappedExhibition } from '../../api/wrappedExhibitionTypes';
import { BACKGROUND_FAILURE_CODES, reportBackgroundFailure } from '../../diagnostics/backgroundFailure';
import type { AppLocale } from '../../localization';
import { tx } from '../../localization/wrappedExhibitionStrings';
import { opacity as themeOpacity, spacing } from '../../theme';
import {
  FORMAT_SIZE,
  dieFuenfStepOfRank,
  displayNumber,
  exhibitTitle,
  printableExhibits,
  type RenderOptions,
  type StoryFormat,
} from '../../wrapped/exhibitionModel';
import { renderExhibitFrames, sharePosters, type PosterRequest } from '../../wrapped/nativeExhibition';
import AppIcon from '../AppIcon';
import { AppText } from '../ui';

export const STUDIO_FORMATS: readonly StoryFormat[] = ['story', 'quadrat', 'hochformat'];
export const STUDIO_WALLS: readonly WallId[] = ['nacht', 'tag', 'pigment'];
export const STUDIO_TOGGLES = ['werkschild', 'zahlen', 'name', 'abstrakt'] as const;
export type StudioToggle = (typeof STUDIO_TOGGLES)[number];
/** Spoken explanation of the less obvious toggles (catalog keys). */
const TOGGLE_HINTS: Partial<Record<StudioToggle, string>> = {
  werkschild: 'chrome.option.werkschildHint',
  zahlen: 'chrome.option.zahlenHint',
};

export interface StudioSettings {
  exhibit: ExhibitId;
  format: StoryFormat;
  wall: WallId;
  werkschild: boolean;
  zahlen: boolean;
  name: boolean;
  abstrakt: boolean;
}

export const THUMB_WIDTH_PX = 270;
export const PREVIEW_WIDTH_PX = 720;

/**
 * Poster request for one exhibit: Die Fünf prints #2, never the guess board — the step index
 * depends on whether the chapter opens with the guess. Web prints the same (`fuenfPosterStep`).
 */
export function posterRequestFor(ex: WrappedExhibition, id: ExhibitId): PosterRequest {
  if (id !== 'die_fuenf') return { id };
  return { id, step: dieFuenfStepOfRank(ex, 2) };
}

export function studioRenderOptions(settings: StudioSettings, locale: AppLocale): RenderOptions {
  return {
    wall: settings.wall,
    werkschild: settings.werkschild,
    zahlen: settings.zahlen,
    name: settings.name,
    abstrakt: settings.abstrakt,
    locale,
    mode: 'poster',
    format: settings.format,
  };
}

export function formatPixelSize(format: StoryFormat, widthPx: number): { w: number; h: number } {
  const size = FORMAT_SIZE[format];
  return { w: widthPx, h: Math.round((widthPx * size.h) / size.w) };
}

type ImageState = { status: 'pending' } | { status: 'ready'; uri: string } | { status: 'error'; message: string };

export interface PosterStudioViewProps {
  locale: AppLocale;
  wall: { bg: string; ink: string; muted: string };
  topInset: number;
  bottomInset: number;
  exhibits: readonly { id: ExhibitId; number: number }[];
  settings: StudioSettings;
  thumbs: Readonly<Record<string, ImageState>>;
  preview: ImageState;
  previewSize: { width: number; height: number };
  sharing: boolean;
  error: string | null;
  onSelectExhibit: (id: ExhibitId) => void;
  onSelectFormat: (format: StoryFormat) => void;
  onSelectWall: (wall: WallId) => void;
  onToggle: (toggle: StudioToggle) => void;
  onShare: () => void;
  onShareCatalog: () => void;
  onClose: () => void;
}

function Choice({
  testID,
  label,
  selected,
  role,
  hint,
  ink,
  muted,
  bg,
  onPress,
}: {
  testID: string;
  label: string;
  selected: boolean;
  role: 'radio' | 'switch';
  hint?: string;
  ink: string;
  muted: string;
  bg: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole={role}
      accessibilityState={role === 'radio' ? { selected } : { checked: selected }}
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={onPress}
      style={({ pressed }) => [
        styles.choice,
        { borderColor: selected ? ink : muted },
        selected ? { backgroundColor: ink } : null,
        pressed ? styles.pressed : null,
      ]}
    >
      <AppText variant="label" style={{ color: selected ? bg : ink }}>
        {label}
      </AppText>
    </Pressable>
  );
}

/** Pure Druckstudio layout (§6.2 PosterStudioSheet). */
export function PosterStudioView({
  locale,
  wall,
  topInset,
  bottomInset,
  exhibits,
  settings,
  thumbs,
  preview,
  previewSize,
  sharing,
  error,
  onSelectExhibit,
  onSelectFormat,
  onSelectWall,
  onToggle,
  onShare,
  onShareCatalog,
  onClose,
}: PosterStudioViewProps) {
  const t = (key: string, values: Record<string, string | number> = {}) => tx(key, values, locale);
  const selected = exhibits.find((e) => e.id === settings.exhibit);
  if (selected === undefined) throw new Error(`Druckstudio: ${settings.exhibit} is not printable`);
  const thumbSize = formatPixelSize(settings.format, 90);
  const choice = { ink: wall.ink, muted: wall.muted, bg: wall.bg };
  return (
    <View testID="studio-root" style={[styles.root, { backgroundColor: wall.bg, paddingTop: topInset }]}>
      <View style={styles.header}>
        <AppText variant="title" style={{ color: wall.ink }} accessibilityRole="header">
          {t('chrome.studioTitle')}
        </AppText>
        <Pressable
          testID="studio-close"
          accessibilityRole="button"
          accessibilityLabel={t('chrome.close')}
          onPress={onClose}
          style={({ pressed }) => [styles.close, pressed ? styles.pressed : null]}
        >
          <AppIcon name="close" size={24} color={wall.ink} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: bottomInset + spacing.xl }]}>
        <View testID="studio-preview" style={[styles.preview, previewSize]}>
          {preview.status === 'ready' ? (
            <Image
              source={{ uri: preview.uri }}
              style={previewSize}
              accessibilityLabel={`${t('chrome.studioPreview')}: ${exhibitTitle(settings.exhibit, locale)}`}
            />
          ) : preview.status === 'pending' ? (
            <ActivityIndicator color={wall.muted} accessibilityLabel={t('chrome.loadingFrames')} />
          ) : (
            <AppText testID="studio-preview-error" variant="callout" style={{ color: wall.ink }} selectable>
              {t('chrome.renderFailed', { message: preview.message })}
            </AppText>
          )}
        </View>

        <AppText variant="micro" style={[styles.mono, { color: wall.muted }]}>
          {t('chrome.studioExhibit')}
        </AppText>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbRow}>
          {exhibits.map((exhibit) => {
            const thumb = thumbs[exhibit.id];
            const isSelected = exhibit.id === settings.exhibit;
            const label = `${String(exhibit.number).padStart(2, '0')} ${exhibitTitle(exhibit.id, locale)}`;
            return (
              <Pressable
                key={exhibit.id}
                testID={`studio-exhibit-${exhibit.id}`}
                accessibilityRole="radio"
                accessibilityState={{ selected: isSelected }}
                accessibilityLabel={label}
                onPress={() => onSelectExhibit(exhibit.id)}
                style={({ pressed }) => [styles.thumb, { borderColor: isSelected ? wall.ink : 'transparent' }, pressed ? styles.pressed : null]}
              >
                <View style={[styles.thumbImage, { width: thumbSize.w, height: thumbSize.h, borderColor: wall.muted }]}>
                  {thumb?.status === 'ready' ? (
                    <Image source={{ uri: thumb.uri }} style={{ width: thumbSize.w, height: thumbSize.h }} accessible={false} />
                  ) : thumb?.status === 'error' ? (
                    <View accessible accessibilityLabel={thumb.message}>
                      <AppIcon name="alert-circle-outline" size={20} color={wall.ink} />
                    </View>
                  ) : (
                    <ActivityIndicator size="small" color={wall.muted} accessible={false} />
                  )}
                </View>
                <AppText variant="micro" style={[styles.mono, { color: wall.ink }]} numberOfLines={1}>
                  {String(exhibit.number).padStart(2, '0')}
                </AppText>
              </Pressable>
            );
          })}
        </ScrollView>

        <AppText variant="micro" style={[styles.mono, { color: wall.muted }]}>
          {t('chrome.studioFormat')}
        </AppText>
        <View style={styles.choices} accessibilityRole="radiogroup">
          {STUDIO_FORMATS.map((format) => (
            <Choice
              key={format}
              testID={`studio-format-${format}`}
              label={t(`chrome.format.${format}`)}
              selected={settings.format === format}
              role="radio"
              {...choice}
              onPress={() => onSelectFormat(format)}
            />
          ))}
        </View>

        <AppText variant="micro" style={[styles.mono, { color: wall.muted }]}>
          {t('chrome.studioWall')}
        </AppText>
        <View style={styles.choices} accessibilityRole="radiogroup">
          {STUDIO_WALLS.map((id) => (
            <Choice
              key={id}
              testID={`studio-wall-${id}`}
              label={t(`chrome.wall.${id}`)}
              selected={settings.wall === id}
              role="radio"
              {...choice}
              onPress={() => onSelectWall(id)}
            />
          ))}
        </View>

        <AppText variant="micro" style={[styles.mono, { color: wall.muted }]}>
          {t('chrome.studioOptions')}
        </AppText>
        <View style={styles.choices}>
          {STUDIO_TOGGLES.map((toggle) => (
            <Choice
              key={toggle}
              testID={`studio-toggle-${toggle}`}
              label={t(`chrome.option.${toggle}`)}
              selected={settings[toggle]}
              role="switch"
              hint={TOGGLE_HINTS[toggle] === undefined ? undefined : t(TOGGLE_HINTS[toggle])}
              {...choice}
              onPress={() => onToggle(toggle)}
            />
          ))}
        </View>

        {error !== null ? (
          <AppText testID="studio-error" variant="callout" color="danger" selectable>
            {error}
          </AppText>
        ) : null}

        <View style={styles.shareRow}>
          <Pressable
            testID="studio-share"
            accessibilityRole="button"
            accessibilityLabel={t('chrome.studioShareOne', { nn: String(selected.number).padStart(2, '0') })}
            accessibilityState={{ busy: sharing, disabled: sharing }}
            disabled={sharing}
            onPress={onShare}
            style={({ pressed }) => [styles.primary, { backgroundColor: wall.ink }, pressed ? styles.pressed : null]}
          >
            <AppText variant="label" style={{ color: wall.bg }}>
              {sharing ? t('chrome.sharing') : t('chrome.share')}
            </AppText>
          </Pressable>
          <Pressable
            testID="studio-share-catalog"
            accessibilityRole="button"
            accessibilityLabel={t('chrome.shareCatalog')}
            accessibilityState={{ busy: sharing, disabled: sharing }}
            disabled={sharing}
            onPress={onShareCatalog}
            style={({ pressed }) => [styles.secondary, { borderColor: wall.muted }, pressed ? styles.pressed : null]}
          >
            <AppText variant="label" style={{ color: wall.ink }}>
              {t('chrome.shareCatalog')}
            </AppText>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

export interface PosterStudioSheetProps {
  visible: boolean;
  exhibition: WrappedExhibition;
  snapshotId: string;
  locale: AppLocale;
  onClose: () => void;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The Druckstudio: pick exhibit, format, wall and labels; share one poster or the catalog. */
export function PosterStudioSheet({ visible, exhibition, snapshotId, locale, onClose }: PosterStudioSheetProps) {
  return (
    <Modal visible={visible} animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      {visible ? <PosterStudioSession exhibition={exhibition} snapshotId={snapshotId} locale={locale} onClose={onClose} /> : null}
    </Modal>
  );
}

function PosterStudioSession({ exhibition, snapshotId, locale, onClose }: Omit<PosterStudioSheetProps, 'visible'>) {
  const insets = useSafeAreaInsets();
  const exhibits = useMemo(
    () =>
      // Fixed walk numbers (01–14), the same on the story plate and the poster file name.
      printableExhibits(exhibition).map((id) => ({ id, number: displayNumber(id) })),
    [exhibition],
  );
  // Defaults match the web Druckstudio (§7.4): the Finissage on the exhibition's own wall,
  // the Museumsschild off (only the small plate) until someone wants the full museum label.
  const [settings, setSettings] = useState<StudioSettings>(() => ({
    exhibit: 'finissage',
    format: 'story',
    wall: exhibition.palette.default_wall,
    werkschild: false,
    zahlen: true,
    name: true,
    abstrakt: false,
  }));
  const [thumbs, setThumbs] = useState<Record<string, ImageState>>({});
  const [preview, setPreview] = useState<ImageState>({ status: 'pending' });
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  const options = studioRenderOptions(settings, locale);
  const optionsKey = JSON.stringify(options);

  // Preview first (what the viewer looks at), then the thumbnails, serially on the native queue.
  useEffect(() => {
    const run = ++generation.current;
    const opts = studioRenderOptions(settings, locale);
    const previewPx = formatPixelSize(settings.format, PREVIEW_WIDTH_PX);
    setPreview({ status: 'pending' });
    const request = posterRequestFor(exhibition, settings.exhibit);
    void renderExhibitFrames({
      snapshotId,
      itemId: request.id,
      width: previewPx.w,
      height: previewPx.h,
      frameCount: 1,
      options: request.step === undefined ? opts : { ...opts, step: request.step },
    }).then(
      (result) => {
        if (run === generation.current) setPreview({ status: 'ready', uri: result.frames[0] });
      },
      (cause: unknown) => {
        reportBackgroundFailure(BACKGROUND_FAILURE_CODES.wrappedRender, `Hörjahr preview ${request.id}`, cause);
        if (run === generation.current) setPreview({ status: 'error', message: message(cause) });
      },
    );
  }, [exhibition, locale, settings, snapshotId]);

  useEffect(() => {
    let cancelled = false;
    const opts = JSON.parse(optionsKey) as RenderOptions;
    const thumbPx = formatPixelSize(opts.format, THUMB_WIDTH_PX);
    setThumbs({});
    void (async () => {
      for (const exhibit of exhibits) {
        if (cancelled) return;
        const request = posterRequestFor(exhibition, exhibit.id);
        try {
          const result = await renderExhibitFrames({
            snapshotId,
            itemId: request.id,
            width: thumbPx.w,
            height: thumbPx.h,
            frameCount: 1,
            options: request.step === undefined ? opts : { ...opts, step: request.step },
          });
          if (!cancelled) setThumbs((prev) => ({ ...prev, [exhibit.id]: { status: 'ready', uri: result.frames[0] } }));
        } catch (cause) {
          reportBackgroundFailure(BACKGROUND_FAILURE_CODES.wrappedRender, `Hörjahr thumbnail ${exhibit.id}`, cause);
          if (!cancelled) setThumbs((prev) => ({ ...prev, [exhibit.id]: { status: 'error', message: message(cause) } }));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [exhibition, exhibits, optionsKey, snapshotId]);

  const share = (ids: readonly ExhibitId[]) => {
    setSharing(true);
    setError(null);
    void sharePosters({
      snapshotId,
      posters: ids.map((id) => posterRequestFor(exhibition, id)),
      options: studioRenderOptions(settings, locale),
      shareText: tx('chrome.shareText', { year: exhibition.year, count: exhibits.length }, locale),
      chooserTitle: tx('chrome.shareChooser', {}, locale),
    }).then(
      () => setSharing(false),
      (cause: unknown) => {
        setSharing(false);
        setError(tx('chrome.shareFailed', { message: message(cause) }, locale));
      },
    );
  };

  const wall = exhibition.palette.walls[settings.wall];
  const previewPx = formatPixelSize(settings.format, PREVIEW_WIDTH_PX);
  const previewWidth = 240;
  return (
    <PosterStudioView
      locale={locale}
      wall={wall}
      topInset={insets.top}
      bottomInset={insets.bottom}
      exhibits={exhibits}
      settings={settings}
      thumbs={thumbs}
      preview={preview}
      previewSize={{ width: previewWidth, height: Math.round((previewWidth * previewPx.h) / previewPx.w) }}
      sharing={sharing}
      error={error}
      onSelectExhibit={(exhibit) => setSettings((prev) => ({ ...prev, exhibit }))}
      onSelectFormat={(format) => setSettings((prev) => ({ ...prev, format }))}
      onSelectWall={(id) => setSettings((prev) => ({ ...prev, wall: id }))}
      onToggle={(toggle) => setSettings((prev) => ({ ...prev, [toggle]: !prev[toggle] }))}
      onShare={() => share([settings.exhibit])}
      onShareCatalog={() => share(exhibits.map((e) => e.id))}
      onClose={onClose}
    />
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    minHeight: 56,
  },
  close: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    paddingHorizontal: spacing.lg,
    gap: spacing.sm,
  },
  preview: {
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  mono: {
    fontFamily: 'monospace',
    letterSpacing: 1.4,
    marginTop: spacing.xs,
  },
  thumbRow: {
    gap: spacing.xs,
  },
  thumb: {
    alignItems: 'center',
    gap: spacing.xxs,
    padding: 3,
    borderWidth: 2,
    minWidth: 48,
  },
  thumbImage: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  choices: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  choice: {
    minHeight: 48,
    paddingHorizontal: spacing.md,
    justifyContent: 'center',
    borderWidth: 1,
  },
  pressed: {
    opacity: themeOpacity.pressed,
  },
  shareRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  primary: {
    minHeight: 48,
    paddingHorizontal: spacing.xl,
    justifyContent: 'center',
  },
  secondary: {
    minHeight: 48,
    paddingHorizontal: spacing.xl,
    justifyContent: 'center',
    borderWidth: 1,
  },
});
