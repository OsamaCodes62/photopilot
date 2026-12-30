// mobile/src/screens/StyleDetailScreen.tsx
//
// Frame 6c of `Design/design_handoff_home_rn`. A style's hero, its name, its
// cost, and the one button that either sells Pro or spends credits.
//
// Pushed, not modal — §2: "the user came from a browse context and back
// should feel like back". That is also why it draws its own 32pt close
// circle rather than relying on a header: the stack has `headerShown: false`
// throughout (app/RootNavigator.tsx).
//
// The hero is absolutely positioned at `zIndex: 0` with everything else at
// 2, and its bottom fade reaches SOLID `colors.stage` rather than stopping
// at an opacity — the same rule design/components/PaywallPromoClip.tsx
// follows, and for the same reason: the copy under it has to read at full
// contrast.
//
// No hero masters exist yet, so design/components/PlaceholderImage.tsx draws
// the handoff's hatch instead. See domain/styleCatalog.ts.
//
// The CTA is `PrimaryButton`'s `gradient` (design/colors.ts's
// `gradients.ember`), not `paywallGradients.cta` as the handoff README's
// token table says. The handoff's own rendering is the authority where the
// two disagree, and it draws this button as
// `linear-gradient(180deg,#D4703E,#AE4A20)` — which IS `gradients.ember`'s
// first and last stop, not `cta`'s #D9682E/#BF4F1C. Using the existing
// component also keeps one gradient-button treatment in the app instead of
// a second inline one.
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { useNavigation, useRoute } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { colors, emberA, paywall, radii } from '../design';
import { shadow } from '../design/elevation';
import { AppText } from '../design/components/AppText';
import { PlaceholderImage } from '../design/components/PlaceholderImage';
import { Skeleton } from '../design/components/Skeleton';
import { PrimaryButton } from '../design/components/PrimaryButton';
import { ChevronBackIcon } from '../design/icons/chevronBack';
import { CloseIcon } from '../design/icons/close';
import { SparkleIcon } from '../design/icons/sparkle';
import { useEntitlementStore } from '../state/entitlementStore';
import { useStyleCatalogStore } from '../state/styleCatalogStore';
import { detailPages } from '../domain/styleCatalog';
import { useReduceMotionEnabled } from '../platform/reduceMotion';
import type { RootStackParamList } from '../app/routes';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type Props = NativeStackScreenProps<RootStackParamList, 'StyleDetail'>;

/** Design/design_handoff_template_upload_flow 1a supersedes the home
 *  handoff's "top: 0, height 580pt": the hero now starts BELOW the status
 *  bar (top = the safe-area inset, 54pt on its iPhone) and is 560pt tall,
 *  so the system clock and battery stay legible over a bright reference. */
const HERO_HEIGHT = 560;
/** The fade over the bottom of it. */
const HERO_FADE_HEIGHT = 300;
/** Lets the skeleton under the hero show through until the picture paints. */
const CLEAR = { backgroundColor: 'transparent' } as const;

export function StyleDetailScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<Nav>();
  const { params } = useRoute<Props['route']>();
  const style = useStyleCatalogStore((s) => s.styleById(params.styleId));
  const credits = useEntitlementStore((s) => s.credits);
  const subscribed = useEntitlementStore((s) => s.subscribed);
  // Opening a template puts its large pictures first in the download queue
  // (the hero shows its link meanwhile); a no-op once they are files.
  useEffect(() => {
    void useStyleCatalogStore.getState().ensureReference(params.styleId);
  }, [params.styleId]);
  // Above the `!style` guard below: hooks cannot run conditionally.
  const { width: windowWidth } = useWindowDimensions();
  const [page, setPage] = useState(0);
  // Shown once, on arrival, and dismissed by the thing it is teaching: the
  // first swipe hides it immediately, so it never explains what the user is
  // already doing. `useRef` rather than state — this is an animation value,
  // and re-rendering the hero on every frame of a fade would be absurd.
  const hintOpacity = useRef(new Animated.Value(0)).current;
  const nudge = useRef(new Animated.Value(0)).current;
  // The pager's horizontal offset, driving the picture strip underneath it.
  const scrollX = useRef(new Animated.Value(0)).current;
  // Where the copy starts, in the foreground's coordinates (which begin at
  // the screen's top). Null until the first layout pass.
  const [copyTop, setCopyTop] = useState<number | null>(null);
  const multiPage = style ? detailPages(style).length > 1 : false;

  const reduceMotion = useReduceMotionEnabled();

  useEffect(() => {
    if (!multiPage) return;
    Animated.timing(hintOpacity, { toValue: 1, duration: 220, useNativeDriver: true }).start();

    // A short travel, repeated — the point is to read as "this moves", not to
    // animate a hand across the screen. Skipped entirely under Reduce Motion,
    // where the arrow still says which way without moving.
    const loop = reduceMotion
      ? null
      : Animated.loop(
          Animated.sequence([
            Animated.timing(nudge, { toValue: -5, duration: 620, useNativeDriver: true }),
            Animated.timing(nudge, { toValue: 0, duration: 620, useNativeDriver: true }),
            Animated.delay(360),
          ])
        );
    loop?.start();

    const timer = setTimeout(() => {
      Animated.timing(hintOpacity, { toValue: 0, duration: 260, useNativeDriver: true }).start(() =>
        loop?.stop()
      );
    }, 7200);
    return () => {
      clearTimeout(timer);
      loop?.stop();
    };
  }, [multiPage, hintOpacity, nudge, reduceMotion]);

  // A style id that is no longer in the catalogue — a remote config that
  // dropped it while this screen was on the back stack. Going back is the
  // only honest thing to do; rendering an empty hero is not.
  if (!style) {
    return (
      <View style={styles.screen}>
        <View style={[styles.header, { marginTop: insets.top + 6 }]}>
          <CloseButton onPress={() => navigation.goBack()} />
        </View>
        <View style={styles.missing}>
          <AppText variant="secondary" color={colors.boneSecondary}>
            This style is no longer available.
          </AppText>
        </View>
      </View>
    );
  }

  // Most styles have exactly one page, and then nothing below renders. When
  // a page is a VARIANT, everything under the hero — name, description,
  // cost, and which template "Use this style" opens — follows the page on
  // screen; an example page leaves them on the style itself.
  const pages = detailPages(style);
  const current = pages[page]?.style ?? style;

  // The swipe layer ends a little above the title. Until the copy has been
  // measured, the image area above the fade is a safe guess on any height.
  const swipeHeight = Math.max(
    0,
    Math.min(HERO_HEIGHT, copyTop == null ? HERO_HEIGHT - HERO_FADE_HEIGHT : copyTop - insets.top - 12)
  );

  const locked = current.pro && !subscribed;
  const affordable = credits >= current.creditCost;

  return (
    <View style={styles.screen}>
      {/* The picture only — it never takes a touch, and it sits UNDER the
          copy. See styles.hero and styles.swipeLayer for why the pager is a
          separate, transparent layer rather than this one raised. */}
      <View style={[styles.hero, { top: insets.top }]} pointerEvents="none">
        {/* Under the picture: shows while it has no file (or no link) yet,
            and while an image is still painting — never a spinner. */}
        <Skeleton tone="dark" />
        {pages.length > 1 ? (
          <Animated.View
            style={[
              styles.heroStrip,
              { width: windowWidth * pages.length, transform: [{ translateX: Animated.multiply(scrollX, -1) }] },
            ]}
          >
            {pages.map(({ uri }) => (
              <View key={uri} style={{ width: windowWidth, height: HERO_HEIGHT }}>
                <PlaceholderImage uri={uri} tone="dark" style={CLEAR} />
              </View>
            ))}
          </Animated.View>
        ) : style.heroUri ? (
          <PlaceholderImage uri={style.heroUri} tone="dark" style={CLEAR} />
        ) : null}
        <LinearGradient
          // Must reach solid — see this file's header.
          colors={['rgba(16,15,14,0)', 'rgba(16,15,14,0.72)', colors.stage]}
          locations={[0, 0.52, 1]}
          style={styles.heroFade}
          pointerEvents="none"
        />
        {pages.length > 1 ? (
          <Animated.View style={[styles.hint, { opacity: hintOpacity }]} pointerEvents="none">
            {/* The blur is still here, but it is now UNDER a near-opaque
                ember rather than a half-transparent one. At 0.62 the dark
                blur showed through and dragged the brand orange towards
                brown — dull exactly where the pill's whole job is to catch
                the eye. The blur now only softens the edge against whatever
                photograph it lands on. Android gets the fill alone — see
                GlassButton for the same fallback. */}
            {Platform.OS === 'ios' ? (
              <BlurView intensity={16} tint="light" style={StyleSheet.absoluteFill} />
            ) : null}
            <View style={[StyleSheet.absoluteFill, styles.hintTint]} />
            {/* Only the CHEVRON moves, never the pill: the pill is pinned
                near the right edge, and nudging the whole thing would walk it
                off the page. The arrow points left because that is the way
                the finger travels, not the way the next image lies. */}
            <Animated.View style={{ transform: [{ translateX: nudge }] }}>
              <ChevronBackIcon size={11} color={colors.bone} />
            </Animated.View>
            <AppText variant="label" color={colors.bone}>
              Swipe
            </AppText>
          </Animated.View>
        ) : null}
      </View>

      {/* Transparent, so it can sit above the copy's ScrollView (a pager
          behind it would never receive a drag) without hiding anything. It
          stops short of the title so a vertical drag there still scrolls. */}
      {pages.length > 1 ? (
        <Animated.ScrollView
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          scrollEventThrottle={16}
          onScroll={Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
            useNativeDriver: true,
          })}
          onScrollBeginDrag={() =>
            Animated.timing(hintOpacity, { toValue: 0, duration: 160, useNativeDriver: true }).start()
          }
          onMomentumScrollEnd={(e) =>
            setPage(Math.round(e.nativeEvent.contentOffset.x / Math.max(windowWidth, 1)))
          }
          style={[styles.swipeLayer, { top: insets.top, height: swipeHeight }]}
          accessibilityLabel={`Example ${page + 1} of ${pages.length}`}
        >
          {pages.map(({ uri }) => (
            <View key={uri} style={{ width: windowWidth, height: swipeHeight }} />
          ))}
        </Animated.ScrollView>
      ) : null}

      <View style={[styles.headerLayer, { top: insets.top + 6 }]} pointerEvents="box-none">
        <View style={styles.header}>
          <CloseButton onPress={() => navigation.goBack()} />
          {locked ? (
            <View style={styles.proPill}>
              <AppText variant="pwQuota" color={paywall.accentLight}>
                PRO
              </AppText>
            </View>
          ) : null}
        </View>
      </View>

      <ScrollView
        style={styles.foreground}
        contentContainerStyle={[styles.scroll, { paddingTop: insets.top + 6 }]}
        showsVerticalScrollIndicator={false}
      >
        {/* The hero fills the space above the copy — an empty flexing
            spacer, not a fixed offset, so the copy sits on the fade at
            every screen height rather than only at 852pt. */}
        <View style={styles.heroSpacer} />

        <View style={styles.copy} onLayout={(e) => setCopyTop(e.nativeEvent.layout.y)}>
          {/* In the copy, directly above the title, rather than pinned to the
              hero's bottom edge: where the copy lands depends on screen
              height, and a bar row pinned to the hero sat ON the title. */}
          {pages.length > 1 ? (
            <View style={styles.dots}>
              {pages.map(({ uri }, i) => (
                <View key={uri} style={[styles.dot, i === page ? styles.dotOn : null]} />
              ))}
            </View>
          ) : null}
          <AppText variant="screenTitle" color={colors.bone} accessibilityRole="header">
            {current.name}
          </AppText>
          <AppText variant="secondary" color={colors.boneSecondary} style={styles.description}>
            {current.description}
          </AppText>
          <View style={styles.meta}>
            <View style={styles.metaItem}>
              <SparkleIcon size={11} />
              <AppText variant="sectionLabel" color={colors.boneSecondary}>
                {`${current.creditCost} CREDITS`}
              </AppText>
            </View>
            <View style={styles.metaDivider} />
            <AppText variant="sectionLabel" color={colors.boneSecondary}>
              {current.template?.referenceIsPhoto ? 'NO PHOTO NEEDED' : current.template?.referenceRole === 'couple' ? '2 PHOTOS' : '1 PHOTO'}
            </AppText>
          </View>
        </View>
      </ScrollView>

      <View style={[styles.action, { paddingBottom: Math.max(insets.bottom, 20) + 14 }]}>
        <PrimaryButton
          label={locked ? 'Unlock with Pro' : 'Use this style'}
          surface="home"
          gradient
          accessibilityHint={
            locked
              ? 'Opens PhotoPilot Pro plans and pricing'
              : 'Add a photo to apply this style to'
          }
          onPress={() => {
            if (locked) {
              navigation.navigate('Paywall');
              return;
            }
            // Design/design_handoff_template_upload_flow 1a: push the
            // template upload screen rather than the import sheet -> editor.
            // Credits are still spent on generate, not here.
            navigation.navigate('TemplateUpload', { styleId: current.id });
          }}
        />
        {/* Only under "Unlock with Pro": it is the alternative to buying,
            and there is nothing to offer an alternative to once the button
            already says "Use this style". "Omit this line entirely when the
            balance is below the cost" — a credits path the user cannot take
            is worse than no credits path. */}
        {locked && affordable ? (
          <AppText variant="fine" color={colors.bonePlaceholder} style={styles.creditsLine}>
            {`Or use ${current.creditCost} of your ${credits} credits`}
          </AppText>
        ) : null}
      </View>
    </View>
  );
}

function CloseButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Close"
      accessibilityHint="Returns to the style gallery"
      hitSlop={10}
      onPress={onPress}
      style={styles.close}
    >
      <CloseIcon size={13} color={paywall.closeGlyph} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.stage },
  /** zIndex 0 — UNDER `foreground`. The copy sits on this hero's fade, and
   *  where it lands depends on screen height; on an 852pt screen the title
   *  starts inside the hero's bottom 30pt. With the hero on top, the fade's
   *  solid stop painted straight over the top half of the title. */
  hero: { position: 'absolute', left: 0, right: 0, height: HERO_HEIGHT, zIndex: 0, overflow: 'hidden' },
  heroStrip: { flexDirection: 'row', height: HERO_HEIGHT },
  heroFade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: HERO_FADE_HEIGHT },
  foreground: { flex: 1, zIndex: 2 },
  scroll: { flexGrow: 1 },
  /** zIndex 3 — ABOVE `foreground`. A pager behind the ScrollView never
   *  receives a drag: touch dispatch picks the topmost view at the point,
   *  and an empty region of a ScrollView still belongs to the ScrollView.
   *  It draws nothing — the pictures are in `hero`, moved by its offset. */
  swipeLayer: { position: 'absolute', left: 0, right: 0, zIndex: 3 },
  /** Above the hero pager (zIndex 3), because the pager covers the whole
   *  hero and the close button lives in that same space. */
  headerLayer: { position: 'absolute', left: 0, right: 0, zIndex: 4 },
  /** Up on the image's right shoulder, not down by the bars: it is pointing
   *  AT the gesture, and a hint sitting on top of the indicator it explains
   *  reads as a caption for the indicator rather than an instruction. `top`
   *  is measured inside the hero layer, so it moves with the hero. */
  hint: {
    position: 'absolute',
    top: 248,
    right: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: radii.pill,
    overflow: 'hidden',
    boxShadow: shadow.emberButton,
  },
  hintTint: { backgroundColor: emberA(0.96) },
  dots: { flexDirection: 'row', gap: 6, paddingBottom: 6 },
  /** Bars, not dots: at this size a bar reads as "page 2 of 2" where a dot
   *  reads as decoration, and it gives the ember enough area to register as
   *  the brand colour rather than a stray orange speck. */
  dot: { width: 18, height: 3, borderRadius: 2, backgroundColor: 'rgba(247,244,239,0.28)' },
  dotOn: { backgroundColor: colors.ember },
  header: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
  },
  close: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    backgroundColor: colors.paywallClose,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  proPill: {
    height: 28,
    paddingHorizontal: 11,
    borderRadius: radii.pill,
    backgroundColor: paywall.quotaFill,
    borderWidth: 1,
    borderColor: paywall.quotaBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroSpacer: { flexGrow: 1, minHeight: 180 },
  copy: { paddingHorizontal: 22, gap: 10 },
  description: { maxWidth: 312 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingTop: 4 },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  metaDivider: { width: 1, height: 12, backgroundColor: colors.hairlineDark },
  action: { zIndex: 2, paddingTop: 20, paddingHorizontal: 22, gap: 12 },
  creditsLine: { textAlign: 'center' },
  missing: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 22 },
});
