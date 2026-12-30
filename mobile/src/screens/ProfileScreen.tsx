// mobile/src/screens/ProfileScreen.tsx
//
// Design/design_handoff_profile 4a / 4b / 4z. Replaces plan/07 §5.1–5.2's
// list: the account now has a face (a photo or the initials), the balance is
// a dark card that reads at a glance, and the two account-ending actions —
// Sign out and Delete account — have moved OFF this screen to Account, each
// behind its own confirmation. Nothing here can end a session in one tap.
//
//   * Signed in (4a/4b): the gear and the Account row open Account; the
//     avatar and the "Add or generate a photo" pill open the photo sheet.
//   * Guest (4z): a generic avatar, "You're not signed in", Sign in and
//     Create account. The credits card and the PLAN group stay — an
//     anonymous device has a real balance — but there is no gear and no
//     Account row, and SETTINGS is only Privacy and Terms.
//
// Privacy and Terms stay gated on their URLs being configured, as before: a
// row onto a 404 is worse than no row.
import React, { useEffect, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useNavigation } from '@react-navigation/native';
import { tabBarClearance } from '../design';
import { SparkleIcon } from '../design/icons/sparkle';
import {
  DocIcon,
  GearIcon,
  GiftIcon,
  PersonIcon,
  RestoreIcon,
  ShieldIcon,
  StarIcon,
} from '../design/icons/profile';
import { HeaderGlow } from '../design/profile/HeaderGlow';
import { ProfileHeroAvatar } from '../design/profile/ProfileAvatar';
import { SettingsGroup, SettingsRow } from '../design/profile/SettingsList';
import { P, PT } from '../design/profile/tokens';
import { restoreStorePurchases } from '../commerce/purchases';
import { hydrateAccountState, useAccountStore } from '../commerce/signIn';
import { aboutEditsText } from '../commerce/rewards';
import { useEntitlementStore } from '../state/entitlementStore';
import { useProfileStore } from '../state/profileStore';
import { useRewardsStore } from '../state/rewardsStore';
import { useToastStore } from '../state/toastStore';
import type { RootStackParamList } from '../app/routes';
import appJson from '../../app.json';

// Read from app.json rather than hardcoded — the source the native version
// values are generated from, so it is the installed build's number.
const APP_VERSION = appJson.expo.version;
const BUILD_NUMBER = appJson.expo.ios.buildNumber;

const PRIVACY_URL = process.env.EXPO_PUBLIC_PRIVACY_URL;
const TERMS_URL = process.env.EXPO_PUBLIC_TERMS_URL;

type Nav = NativeStackNavigationProp<RootStackParamList>;

export function ProfileScreen() {
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const signedIn = useAccountStore((s) => s.userId !== null);
  const profile = useProfileStore((s) => s.profile);
  const hasPhoto = useProfileStore((s) => Boolean(s.pendingAvatarUri ?? s.profile?.avatarUrl));
  const credits = useEntitlementStore((s) => s.credits);
  const subscribed = useEntitlementStore((s) => s.subscribed);
  const streakDay = useRewardsStore((s) => s.streakDay);
  const streakClaimedToday = useRewardsStore((s) => s.claimedToday);
  const hydrateRewards = useRewardsStore((s) => s.hydrate);
  const showToast = useToastStore((s) => s.show);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    hydrateAccountState();
    hydrateRewards();
  }, [hydrateRewards]);

  const openPaywall = () => navigation.navigate('Paywall');
  const openPhoto = () => navigation.navigate('ProfilePhoto');

  async function restore() {
    if (restoring) return;
    setRestoring(true);
    try {
      await restoreStorePurchases();
      showToast('Purchases restored');
    } catch {
      showToast('Restore is unavailable right now.', 'error');
    } finally {
      setRestoring(false);
    }
  }

  function openUrl(label: string, url: string) {
    Linking.openURL(url).catch(() => showToast(`${label} is unavailable right now.`, 'error'));
  }

  const name = profile?.name ?? null;
  const email = profile?.email ?? null;

  return (
    <View style={styles.screen}>
      <HeaderGlow />
      <SafeAreaView style={styles.flex} edges={['top']}>
        <ScrollView
          contentContainerStyle={[styles.content, { paddingBottom: tabBarClearance(insets.bottom) }]}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.nav}>
            <Text maxFontSizeMultiplier={1.2} accessibilityRole="header" style={[PT.navTitle, styles.ink]}>
              Profile
            </Text>
            {signedIn ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Account settings"
                onPress={() => navigation.navigate('Account')}
                style={({ pressed }) => [styles.gear, pressed && styles.pressed]}
              >
                <GearIcon size={20} color={P.ink} />
              </Pressable>
            ) : null}
          </View>

          {signedIn ? (
            <View style={styles.identity}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Change profile photo"
                onPress={openPhoto}
                style={({ pressed }) => pressed && styles.pressedScale}
              >
                <ProfileHeroAvatar showBadge />
              </Pressable>
              <Text
                maxFontSizeMultiplier={1.2}
                numberOfLines={1}
                // Before a name is given the email stands in, and an email
                // can be far longer than a name: shrink rather than clip.
                adjustsFontSizeToFit
                minimumFontScale={0.6}
                style={[PT.name, styles.ink, styles.nameLine]}
              >
                {name ?? email ?? 'Your profile'}
              </Text>
              {name && email ? (
                <Text maxFontSizeMultiplier={1.2} numberOfLines={1} style={[PT.email, styles.emailLine]}>
                  {email}
                </Text>
              ) : null}
              {!hasPhoto ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Add or generate a photo"
                  onPress={openPhoto}
                  style={({ pressed }) => [styles.photoPill, pressed && styles.pressed]}
                >
                  <SparkleIcon size={14} color={P.ember} />
                  <Text maxFontSizeMultiplier={1.2} style={[PT.pill, styles.ink]}>
                    Add or generate a photo
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : (
            <GuestIdentity
              onSignIn={() => navigation.navigate('SignIn')}
              onCreate={() => {
                // 4h is the email card in sign-up mode, on its own. Opening
                // the chooser first and pushing this above it in the same
                // tick presented both sheets at once; the card's back arrow
                // brings the chooser in when there is none underneath.
                navigation.navigate('SignInEmail', { mode: 'signUp' });
              }}
            />
          )}

          <CreditsCard
            credits={credits}
            subscribed={subscribed}
            onPlans={openPaywall}
            onEarn={() => navigation.navigate('EarnCredits')}
          />

          <View style={styles.groups}>
            <SettingsGroup label="PLAN">
              <SettingsRow
                label="Subscription"
                value={subscribed ? 'Pro' : 'Free'}
                icon={StarIcon}
                tile={P.tile.ember}
                onPress={openPaywall}
                accessibilityHint={subscribed ? 'Switch plan or manage your subscription.' : 'Opens the plans screen.'}
              />
              {subscribed ? null : (
                <SettingsRow
                  label="Earn credits"
                  value={streakClaimedToday ? 'Claimed today' : `Day ${streakDay}`}
                  icon={GiftIcon}
                  tile={P.tile.gold}
                  onPress={() => navigation.navigate('EarnCredits')}
                  accessibilityHint="Opens your daily check-in and rewarded ads."
                />
              )}
              <SettingsRow
                label="Restore purchases"
                value={restoring ? 'Restoring…' : undefined}
                icon={RestoreIcon}
                tile={P.tile.blue}
                onPress={restore}
              />
            </SettingsGroup>

            {signedIn || PRIVACY_URL || TERMS_URL ? (
              <SettingsGroup label="SETTINGS">
                {signedIn ? (
                  <SettingsRow
                    label="Account"
                    icon={PersonIcon}
                    tile={P.tile.ink}
                    onPress={() => navigation.navigate('Account')}
                    accessibilityHint="Your name, email and password, sign out and delete account."
                  />
                ) : null}
                {PRIVACY_URL ? (
                  <SettingsRow
                    label="Privacy"
                    icon={ShieldIcon}
                    tile={P.tile.green}
                    onPress={() => openUrl('Privacy', PRIVACY_URL)}
                    accessibilityHint="Opens in your browser."
                  />
                ) : null}
                {TERMS_URL ? (
                  <SettingsRow
                    label="Terms"
                    icon={DocIcon}
                    tile={P.tile.ink}
                    onPress={() => openUrl('Terms', TERMS_URL)}
                    accessibilityHint="Opens in your browser."
                  />
                ) : null}
              </SettingsGroup>
            ) : null}
          </View>

          <Text maxFontSizeMultiplier={1.2} style={[PT.footer, styles.footer]}>
            PHOTOPILOT {APP_VERSION} · BUILD {BUILD_NUMBER}
          </Text>
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

function GuestIdentity({ onSignIn, onCreate }: { onSignIn: () => void; onCreate: () => void }) {
  return (
    <View style={styles.identity}>
      <View style={styles.guestAvatar}>
        <PersonIcon size={40} color={P.ink42} strokeWidth={1.6} />
      </View>
      <Text maxFontSizeMultiplier={1.2} accessibilityRole="header" style={[PT.name, styles.ink, styles.nameLine]}>
        You{'’'}re not signed in
      </Text>
      <Text maxFontSizeMultiplier={1.2} style={[PT.body, styles.guestBody]}>
        Sign in to keep your projects and credits safe and use them on any device.
      </Text>
      <View style={styles.guestButtons}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Sign in"
          onPress={onSignIn}
          style={({ pressed }) => [styles.guestPrimary, pressed && styles.pressedScale]}
        >
          <Text maxFontSizeMultiplier={1.2} style={[PT.guestButton, { color: P.bone }]}>
            Sign in
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Create account"
          onPress={onCreate}
          style={({ pressed }) => [styles.guestSecondary, pressed && styles.pressed]}
        >
          <Text maxFontSizeMultiplier={1.2} style={[PT.guestButtonQuiet, styles.ink]}>
            Create account
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function CreditsCard({
  credits,
  subscribed,
  onPlans,
  onEarn,
}: {
  credits: number;
  subscribed: boolean;
  onPlans: () => void;
  onEarn: () => void;
}) {
  return (
    <View style={styles.card}>
      <CardGlows />
      <View style={styles.cardTop}>
        <View
          style={styles.flex}
          accessible
          accessibilityLabel={`${subscribed ? 'Pro plan' : 'Free plan'}, ${credits} credits left. ${aboutEditsText(credits)}.`}
        >
          <Text maxFontSizeMultiplier={1.2} style={[PT.planLabel, { color: P.peach }]}>
            {subscribed ? 'PRO PLAN' : 'FREE PLAN'}
          </Text>
          <View style={styles.balanceRow}>
            <Text maxFontSizeMultiplier={1.2} style={[PT.credits, { color: P.bone }]}>
              {credits.toLocaleString('en-US')}
            </Text>
            <Text maxFontSizeMultiplier={1.2} style={[PT.creditsUnit, { color: P.bone75 }]}>
              {credits === 1 ? 'credit left' : 'credits left'}
            </Text>
          </View>
          <Text maxFontSizeMultiplier={1.2} style={[PT.creditsHint, styles.hint]}>
            {aboutEditsText(credits)}
          </Text>
        </View>
        <View style={styles.sparkTile}>
          <SparkleIcon size={18} color={P.peach} />
        </View>
      </View>
      <View style={styles.cardButtons}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={subscribed ? 'Manage plan' : 'See plans'}
          onPress={onPlans}
          style={({ pressed }) => [styles.cardPrimary, pressed && styles.pressedScale]}
        >
          <Text maxFontSizeMultiplier={1.2} style={[PT.cardButton, { color: P.emberInk }]}>
            {subscribed ? 'Manage plan' : 'See plans'}
          </Text>
        </Pressable>
        {/* Ads are free-tier only (the server refuses them for subscribers). */}
        {subscribed ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Earn free credits"
            onPress={onEarn}
            style={({ pressed }) => [styles.cardSecondary, pressed && styles.pressed]}
          >
            <Text maxFontSizeMultiplier={1.2} style={[PT.cardButtonQuiet, { color: P.bone }]}>
              Earn free credits
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

/** The card's two soft glows: terracotta off the top-right corner, peach off
 *  the bottom-left. Each is a circle-sized view holding its own radial
 *  gradient, positioned as the handoff places it. */
function CardGlows() {
  return (
    <>
      <Glow id="pp-card-ember" size={240} color="#E2855A" opacity={0.65} style={{ right: -60, top: -80 }} />
      <Glow id="pp-card-peach" size={200} color="#EFA27A" opacity={0.25} style={{ left: -40, bottom: -110 }} />
    </>
  );
}

function Glow({
  id,
  size,
  color,
  opacity,
  style,
}: {
  id: string;
  size: number;
  color: string;
  opacity: number;
  style: object;
}) {
  return (
    <View pointerEvents="none" style={[styles.glow, { width: size, height: size }, style]}>
      <Svg width={size} height={size}>
        <Defs>
          <RadialGradient id={id} cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={color} stopOpacity={opacity} />
            <Stop offset="0.7" stopColor={color} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x={0} y={0} width={size} height={size} fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: P.paper },
  flex: { flex: 1 },
  ink: { color: P.ink },
  content: { paddingHorizontal: 20 },
  nav: { height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  gear: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: P.frost,
    alignItems: 'center',
    justifyContent: 'center',
  },
  identity: { alignItems: 'center', paddingTop: 10 },
  nameLine: { marginTop: 14, textAlign: 'center' },
  emailLine: { marginTop: 4, color: P.ink56 },
  photoPill: {
    marginTop: 14,
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    backgroundColor: P.frostPill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  guestAvatar: {
    width: 104,
    height: 104,
    borderRadius: 52,
    backgroundColor: 'rgba(255,253,250,0.7)',
    boxShadow: 'inset 0px 0px 0px 1px rgba(26,24,21,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  guestBody: { marginTop: 6, maxWidth: 290, textAlign: 'center', color: P.ink56 },
  guestButtons: { marginTop: 18, flexDirection: 'row', gap: 10, alignSelf: 'stretch' },
  guestPrimary: {
    flex: 1,
    height: 50,
    borderRadius: 16,
    backgroundColor: P.ink,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0px 10px 24px rgba(26,24,21,0.18)',
  },
  guestSecondary: {
    flex: 1,
    height: 50,
    borderRadius: 16,
    backgroundColor: 'rgba(255,253,250,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    marginTop: 24,
    borderRadius: 24,
    backgroundColor: P.ink,
    padding: 20,
    overflow: 'hidden',
  },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start' },
  balanceRow: { marginTop: 10, flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  hint: { marginTop: 6, color: P.bone55 },
  sparkTile: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: P.bone08,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardButtons: { marginTop: 18, flexDirection: 'row', gap: 10 },
  cardPrimary: {
    flex: 1,
    height: 44,
    borderRadius: 14,
    backgroundColor: P.ember,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardSecondary: {
    flex: 1,
    height: 44,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: P.bone16,
    backgroundColor: P.bone05,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glow: { position: 'absolute' },
  groups: { marginTop: 26, gap: 22 },
  footer: { marginTop: 18, textAlign: 'center', color: P.ink35 },
  pressed: { opacity: 0.6 },
  pressedScale: { transform: [{ scale: 0.97 }] },
});
