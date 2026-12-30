// mobile/src/screens/EarnCreditsScreen.tsx
//
// Frames 7a / 8a / 8b of `Design/design_handoff_home_rn`: the daily check-in
// streak, today's tasks, and exactly one commercial line.
//
// Presented modally, over `colors.stage`. The whole screen branches on
// `useEntitlementStore(s => s.subscribed)` — §3's table:
//
//   | | Free | Pro |
//   | Plan pill      | FREE PLAN, outline | PRO PLAN, ember tint |
//   | Allowance card | absent             | present |
//   | Bonus row      | present            | absent |
//   | Footer link    | go Pro             | credit packs |
//   | Streak, 2 ads  | identical          | identical |
//
// A subscriber never sees a subscription upsell here. They DO see the
// check-in's two ads — deliberately, and it is the only ad a Pro user meets;
// imaging/useSavePhoto.ts still gates save ads on `!subscribed`.
//
// The check-in is NOT a free tap. Each press plays one rewarded ad worth
// `AD_REWARD_GRANT_CREDITS`; the day's first one ticks the check-in, and
// more keep paying up to the server's daily and weekly caps (which keep a
// free user under the cheapest plan). The credit shows the moment the ad
// closes and is reconciled by the server. state/rewardsStore.ts owns the
// counters; commerce/rewards.ts documents what is real and what is still a
// placeholder (the STREAK is local; the CREDITS are server-granted). The
// 7-day bonus and the tasks are hidden until the server pays them.
import React, { useCallback, useEffect, useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { colors, emberA, inset, paywall, radii } from '../design';
import { AppText } from '../design/components/AppText';
import { PrimaryButton } from '../design/components/PrimaryButton';
import { CheckIcon } from '../design/icons/check';
import { CloseIcon } from '../design/icons/close';
import { SparkleIcon } from '../design/icons/sparkle';
import { useEntitlementStore } from '../state/entitlementStore';
import { useShallow } from 'zustand/react/shallow';
import { adsLeftToday, useRewardsStore, weekUsedUp } from '../state/rewardsStore';
import { PRO_TIERS } from '../commerce/pricing';
import { LADDER_DAYS, creditsText } from '../commerce/rewards';
import type { RootStackParamList } from '../app/routes';
import { closeCommercialModal } from '../app/closeCommercialModal';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** §3: tiles are 62 x 72, 8pt apart, in a strip padded 18 from the left. */
const TILE_WIDTH = 62;
const TILE_HEIGHT = 72;
const TILE_GAP = 8;
const STRIP_PAD_LEFT = 18;
/** "**Today is always the third tile.** Scroll the strip so it is, on mount,
 *  without animation." Two tiles of lead-in, so today lands third. */
const TILES_BEFORE_TODAY = 2;

export function EarnCreditsScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<Nav>();
  const subscribed = useEntitlementStore((s) => s.subscribed);
  const credits = useEntitlementStore((s) => s.credits);
  // Only the fields drawn here, compared shallowly: the whole store would
  // re-render this screen on every internal flag the store flips.
  const rewards = useRewardsStore(
    useShallow((s) => ({
      streakDay: s.streakDay,
      claimedToday: s.claimedToday,
      error: s.error,
      claiming: s.claiming,
      adsToday: s.adsToday,
      adsThisWeek: s.adsThisWeek,
      dailyCap: s.dailyCap,
      weeklyCap: s.weeklyCap,
      grantCredits: s.grantCredits,
    }))
  );
  const hydrate = useRewardsStore((s) => s.hydrate);
  const watchCheckInAd = useRewardsStore((s) => s.watchCheckInAd);
  const stripRef = useRef<ScrollView>(null);

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  const left = adsLeftToday(rewards);
  const weekDone = weekUsedUp(rewards);
  const monthlyGrant = PRO_TIERS.find((t) => t.key === 'monthly')?.credits ?? 0;

  // "Scroll the strip so [today] is [the third tile], on mount, without
  // animation." Everything before it has already been claimed, so what is
  // scrolled past is never something the user still has to act on.
  const onStripLayout = useCallback(() => {
    const lead = Math.max(0, rewards.streakDay - 1 - TILES_BEFORE_TODAY);
    stripRef.current?.scrollTo({ x: lead * (TILE_WIDTH + TILE_GAP), animated: false });
  }, [rewards.streakDay]);

  // One press plays one ad, so the button promises what that one ad pays.
  const claimLabel =
    left > 0
      ? `Watch an ad · +${rewards.grantCredits} credits`
      : weekDone
        ? 'More ads on Monday'
        : 'Come back tomorrow';
  const weekLeft = Math.max(0, rewards.weeklyCap - rewards.adsThisWeek);
  const adsNote =
    left === 0
      ? weekDone
        ? `You've earned this week's ${rewards.weeklyCap} ads. More on Monday.`
        : `You've earned today's ${rewards.dailyCap} ads. More tomorrow.`
      : weekLeft < rewards.dailyCap - rewards.adsToday
        ? `${left} more ${left === 1 ? 'ad' : 'ads'} this week`
        : `${left} of ${rewards.dailyCap} ${rewards.dailyCap === 1 ? 'ad' : 'ads'} left today`;

  return (
    <View style={styles.screen}>
      <View style={[styles.header, { marginTop: inset.paywallTop }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          accessibilityHint="Returns to where you were"
          hitSlop={10}
          onPress={() => closeCommercialModal(navigation)}
          style={styles.close}
        >
          <CloseIcon size={13} color={paywall.closeGlyph} />
        </Pressable>
        <View style={styles.headerRight}>
          <View style={[styles.planPill, subscribed && styles.planPillPro]}>
            <AppText
              variant="groupTitle"
              color={subscribed ? paywall.accentLight : colors.boneSecondary}
            >
              {subscribed ? 'PRO PLAN' : 'FREE PLAN'}
            </AppText>
          </View>
          <View style={styles.creditPill}>
            <SparkleIcon size={11} />
            <AppText variant="creditPill" color={colors.boneSecondary}>
              {`${credits} CREDITS`}
            </AppText>
          </View>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.titleBlock}>
          <AppText variant="screenTitle" color={colors.bone} accessibilityRole="header">
            Earn credits
          </AppText>
          <AppText variant="secondary" color={colors.boneSecondary} style={styles.subtitle}>
            {subscribed
              ? 'Your allowance tops up at the end of this period.'
              : `${capitalise(creditsText(credits))} left. Watch up to ${rewards.dailyCap} ads a day, ${rewards.grantCredits} credits each.`}
          </AppText>
        </View>

        {subscribed ? (
          <AllowanceCard credits={credits} grant={monthlyGrant} />
        ) : null}

        {/* --- Daily check-in --- free tier only: the server refuses ads for
            subscribers, so a Pro user sees the allowance card instead. */}
        {subscribed ? null : (
          <View style={[styles.card, styles.checkInCard]}>
            <View style={styles.cardHeader}>
              <AppText variant="importTitle" color={colors.bone}>
                Daily check-in
              </AppText>
              <AppText variant="groupTitle" color={colors.bonePlaceholder}>
                {`DAY ${rewards.streakDay} OF ${LADDER_DAYS}`}
              </AppText>
            </View>
            <ScrollView
              ref={stripRef}
              horizontal
              showsHorizontalScrollIndicator={false}
              onLayout={onStripLayout}
              contentContainerStyle={styles.strip}
              // "The check-in strip is a list; tiles are not individually
              // focusable beyond their label, and the claim action lives in
              // the footer button, so a screen-reader user never has to find
              // today's tile to claim."
              accessibilityRole="list"
            >
              {Array.from({ length: LADDER_DAYS }, (_, i) => i + 1).map((day) => (
                <StreakTile
                  key={day}
                  day={day}
                  state={
                    day < rewards.streakDay
                      ? 'claimed'
                      : day > rewards.streakDay
                        ? 'future'
                        : rewards.claimedToday
                          ? 'claimed'
                          : 'today'
                  }
                  amount={rewards.grantCredits}
                />
              ))}
            </ScrollView>
            <AppText variant="fine" color={colors.bonePlaceholder} style={styles.checkInFooter}>
              {`Your first ad each day checks you in. Up to ${rewards.weeklyCap} paid ads a week.`}
            </AppText>
          </View>
        )}

        {/* Today's tasks are hidden until the server pays them: showing a
            reward that never arrives is worse than not offering it. The
            data stays in commerce/rewards.ts (`RewardTask`). */}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 20) + 14 }]}>
        {rewards.error ? (
          <AppText variant="fine" color={paywall.accentLight} accessibilityRole="alert" style={styles.error}>
            {rewards.error}
          </AppText>
        ) : null}
        {subscribed ? null : (
          <>
            <PrimaryButton
              label={rewards.claiming ? 'Loading the ad…' : claimLabel}
              surface="home"
              gradient
              disabled={left === 0 || rewards.claiming}
              icon={left === 0 ? undefined : <SparkleIcon size={13} color={colors.emberInk} />}
              accessibilityHint={
                left === 0 ? undefined : 'Plays a rewarded video. It credits you as soon as it finishes.'
              }
              onPress={watchCheckInAd}
            />
            <AppText variant="fine" color={colors.bonePlaceholder} style={styles.adsNote}>
              {adsNote}
            </AppText>
          </>
        )}
        {/* The ONLY commercial element on this screen, and it is text — a
            free path and a paid path competing as equals is how the paywall
            lost its rewarded-ad entry point in the first place.
            §3 gives a subscriber "Run out early? Credit packs never expire"
            here, pointing at credit packs. There is no credit-packs surface
            in the app: `commerce/purchases.ts` classifies pack offers
            (`offerKind` -> 'credits') but `PaywallScreen` renders only
            `kind === 'pro'`, so nothing shows them. Rather than route a
            subscriber into a subscription paywall — which §3 forbids in as
            many words ("A subscriber must never see a subscription upsell
            here") — the line is omitted for Pro until packs have a
            destination. Restore it, unchanged, the day they do. */}
        {subscribed ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go Pro"
            accessibilityHint="Opens PhotoPilot Pro plans and pricing"
            hitSlop={12}
            // This is the inverse of Paywall's free-credit link: replace the
            // modal so the loop stays one card deep instead of stacking a
            // new Paywall for every tap.
            onPress={() => navigation.navigate('Paywall')}
            style={styles.footerLink}
          >
            <AppText variant="link" color={colors.boneSecondary}>
              {`Or go Pro for ${monthlyGrant} credits a month`}
            </AppText>
          </Pressable>
        )}
      </View>
    </View>
  );
}

/** Pro only. §3: "The 280 figure is `PRO_PLANS.monthly.credits` — read it,
 *  do not hardcode." That constant is `PRO_TIERS` in this codebase
 *  (commerce/pricing.ts); the caller reads it and passes it in. */
function AllowanceCard({ credits, grant }: { credits: number; grant: number }) {
  const fraction = grant > 0 ? Math.min(1, Math.max(0, credits / grant)) : 0;
  return (
    <View style={[styles.card, styles.allowanceCard]}>
      <View style={styles.cardHeaderFlush}>
        <AppText variant="groupTitle" color={paywall.accentLight}>
          MONTHLY ALLOWANCE
        </AppText>
        <AppText variant="groupTitle" color={colors.bonePlaceholder}>
          {`${credits} / ${grant}`}
        </AppText>
      </View>
      <View
        style={styles.meterTrack}
        accessible
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: grant, now: credits }}
        accessibilityLabel="Monthly allowance"
      >
        <View style={[styles.meterFill, { width: `${fraction * 100}%` }]} />
      </View>
      <AppText variant="label" color={colors.boneSecondary}>
        {`${capitalise(creditsText(credits))} left this cycle.`}
      </AppText>
    </View>
  );
}

type TileState = 'claimed' | 'today' | 'future';

function StreakTile({ day, state, amount }: { day: number; state: TileState; amount: number }) {
  const label =
    state === 'claimed'
      ? `Day ${day}, claimed`
      : state === 'today'
        ? `Day ${day}, today, claim ${amount} credits`
        : `Day ${day}, ${amount} credits, not yet available`;

  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={label}
      style={[
        styles.tile,
        state === 'today' && styles.tileToday,
        state === 'claimed' && styles.tileClaimed,
      ]}
    >
      {state === 'claimed' ? (
        <CheckIcon size={16} color={colors.emberInk} strokeWidth={2.2} />
      ) : state === 'today' ? (
        <View style={styles.tileAmountRow}>
          <SparkleIcon size={11} color={paywall.accentLight} />
          <AppText variant="rowSemi" color={colors.bone} style={styles.tileAmount}>
            {String(amount)}
          </AppText>
        </View>
      ) : (
        <AppText variant="row" color={colors.boneDisabled} style={styles.tileAmount}>
          {String(amount)}
        </AppText>
      )}
      <AppText
        variant="versionChip"
        color={
          state === 'today'
            ? paywall.accentLight
            : state === 'claimed'
              ? colors.emberInk
              : colors.bonePlaceholder
        }
      >
        {state === 'today' ? 'TODAY' : `DAY ${day}`}
      </AppText>
    </View>
  );
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.stage },
  header: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
  },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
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
  planPill: {
    height: 28,
    paddingHorizontal: 10,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  planPillPro: { backgroundColor: paywall.quotaFill, borderColor: paywall.quotaBorder },
  creditPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 32,
    paddingHorizontal: 12,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
  },
  scroll: { paddingBottom: 14 },
  titleBlock: { paddingTop: 14, paddingHorizontal: 22 },
  subtitle: { marginTop: 12, maxWidth: 310 },

  card: {
    marginHorizontal: 22,
    marginTop: 14,
    borderRadius: 20,
    backgroundColor: colors.fieldFill,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
  },
  allowanceCard: { marginTop: 22, backgroundColor: colors.emberProfile, padding: 18, gap: 14 },
  checkInCard: { marginTop: 22, paddingTop: 18, paddingBottom: 16 },
  cardHeader: {
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  cardHeaderFlush: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  meterTrack: {
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.trackDark,
    overflow: 'hidden',
  },
  meterFill: { height: 6, borderRadius: radii.pill, backgroundColor: colors.emberFill },

  strip: { paddingLeft: STRIP_PAD_LEFT, paddingRight: 18, gap: TILE_GAP, marginTop: 16 },
  tile: {
    width: TILE_WIDTH,
    height: TILE_HEIGHT,
    borderRadius: 14,
    backgroundColor: colors.fieldFill,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  tileToday: { backgroundColor: emberA(0.16), borderWidth: 1.5, borderColor: colors.ember },
  // Done days are solid ember: the streak reads at a glance.
  tileClaimed: { backgroundColor: colors.ember },
  tileAmountRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  tileAmount: { fontSize: 15, lineHeight: 18 },
  checkInFooter: { marginTop: 16, paddingHorizontal: 18 },

  footer: { paddingTop: 14, paddingHorizontal: 22, gap: 11 },
  error: { textAlign: 'center' },
  adsNote: { textAlign: 'center', marginTop: -3 },
  footerLink: { alignItems: 'center', justifyContent: 'center', minHeight: 24 },
});
