import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { blendPalette, colors, radii, typography } from '../../theme';
import AppIcon from '../AppIcon';
import { Artwork } from './Artwork';

/** One person on a blend cover. `avatar_url` must already be absolute (resolved). */
export interface BlendCoverMember {
  id: number;
  display_name: string | null;
  avatar_url: string | null;
}

export interface BlendCoverProps {
  /** [owner, partner] in that order; [owner] alone once the partner has left. */
  members: readonly BlendCoverMember[];
  /** Edge length in dp (use layout.artwork.*). */
  size: number;
  /** Corner radius token, same default as Artwork (sm below 64dp, card above). */
  radius?: keyof typeof radii;
  /** Only set when the cover itself conveys information; decorative by default. */
  accessibilityLabel?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

/** Member hues: the theme's Blend palette (see `blendPalette` in theme.ts). */
export const BLEND_HUES = blendPalette;

/** Below this edge the cover drops the badge, sheen and glow layers. */
export const BLEND_COMPACT_BELOW = 64;

const BADGE_ICON = 'creation' as const;
const BASE = colors.backgroundElevated;

/** 32-bit integer mix so neighbouring user ids land on unrelated hues. */
function mixId(id: number): number {
  let h = Math.imul(id ^ (id >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return (h ^ (h >>> 16)) >>> 0;
}

export function blendHueIndex(id: number): number {
  if (!Number.isInteger(id)) {
    throw new Error(`BlendCover member id must be an integer, got ${String(id)}`);
  }
  return mixId(id) % BLEND_HUES.length;
}

/** One hue per member; two members that collide get the opposite hue for the partner. */
export function blendHues(members: readonly BlendCoverMember[]): string[] {
  const indices = members.map((member) => blendHueIndex(member.id));
  if (indices.length === 2 && indices[0] === indices[1]) {
    indices[1] = (indices[1] + BLEND_HUES.length / 2) % BLEND_HUES.length;
  }
  return indices.map((index) => BLEND_HUES[index]);
}

/** "Jana Doe" -> "JD", "logge" -> "L"; null when there is no name to show. */
export function blendInitials(name: string | null): string | null {
  const words = (name ?? '').trim().split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return null;
  const first = Array.from(words[0])[0];
  const last = words.length > 1 ? Array.from(words[words.length - 1])[0] : '';
  return `${first}${last}`.toLocaleUpperCase();
}

function half(value: number): number {
  return Math.round(value * 2) / 2;
}

/** Smallest initials size: the smallest type token, so initials stay readable. */
const MIN_INITIALS_SIZE = typography.micro.fontSize;
/** Clearance between an avatar's outer ring and the tile edge on compact covers. */
const COMPACT_EDGE_CLEARANCE = 2;

/**
 * Initials text and size for a photo of `photo` dp: two letters only while
 * they render at least at the smallest type size, otherwise the first letter
 * (clamped to that size). Weight and tracking follow the display type style.
 */
export function blendInitialsStyle(
  initials: string,
  photo: number,
): { text: string; fontSize: number; lineHeight: number; letterSpacing: number } {
  const twoLetterSize = Math.round(photo * 0.36);
  const letters = Array.from(initials);
  const text = letters.length > 1 && twoLetterSize >= MIN_INITIALS_SIZE
    ? letters.slice(0, 2).join('')
    : letters[0];
  const fontSize = text.length > 1
    ? twoLetterSize
    : Math.max(MIN_INITIALS_SIZE, Math.round(photo * 0.44));
  const scale = fontSize / typography.display.fontSize;
  return {
    text,
    fontSize,
    lineHeight: Math.round(typography.display.lineHeight * scale),
    letterSpacing: typography.display.letterSpacing * scale,
  };
}

interface AvatarSlot {
  member: BlendCoverMember;
  hue: string;
  /** Centre of the avatar in tile coordinates. */
  cx: number;
  cy: number;
}

interface Geometry {
  /** Photo diameter. */
  photo: number;
  /** Member-hue ring width. */
  ring: number;
  /** Background-coloured separation ring width. */
  gap: number;
  outer: number;
}

function geometry(size: number, count: number, compact: boolean): Geometry {
  const photo = Math.round(size * (count === 1 ? (compact ? 0.62 : 0.56) : compact ? 0.52 : 0.46));
  const ring = compact ? 1.5 : Math.max(1.5, half(size * 0.0125));
  const gap = compact ? 1.5 : Math.max(2, half(size * 0.017));
  return { photo, ring, gap, outer: photo + 2 * (ring + gap) };
}

/** `#rrggbb` plus an alpha in 0..1 as `#rrggbbaa`. */
export function hexWithAlpha(hex: string, alpha: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) {
    throw new Error(`BlendCover hue must be a #rrggbb colour, got ${hex}`);
  }
  if (!(alpha >= 0 && alpha <= 1)) {
    throw new Error(`BlendCover glow alpha must be within 0..1, got ${String(alpha)}`);
  }
  return `${hex}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`;
}

/**
 * The tile's light: two soft radial gradients, the owner's hue from the
 * upper-left corner and the partner's from the lower-right, meeting in the
 * middle. Real gradients instead of stacked circles, so there are no bands.
 */
export function blendGlowGradient(first: string, second: string, secondStrength: number): string {
  const corner = (at: string, hue: string, strength: number) =>
    `radial-gradient(circle at ${at}, ${hexWithAlpha(hue, 0.55 * strength)} 0%, `
    + `${hexWithAlpha(hue, 0.22 * strength)} 38%, ${hexWithAlpha(hue, 0)} 72%)`;
  return `${corner('8% 8%', first, 1)}, ${corner('92% 92%', second, secondStrength)}`;
}

function MemberAvatar({
  slot,
  geo,
  testID,
}: {
  slot: AvatarSlot;
  geo: Geometry;
  testID: string | undefined;
}) {
  const { member, hue } = slot;
  const initialsName = member.avatar_url === null ? blendInitials(member.display_name) : null;
  const initials = initialsName === null ? null : blendInitialsStyle(initialsName, geo.photo);
  return (
    <View
      testID={testID}
      style={[
        styles.absolute,
        styles.separation,
        {
          left: slot.cx - geo.outer / 2,
          top: slot.cy - geo.outer / 2,
          width: geo.outer,
          height: geo.outer,
          padding: geo.gap,
        },
      ]}
    >
      <View style={[styles.hueRing, { padding: geo.ring, backgroundColor: hue }]}>
        {member.avatar_url !== null ? (
          <Artwork
            uri={member.avatar_url}
            size={geo.photo}
            shape="round"
            icon="account"
            testID={testID ? `${testID}-avatar` : undefined}
          />
        ) : (
          <View
            testID={testID ? `${testID}-initials` : undefined}
            style={[
              styles.initials,
              { width: geo.photo, height: geo.photo, backgroundColor: hue },
            ]}
          >
            {initials !== null ? (
              <Text
                allowFontScaling={false}
                numberOfLines={1}
                style={[
                  styles.initialsText,
                  {
                    fontSize: initials.fontSize,
                    lineHeight: initials.lineHeight,
                    letterSpacing: initials.letterSpacing,
                  },
                ]}
              >
                {initials.text}
              </Text>
            ) : (
              <AppIcon name="account" color={colors.onAccent} size={Math.round(geo.photo * 0.5)} />
            )}
          </View>
        )}
      </View>
    </View>
  );
}

function Badge({ cx, cy, size, testID }: { cx: number; cy: number; size: number; testID?: string }) {
  const gap = Math.max(2, half(size * 0.11));
  const outer = size + 2 * gap;
  return (
    <View
      testID={testID}
      style={[
        styles.absolute,
        styles.separation,
        { left: cx - outer / 2, top: cy - outer / 2, width: outer, height: outer, padding: gap },
      ]}
    >
      <View style={styles.badgeDisc}>
        <AppIcon name={BADGE_ICON} color={colors.onAccent} size={Math.round(size * 0.58)} />
      </View>
    </View>
  );
}

/**
 * The cover of a Blend playlist, built from its members' profile pictures:
 * an ink tile lit from opposite corners by each member's hue, the two
 * avatars overlapping on the diagonal (owner upper-left, partner lower-right)
 * with a hue ring and a background-coloured cut-out ring, and a lime merge
 * badge clasped where the two circles meet. Below 64dp only the glow and the
 * avatars remain. Avatars without a photo show initials on their hue.
 */
export function BlendCover({
  members,
  size,
  radius,
  accessibilityLabel,
  testID,
  style,
}: BlendCoverProps) {
  if (members.length === 0 || members.length > 2) {
    throw new Error(`BlendCover needs one or two members, got ${members.length}`);
  }
  if (!Number.isFinite(size) || size <= 0) {
    throw new Error(`BlendCover size must be a positive number, got ${String(size)}`);
  }
  const compact = size < BLEND_COMPACT_BELOW;
  const borderRadius = radii[radius ?? (compact ? 'sm' : 'card')];
  const hues = blendHues(members);
  const duo = members.length === 2;
  const geo = geometry(size, members.length, compact);
  // Compact covers keep a fixed clearance between the outer ring and the tile
  // edge so the hue ring never runs into the outline at 40-56dp.
  const near = compact
    ? Math.max(size * 0.34, geo.outer / 2 + COMPACT_EDGE_CLEARANCE)
    : size * 0.355;
  const far = size - near;
  const slots: AvatarSlot[] = duo
    ? [
        { member: members[0], hue: hues[0], cx: near, cy: near },
        { member: members[1], hue: hues[1], cx: far, cy: far },
      ]
    : [{ member: members[0], hue: hues[0], cx: size / 2, cy: size / 2 }];
  const secondHue = duo ? hues[1] : hues[0];

  let badge: { cx: number; cy: number; size: number } | null = null;
  if (!compact) {
    const badgeSize = Math.max(18, Math.round(size * 0.19));
    const radiusOuter = geo.outer / 2;
    if (duo) {
      // Upper-right point where the two outer rings cross.
      const halfDistance = ((far - near) * Math.SQRT2) / 2;
      const along = Math.sqrt(Math.max(0, radiusOuter ** 2 - halfDistance ** 2)) / Math.SQRT2;
      badge = { cx: size / 2 + along, cy: size / 2 - along, size: badgeSize };
    } else {
      const along = radiusOuter / Math.SQRT2;
      badge = { cx: size / 2 + along, cy: size / 2 + along, size: badgeSize };
    }
  }

  const labelled = accessibilityLabel !== undefined;
  return (
    <View
      testID={testID}
      accessible={labelled}
      accessibilityRole={labelled ? 'image' : undefined}
      accessibilityLabel={accessibilityLabel}
      importantForAccessibility={labelled ? 'yes' : 'no-hide-descendants'}
      style={[styles.tile, { width: size, height: size, borderRadius }, style]}
    >
      <View
        testID={testID ? `${testID}-glow` : undefined}
        style={[
          styles.fill,
          { experimental_backgroundImage: blendGlowGradient(hues[0], secondHue, duo ? 1 : 0.6) },
        ]}
      />
      {compact ? null : (
        <View
          testID={testID ? `${testID}-sheen` : undefined}
          style={[
            styles.absolute,
            styles.sheen,
            {
              left: size / 2 - size * 0.8,
              top: size / 2 - size * 0.08,
              width: size * 1.6,
              height: size * 0.16,
            },
          ]}
        />
      )}
      {slots.map((slot, index) => (
        <MemberAvatar
          key={slot.member.id}
          slot={slot}
          geo={geo}
          testID={testID ? `${testID}-member-${index}` : undefined}
        />
      ))}
      {badge === null ? null : (
        <Badge
          cx={badge.cx}
          cy={badge.cy}
          size={badge.size}
          testID={testID ? `${testID}-badge` : undefined}
        />
      )}
      <View pointerEvents="none" style={[styles.absolute, styles.outline, { borderRadius }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    overflow: 'hidden',
    backgroundColor: BASE,
  },
  absolute: { position: 'absolute' },
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  sheen: {
    backgroundColor: colors.textPrimary,
    opacity: 0.05,
    transform: [{ rotate: '45deg' }],
  },
  separation: {
    borderRadius: radii.pill,
    backgroundColor: BASE,
  },
  hueRing: {
    flex: 1,
    borderRadius: radii.pill,
    overflow: 'hidden',
  },
  initials: {
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initialsText: {
    ...typography.display,
    color: colors.onAccent,
    textAlign: 'center',
  },
  badgeDisc: {
    flex: 1,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accent,
  },
  outline: {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
});
