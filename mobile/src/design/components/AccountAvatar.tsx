// mobile/src/design/components/AccountAvatar.tsx
//
// The account entry point that sits in a screen's own top-right header —
// Home's topRowActions and Profile's header both render this, so tapping
// it does the same thing everywhere rather than each screen inventing its
// own account affordance. Anonymous: an "empty" avatar (colors.avatarBg
// fill, no photo, no initial — there is nothing to show yet) that starts
// the real sign-in flow on tap. Signed in: the same circle jumps to the
// Profile tab, since that's where the account actually lives.
//
// Sign-in itself is the exact same call as every other entry point
// (screens/ProfileScreen.tsx's "Sign in" row, design/components/
// SignInBonusModal.tsx, commerce/purchases.ts's ensureSignedIn): Apple on
// iOS, Google everywhere else. Deliberately no new sign-in code path here.
import React from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { colors } from '../index';
import { TabProfileIcon } from '../icons/tabProfile';
import { AccountAvatarCircle } from '../profile/ProfileAvatar';
import { useAccountStore } from '../../commerce/signIn';
import type { RootStackParamList } from '../../app/routes';

export function AccountAvatar() {
  const userId = useAccountStore((s) => s.userId);
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  function handlePress() {
    if (userId) {
      navigation.navigate('Tabs', { screen: 'Profile' });
      return;
    }
    navigation.navigate('SignIn');
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={userId ? 'Account' : 'Sign in'}
      accessibilityHint={
        userId
          ? 'Opens your profile'
          : 'Opens Apple, Google and email sign-in options.'
      }
      style={styles.avatar}
      onPress={handlePress}
    >
      {/* Signed in, the same face as the Profile tab — photo or initials
          (Design/design_handoff_profile: "update the avatar everywhere"). */}
      {userId ? <AccountAvatarCircle size={32} fontSize={12} /> : <TabProfileIcon size={16} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  avatar: {
    // Same 32/pill/inkBorder treatment as Home's own upgradeButton/creditsPill
    // (screens/HomeScreen.tsx) — this sits right next to them.
    width: 32,
    height: 32,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.inkBorder,
    backgroundColor: colors.avatarBg,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
});
