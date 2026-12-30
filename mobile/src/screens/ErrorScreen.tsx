// mobile/src/screens/ErrorScreen.tsx
//
// Step 33. Shown when an AI edit generation fails. The serif headline is
// fixed copy, not derived from the failure — the specific reason (already
// user-facing, see ai/types.ts's AiFailure.message) renders below it as
// supporting copy. "Try again" re-submits the exact same
// GenerateRequestParams via navigation.replace('Processing', ...); the
// route's `retryable` flag is carried for a future milestone to branch on,
// not this screen (M1 always offers retry when there's something to retry).
// route.params is undefined only if this screen is somehow entered without
// them — handled defensively with a generic message and no retry button.
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { colors, gutter, radii } from '../design';
import { AppText } from '../design/components/AppText';
import { PrimaryButton } from '../design/components/PrimaryButton';
import { TextButton } from '../design/components/TextButton';
import { ErrorMarkIcon } from '../design/icons/errorMark';
import { useEntitlementStore } from '../state/entitlementStore';
import type { RootStackParamList } from '../app/routes';
import { EDIT_CREDIT_COST } from '../commerce/pricing';

type Props = NativeStackScreenProps<RootStackParamList, 'Error'>;

export function ErrorScreen({ route, navigation }: Props) {
  const params = route.params;
  const creditsLabel = useEntitlementStore((s) => s.creditsLabel());

  return (
    <SafeAreaView style={styles.container}>
      {/* A ringed exclamation mark — the headline below says the same
          thing in words. */}
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={styles.iconCircle}
      >
        <ErrorMarkIcon size={22} />
      </View>

      <AppText variant="errorTitle" color={colors.bone} style={styles.title} accessibilityRole="header">
        Something interrupted the edit
      </AppText>

      <AppText variant="body" color={colors.boneSecondary} style={styles.message}>
        {params?.message ?? 'Something went wrong.'}
      </AppText>

      <View style={styles.pill}>
        <AppText variant="fine" color={colors.boneSecondary}>
          {params?.creditConsumed
            ? `This edit used ${
                params.quality === 'high' ? EDIT_CREDIT_COST.high : EDIT_CREDIT_COST.standard
              } credits — ${creditsLabel}`
            : `No credits were used — ${creditsLabel}`}
        </AppText>
      </View>

      {params ? (
        <PrimaryButton
          label="Try again"
          accessibilityLabel="Try again"
          accessibilityHint="Runs the same edit on the same photo again"
          onPress={() =>
            navigation.replace('Processing', {
              projectId: params.projectId,
              sourceVersionId: params.sourceVersionId,
              prompt: params.prompt,
              mask: params.mask,
              quality: params.quality,
              // Carried, not dropped: a retry without the user's reference
              // photographs is a different edit than the one that failed.
              referenceImageUris: params.referenceImageUris ?? [],
            })
          }
          style={styles.retry}
        />
      ) : null}

      <TextButton
        label="Back"
        accessibilityLabel="Back to the editor"
        accessibilityHint="Leaves this screen without retrying"
        onPress={() => navigation.goBack()}
        color={colors.boneSecondary}
        style={styles.back}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.stage,
    justifyContent: 'center',
    paddingHorizontal: gutter.processing,
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 1.5,
    borderColor: colors.hairlineDark,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
  },
  title: {
    marginTop: 28,
    textAlign: 'center',
  },
  message: {
    marginTop: 10,
    textAlign: 'center',
  },
  pill: {
    marginTop: 24,
    alignSelf: 'center',
    backgroundColor: colors.fillDark,
    borderRadius: radii.pill,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  retry: {
    marginTop: 30,
  },
  back: {
    marginTop: 8,
  },
});
