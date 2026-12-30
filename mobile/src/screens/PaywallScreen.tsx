// mobile/src/screens/PaywallScreen.tsx
//
// Built to Design/design_handoff_paywall_rn, layout **5a** (plan list): a
// full-bleed promo clip behind the header and headline, then all four plans
// with NO scroll view, then a fixed CTA + legal block.
//
// Two structural things carry the layout, and both come straight from the
// handoff:
//
//  * The clip is absolutely positioned and occupies no layout space, so the
//    four rows and the CTA are not competing with it for height.
//  * Plan rows must NOT be clipped — their badges sit at `top: -9`. The rows
//    and their container therefore get `overflow: 'visible'` explicitly and
//    the container is padded 12pt at the top to make room.
//
// Colours come from `paywall` / `paywallGradients` in design/colors.ts, which
// is that handoff's own palette, deliberately scoped to this screen — see the
// note there.
//
// Sign-in is NOT a step on this screen: prices load for an anonymous device
// (`storeOffers`), and `buyOffer` signs in at the moment of purchase.
import React, { useEffect, useMemo, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { colors, paywall, paywallGradients } from '../design/colors';
import { inset } from '../design/layout';
import { AppText } from '../design/components/AppText';
import { PaywallPromoClip } from '../design/components/PaywallPromoClip';
import { CloseIcon } from '../design/icons/close';
import { SparkleIcon } from '../design/icons/sparkle';
import {
  buyOffer,
  cachedOffers,
  cachedPlanId,
  currentPlanId,
  openSubscriptionSettings,
  planChange,
  restoreStorePurchases,
  storeOffers,
} from '../commerce/purchases';
import type { StoreOffer } from '../commerce/purchases';
import { isSignInCancelled } from '../commerce/signIn';
import { useEntitlementStore } from '../state/entitlementStore';
import type { RootStackParamList } from '../app/routes';
import { closeCommercialModal } from '../app/closeCommercialModal';
import { EDIT_CREDIT_COST, PREVIEW_PRICES, PRO_TIERS, tierFor } from '../commerce/pricing';
import { creditsText } from '../commerce/rewards';

type Props = NativeStackScreenProps<RootStackParamList, 'Paywall'>;

const PRIVACY_URL = process.env.EXPO_PUBLIC_PRIVACY_URL;
const TERMS_URL = process.env.EXPO_PUBLIC_TERMS_URL;

/** The bundled promo clip: 1080 × 1180, 24 fps, muted H.264 MP4, a 12 s loop
 *  (docs/ASSET-SPECS.md). */
const CLIP_VIDEO: number = require('../../assets/video/paywall-promo.mp4');

/** Layout 5a's clip and fade heights, from the handoff: used until the plan
 *  rows have been laid out, then the clip follows them (below). */
const CLIP_HEIGHT = 430;
const CLIP_FADE_HEIGHT = 260;

/** With the clip a real video, the headline, plans and CTA sit at the BOTTOM
 *  of the screen and the clip runs down to the first plan row, so as much of
 *  the video shows as the content allows. The fade starts above the headline
 *  (so the text sits on darkened video) and is solid by the rows. */
const CLIP_PAST_PLANS_TOP = 24;
const CLIP_FADE_OVER_TEXT = 230;

/** Weeks in a month / quarter / year, for the per-week equivalents the
 *  handoff shows on every plan except weekly. */
const WEEKS = {
  weekly: 1,
  monthly: 52 / 12,
  quarterly: 13,
  yearly: 52,
} as const;

/** Badges, per the handoff's plan table. */
const BADGES: Record<string, string> = {
  monthly: 'POPULAR',
  yearly: 'BEST VALUE',
};

const RECOMMENDED = 'yearly';

/** How long the plans may stay in their loading state before the screen
 *  settles for what it has. */
const LOAD_GIVE_UP_MS = 6000;

/** Where the selection lands when the plan held is the recommended one. */
const RECOMMENDED_OTHER = (held: string) => (held === RECOMMENDED ? 'monthly' : RECOMMENDED);

/** "$1.15 / week" under a plan's price — the figure that makes a longer
 *  commitment legible next to a bigger headline number.
 *
 *  Computed from the store's NUMERIC price and currency (RevenueCat's
 *  `product.price` / `currencyCode`), never by parsing the localised price
 *  string, which is not safely parseable. Returns null when either is
 *  missing, so a partial offer shows no line rather than a wrong one. */
function perWeek(offer: StoreOffer | null, tierKey: keyof typeof WEEKS): string | null {
  if (!offer || tierKey === 'weekly') return null;
  const product = offer.package?.product as { price?: number; currencyCode?: string } | undefined;
  const price = product?.price;
  const currency = product?.currencyCode;
  if (typeof price !== 'number' || !Number.isFinite(price) || !currency) return null;
  try {
    const formatted = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
    }).format(price / WEEKS[tierKey]);
    return `${formatted} / week`;
  } catch {
    return null;
  }
}

export function PaywallScreen({ navigation }: Props) {
  const close = () => closeCommercialModal(navigation);
  const insets = useSafeAreaInsets();
  // Where the plan rows start (foreground coordinates, which share the
  // clip's top edge): the clip is sized to reach them.
  const [plansTop, setPlansTop] = useState<number | null>(null);
  // The clip stops decoding while another screen covers the paywall.
  const [focused, setFocused] = useState(true);
  useEffect(() => {
    const offFocus = navigation.addListener?.('focus', () => setFocused(true));
    const offBlur = navigation.addListener?.('blur', () => setFocused(false));
    return () => {
      offFocus?.();
      offBlur?.();
    };
  }, [navigation]);
  const credits = useEntitlementStore((s) => s.credits);
  const subscribed = useEntitlementStore((s) => s.subscribed);
  // Starts from what launch already fetched, so a warm open has no empty state.
  const [offers, setOffers] = useState<StoreOffer[]>(() => cachedOffers() ?? []);
  const [selectedKey, setSelectedKey] = useState<string>(RECOMMENDED);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  // The plan being paid for now, so a subscriber sees which row is theirs and
  // a tap on another row is a switch (upgrade now / downgrade at renewal),
  // not a second subscription.
  const [currentId, setCurrentId] = useState<string | null>(() => cachedPlanId() ?? null);
  // False until this open's own answers are in (unless the launch fetch had
  // already filled both): until then a price is a skeleton, not a dash that
  // reads as "no price" and then changes.
  const [loaded, setLoaded] = useState(
    () => cachedOffers() !== null && cachedPlanId() !== undefined,
  );

  useEffect(() => {
    let alive = true;
    // Offers load for an ANONYMOUS caller: `/v1/purchases/config` takes a
    // device token, not a user one, and RevenueCat prices offerings without a
    // login. The held plan is asked of the STORE for everyone, not only when
    // the backend says Pro: a store plan the backend has not (yet) credited,
    // such as a sandbox test purchase or a sync that failed, still blocks
    // buying a second one.
    const offersDone = storeOffers()
      .then((loadedOffers) => alive && setOffers(loadedOffers))
      .catch(() => undefined);
    const planDone = currentPlanId().then((id) => {
      if (!alive) return;
      setCurrentId(id);
      const tier = id ? tierFor(id) : undefined;
      if (tier) setSelectedKey((key) => (key === tier.key ? RECOMMENDED_OTHER(tier.key) : key));
    });
    Promise.all([offersDone, planDone]).then(() => alive && setLoaded(true));
    // A store that never answers must not leave the button on "Loading plans…".
    const giveUp = setTimeout(() => alive && setLoaded(true), LOAD_GIVE_UP_MS);
    return () => {
      alive = false;
      clearTimeout(giveUp);
    };
  }, [subscribed]);

  const plans = useMemo(() => offers.filter((o) => o.kind === 'pro'), [offers]);
  const selected = useMemo(
    () => plans.find((o) => o.id.includes(selectedKey)) ?? null,
    [plans, selectedKey],
  );
  const heldKey = currentId ? (tierFor(currentId)?.key ?? null) : null;
  const change = planChange(currentId, `photopilot_pro_${selectedKey}`);
  const holdsPlan = subscribed || currentId !== null;
  const onHeldPlan = holdsPlan && change === 'same';

  // Shown when the balance can't pay for a standard edit — as the real credit
  // number, not a converted edit count.
  const outOfCredits = credits < EDIT_CREDIT_COST.standard;

  function select(key: string) {
    if (key === selectedKey) return;
    setSelectedKey(key);
    Haptics.selectionAsync().catch(() => undefined);
  }

  const selectedTier = tierFor(`photopilot_pro_${selectedKey}`);
  const ctaLabel = !loaded
    ? 'Loading plans…'
    : onHeldPlan
      ? 'Current plan'
      : holdsPlan && selectedTier
        ? `Switch to ${selectedTier.label}`
        : 'Continue';

  async function onContinue() {
    if (busy) return;
    setBusy(true);
    setErrorMessage('');
    try {
      let held = currentId;
      if (subscribed && !held) {
        // Which plan is held could not be read. Buying blind would start a
        // second subscription beside it, so the store's own screen takes over.
        held = await currentPlanId();
        setCurrentId(held);
        if (!held) {
          await openSubscriptionSettings();
          return;
        }
      }
      let target = selected;
      if (!target) {
        // One retry of the LOAD — deliberately without signing in, because
        // reading a price never requires an account. `buyOffer` is what takes
        // an anonymous buyer through sign-in.
        const loaded = await storeOffers();
        setOffers(loaded);
        target = loaded.find((o) => o.id.includes(selectedKey)) ?? null;
        if (!target) {
          setErrorMessage('That plan is not available right now.');
          return;
        }
      }
      await buyOffer(target, held);
      close();
    } catch (error) {
      const cancelled =
        typeof error === 'object' &&
        error !== null &&
        'userCancelled' in error &&
        error.userCancelled === true;
      // Buying signs in first when anonymous, as one action — dismissing THAT
      // sheet is not a failed purchase, and gets the same silence a cancelled
      // purchase does.
      if (!cancelled && !isSignInCancelled(error)) {
        setErrorMessage('Purchase could not be confirmed. Try Restore.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function onRestore() {
    if (busy) return;
    setBusy(true);
    setErrorMessage('');
    try {
      await restoreStorePurchases();
    } catch {
      setErrorMessage('Restore is unavailable right now.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.screen}>
      <PaywallPromoClip
        video={CLIP_VIDEO}
        active={focused}
        height={plansTop === null ? CLIP_HEIGHT : plansTop + CLIP_PAST_PLANS_TOP}
        fadeHeight={plansTop === null ? CLIP_FADE_HEIGHT : CLIP_FADE_OVER_TEXT}
      />

      <View style={[styles.foreground, { paddingTop: inset.paywallTop }]}>
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            hitSlop={6}
            onPress={close}
            style={styles.close}
          >
            <CloseIcon size={13} color={paywall.closeGlyph} />
          </Pressable>
          {/* The handoff hides this when the user still has edits AND the
              paywall was opened from an upsell. We do not track an entry
              point, so it hides on the simpler half of that condition. */}
          {outOfCredits && !subscribed && (
            <View style={styles.quota}>
              <AppText
                variant="pwQuota"
                color={paywall.accentLight}
                accessibilityLabel={`${creditsText(credits)} left`}
              >
                {`${creditsText(credits)} left`.toUpperCase()}
              </AppText>
            </View>
          )}
        </View>

        <View style={styles.headlineOffset} />

        <View style={styles.headline}>
          <AppText variant="pwTitle" color={paywall.textPrimary} accessibilityRole="header">
            Unlock more creativity
          </AppText>
          {/* Only what a plan actually changes: every tier is a credit
              allowance, and a subscriber's exports skip the watermark
              (backend routers/exports.py). Same resolution either way, and
              no generation queue to jump — so neither is claimed. */}
          <AppText variant="pwSubtitle" color={paywall.textSubtitle}>
            More AI edits · exports without the watermark
          </AppText>
        </View>

        <View
          style={styles.plans}
          onLayout={(e) => setPlansTop(e.nativeEvent.layout.y)}
        >
          {PRO_TIERS.map((tier) => {
            const offer = plans.find((o) => o.id.includes(tier.key)) ?? null;
            const isSelected = tier.key === selectedKey;
            const price = offer?.price ?? PREVIEW_PRICES?.[tier.key] ?? null;
            const week = perWeek(offer, tier.key);
            const badge =
              tier.key === heldKey ? 'CURRENT' : holdsPlan ? undefined : BADGES[tier.key];
            const allowance = `${tier.credits.toLocaleString()} credits / ${tier.per}`;
            return (
              <Pressable
                key={tier.key}
                accessibilityRole="radio"
                accessibilityState={{ checked: isSelected }}
                accessibilityLabel={
                  price ? `${tier.label}, ${price}, ${allowance}` : `${tier.label}, ${allowance}`
                }
                onPress={() => select(tier.key)}
                style={[styles.row, isSelected ? styles.rowSelected : styles.rowIdle]}
              >
                <View style={[styles.radio, isSelected ? styles.radioOn : styles.radioOff]}>
                  {isSelected && <View style={styles.radioDot} />}
                </View>
                <View style={styles.rowLeft}>
                  <AppText
                    variant="pwPlanName"
                    color={isSelected ? paywall.textPrimary : paywall.textPlan}
                  >
                    {tier.label}
                  </AppText>
                  <AppText variant="pwCredits" color={paywall.textMeta}>
                    {allowance}
                  </AppText>
                </View>
                <View style={styles.rowRight}>
                  <AppText
                    variant="pwPrice"
                    color={isSelected ? paywall.textPrimary : paywall.textPlan}
                  >
                    {price ?? (loaded ? '—' : '')}
                  </AppText>
                  {price === null && !loaded ? <View style={styles.priceSkeleton} /> : null}
                  {week && (
                    <AppText variant="pwPerWeek" color={paywall.textMeta}>
                      {week}
                    </AppText>
                  )}
                </View>
                {badge && (
                  <View style={styles.badge}>
                    <AppText variant="pwBadge" color="#FFFFFF">
                      {badge}
                    </AppText>
                  </View>
                )}
              </Pressable>
            );
          })}
        </View>

        <View style={[styles.cta, { paddingBottom: Math.max(insets.bottom, 20) + 14 }]}>
          {errorMessage ? (
            <AppText
              variant="pwReassure"
              color={paywall.accentLight}
              accessibilityRole="alert"
              style={styles.error}
            >
              {errorMessage}
            </AppText>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={ctaLabel}
            accessibilityState={{ disabled: busy || onHeldPlan || !loaded }}
            accessibilityHint="Opens the store to confirm your purchase."
            disabled={busy || onHeldPlan || !loaded}
            onPress={onContinue}
            style={({ pressed }) => [styles.continue, pressed && styles.continuePressed]}
          >
            <LinearGradient
              colors={paywallGradients.cta}
              start={{ x: 0, y: 0 }}
              end={{ x: 0, y: 1 }}
              style={[StyleSheet.absoluteFill, styles.continueFill]}
            />
            <AppText variant="pwCta" color="#FFFFFF">
              {busy ? 'Please wait…' : ctaLabel}
            </AppText>
          </Pressable>
          <AppText variant="pwReassure" color={paywall.textMeta} style={styles.reassure}>
            {holdsPlan && change === 'upgrade'
              ? 'Starts now · unused time on your current plan is credited'
              : holdsPlan && change === 'downgrade'
                ? 'Starts when your current plan ends · nothing is lost'
                : 'Allowance resets each period · cancel anytime'}
          </AppText>
          <View style={styles.links}>
            <LinkButton label="Restore" onPress={onRestore} />
            {holdsPlan ? (
              <LinkButton
                label="Manage"
                onPress={() => openSubscriptionSettings().catch(() => undefined)}
              />
            ) : null}
            {TERMS_URL ? (
              <LinkButton
                label="Terms"
                onPress={() => Linking.openURL(TERMS_URL).catch(() => undefined)}
              />
            ) : null}
            {PRIVACY_URL ? (
              <LinkButton
                label="Privacy"
                onPress={() => Linking.openURL(PRIVACY_URL).catch(() => undefined)}
              />
            ) : null}
            <LinkButton label="Maybe later" onPress={close} />
          </View>
          {/* Design/design_handoff_home_rn §4, touch point 5 originally kept
              this below the legal links row and visually quiet "so it
              cannot outshout the plans." Product now wants the free path
              louder — ember + a sparkle instead of a muted fine-print
              link — while still secondary to Continue (no background
              pill, no competing button).

              This is also touch point 4. That one describes "the existing
              blocker" shown when Generate runs out of credits, keeping Pro
              as its primary action and gaining a secondary text action
              underneath — and in this app THIS SCREEN is that blocker:
              EditorScreen's `handleGenerate` navigates straight here when
              `canGenerate` is false, with no intermediate dialog. Primary
              action is Continue, secondary is this link. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Earn credits free"
            accessibilityHint="Opens your daily check-in and tasks"
            hitSlop={16}
            // Paywall and Earn Credits are the two sides of one commercial
            // loop — pushed, not replaced, so switching between their CTAs
            // gets the native modal-stacking transition.
            onPress={() => navigation.navigate('EarnCredits')}
            style={styles.earnLink}
          >
            <SparkleIcon size={13} color={colors.ember} />
            <AppText variant="rowSemi" color={colors.ember}>
              Earn credits free
            </AppText>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

/** 13pt legal link with the 44pt hit target the handoff requires — the text
 *  itself is far shorter than that, so the slop is doing the work. */
function LinkButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={16} onPress={onPress}>
      <AppText variant="pwLink" color={paywall.textLegal}>
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: paywall.bg },
  /** zIndex 2: every foreground block sits above the clip. */
  foreground: { flex: 1, zIndex: 2 },
  header: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
  },
  earnLink: {
    alignSelf: 'center',
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  close: {
    width: 32,
    height: 32,
    borderRadius: 999,
    backgroundColor: paywall.surface,
    borderWidth: 1,
    borderColor: paywall.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quota: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 999,
    backgroundColor: paywall.quotaFill,
    borderWidth: 1,
    borderColor: paywall.quotaBorder,
  },
  /** The handoff's 206pt gap between the header and the headline is a
   *  SPACER, so it is the thing that gives way when the screen is short.
   *  `flex: 1` lets it absorb the slack on a tall device up to that 206, and
   *  shrink toward 0 on a small one — which is what stops the plan rows from
   *  being pushed underneath the CTA. Giving `plans` the flex instead let its
   *  rows overflow, because a squeezed flex child does not shrink its
   *  content. */
  // Takes all the spare height, so the content block sits at the bottom and
  // the clip above it gets the room.
  headlineOffset: { flex: 1 },
  headline: { paddingTop: 6, paddingHorizontal: 20, paddingBottom: 14, gap: 6 },
  plans: {
    // Sized by its four rows, never flexed: the rows are the content that
    // must not be compressed.
    flexShrink: 0,
    paddingHorizontal: 20,
    // Room for the badges, which sit at top:-9 on the first row.
    paddingTop: 12,
    gap: 8,
    // The badges must not be clipped by the container either.
    overflow: 'visible',
  },
  row: {
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    // Explicit: a badge at top:-9 is outside these bounds.
    overflow: 'visible',
  },
  rowIdle: {
    backgroundColor: paywall.rowFill,
    borderWidth: 1,
    borderColor: paywall.border,
  },
  rowSelected: {
    backgroundColor: paywall.accentTint,
    borderWidth: 1.5,
    borderColor: paywall.accentBorder,
  },
  radio: {
    width: 20,
    height: 20,
    borderRadius: 999,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOff: { borderColor: paywall.borderMuted },
  radioOn: { borderColor: paywall.accentLight },
  radioDot: {
    width: 9,
    height: 9,
    borderRadius: 999,
    backgroundColor: paywall.accentLight,
  },
  rowLeft: { gap: 2, flexShrink: 1 },
  rowRight: { marginLeft: 'auto', alignItems: 'flex-end', gap: 2 },
  priceSkeleton: {
    width: 76,
    height: 16,
    borderRadius: 8,
    backgroundColor: paywall.textMeta,
    opacity: 0.25,
  },
  badge: {
    position: 'absolute',
    top: -9,
    right: 12,
    paddingVertical: 3,
    paddingHorizontal: 9,
    borderRadius: 999,
    backgroundColor: paywall.accentFill,
  },
  cta: { paddingTop: 14, paddingHorizontal: 20, gap: 10 },
  error: { textAlign: 'center' },
  continue: {
    height: 54,
    borderRadius: 16,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  continuePressed: { transform: [{ scale: 0.985 }], opacity: 0.9 },
  continueFill: { borderRadius: 16 },
  reassure: { textAlign: 'center' },
  links: { flexDirection: 'row', justifyContent: 'center', gap: 18 },
});
