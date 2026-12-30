// mobile/src/app/TabBar.tsx
//
// Step 25: "the tab bar is a custom tabBar render prop — the built-in one
// cannot do inset + radius + blur." A floating glass pill (radii.tabBar,
// touch.tabBar height), GlassButton.tsx's own blur/solid-fallback pattern
// but its own component rather than reused directly — GlassButton is a
// single pressable surface, this is a row of three with react-navigation's
// own active/inactive state driving which icon renders.
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { BlurView } from 'expo-blur';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { colors, radii, touch } from '../design';
import { tabBar as tabBarLayout } from '../design/layout';
import { blur, solidFallback } from '../design/elevation';
import { AppText } from '../design/components/AppText';
import { TabHomeFilledIcon, TabHomeIcon } from '../design/icons/tabHome';
import { TabProjectsFilledIcon, TabProjectsIcon } from '../design/icons/tabProjects';
import { TabProfileFilledIcon, TabProfileIcon } from '../design/icons/tabProfile';
import { AccountAvatarCircle } from '../design/profile/ProfileAvatar';
import { family } from '../design/type';
import { initialsFor } from '../domain/initials';
import { useAccountStore } from '../commerce/signIn';
import { useProfileStore } from '../state/profileStore';

/** Every tab's icon box. The glyphs draw at 20 inside it; the avatar fills
 *  a little more of it, because a circle reads smaller than the open house
 *  and folder outlines — but never more than the box, so it cannot push
 *  its label down. */
const ICON_SLOT = 24;
const ICON_SIZE = 20;
const AVATAR_SIZE = 22;
/** Two letters fit inside the ring with a hair to spare; one looks centred. */
const initialsSize = 9;

type TabIcon = React.ComponentType<{ size?: number; color?: string }>;

/** Outline while unselected, filled while selected — the one cue besides
 *  the tint for which tab you are on, and the same for all three. */
const ICONS: Record<string, { outline: TabIcon; filled: TabIcon }> = {
  Home: { outline: TabHomeIcon, filled: TabHomeFilledIcon },
  Projects: { outline: TabProjectsIcon, filled: TabProjectsFilledIcon },
};

/** Design/design_handoff_profile: "The Profile tab icon is the user's
 *  avatar: photo, initials, or a generic icon for guests." Drawn in the same
 *  outline language as Home and Projects, in the tab's own tint:
 *
 *    * guest: the person, outlined or (selected) filled, like any other
 *      tab glyph;
 *    * initials: an outlined circle with the letters in the tint, or
 *      (selected) a filled disc with the letters knocked out;
 *    * photo: the photo itself (a photo cannot be an outline), inside a
 *      tinted ring, so selected still reads as selected. */
function ProfileTabIcon({ color, selected }: { color: string; selected: boolean }) {
  const signedIn = useAccountStore((s) => s.userId !== null);
  const hasPhoto = useProfileStore((s) => Boolean(s.pendingAvatarUri ?? s.profile?.avatarUrl));
  const initials = useProfileStore((s) => initialsFor(s.profile?.name, s.profile?.email));

  const Person = selected ? TabProfileFilledIcon : TabProfileIcon;
  if (!signedIn) return <Person size={ICON_SIZE} color={color} />;
  if (hasPhoto) {
    return (
      <View style={[styles.avatarRing, { borderColor: color }]}>
        <AccountAvatarCircle size={AVATAR_SIZE - 3} />
      </View>
    );
  }
  if (!initials) return <Person size={ICON_SIZE} color={color} />;
  // Selected: a solid disc with the letters knocked out in the bar's own
  // paper colour, the filled counterpart of the outlined ring.
  return (
    <View style={[styles.avatarRing, { borderColor: color }, selected && { backgroundColor: color }]}>
      <AppText
        variant="tabLabel"
        color={selected ? colors.paper : color}
        numberOfLines={1}
        allowFontScaling={false}
        style={styles.initials}
      >
        {initials}
      </AppText>
    </View>
  );
}

export function TabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  return (
    // This is a full-width opaque footer, not only a floating pill: photo
    // grids must stop at its top edge instead of remaining visible through
    // the area around and beneath the navigation controls.
    <View
      style={[
        styles.wrap,
        { height: touch.tabBar + tabBarLayout.gap + insets.bottom, paddingBottom: tabBarLayout.gap + insets.bottom },
      ]}
      pointerEvents="box-none"
    >
      <View style={styles.bar} accessibilityRole="tablist">
        {/* The glass fill: blur, tint, and the solid safety net under both.
            `bar`'s own overflow:hidden clips the row's content, but a native
            BlurView doesn't reliably respect a PARENT's rounded clip on its
            own backdrop — it needs the radius on itself too, or its square
            corners show past `bar`'s rounded ones. */}
        <BlurView
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          intensity={blur.tabBar}
          tint="light"
          style={[StyleSheet.absoluteFill, styles.blurClip]}
        />
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[StyleSheet.absoluteFill, styles.tint]}
        />
        {state.routes.map((route, index) => {
          const isFocused = state.index === index;
          const glyphs = ICONS[route.name] ?? ICONS.Home;
          const Glyph = isFocused ? glyphs.filled : glyphs.outline;
          const tint = isFocused ? colors.ember : 'rgba(26,24,21,0.42)';
          const label = descriptors[route.key]?.options.title ?? route.name;

          const onPress = () => {
            const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (!isFocused && !event.defaultPrevented) {
              navigation.navigate(route.name);
            }
          };

          return (
            <Pressable
              key={route.key}
              style={styles.tab}
              onPress={onPress}
              // `tab`, not `button`: this is a three-way selection, and
              // "selected" is drawn only as an ember icon and label tint —
              // there is no other cue for which tab you are on.
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: isFocused }}
            >
              {/* One fixed slot for every icon — glyph or avatar — so all
                  three labels sit on the same baseline. */}
              <View style={styles.iconSlot}>
                {route.name === 'Profile' ? (
                  <ProfileTabIcon color={tint} selected={isFocused} />
                ) : (
                  <Glyph size={ICON_SIZE} color={tint} />
                )}
              </View>
              <AppText variant="tabLabel" color={tint}>
                {label}
              </AppText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'flex-end',
    backgroundColor: '#F5F2ED',
  },
  bar: {
    flexDirection: 'row',
    alignSelf: 'stretch',
    marginHorizontal: 16,
    height: touch.tabBar,
    borderRadius: radii.tabBar,
    overflow: 'hidden',
    // A safety-net background sitting under the blur+tint layers below, in
    // case BlurView renders nothing on a given platform — not a verified
    // Android fallback switch the way GlassButton.tsx's is (Step 9's own
    // note there: blur/boxShadow parity needs on-device verification).
    backgroundColor: solidFallback.tabBar,
  },
  blurClip: {
    borderRadius: radii.tabBar,
    overflow: 'hidden',
  },
  tint: {
    backgroundColor: colors.tabBar,
  },
  iconSlot: { width: ICON_SLOT, height: ICON_SLOT, alignItems: 'center', justifyContent: 'center' },
  initials: {
    fontFamily: family.sansSemi,
    fontWeight: '600',
    fontSize: initialsSize,
    lineHeight: initialsSize + 1,
    letterSpacing: 0.2,
  },
  avatarRing: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_SIZE / 2,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
});
