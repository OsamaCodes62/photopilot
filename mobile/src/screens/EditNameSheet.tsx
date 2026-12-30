// mobile/src/screens/EditNameSheet.tsx
//
// The Account screen's Name row (Design/design_handoff_profile 4e: "Name
// (editable)"). The handoff draws the row, not the editor, so this is the
// Profile sheets' own action-sheet shape with one field in it: the circle
// previews the initials live as the name is typed — the same promise the
// sign-up form makes ("The circle shows your initials until you add a
// photo") — and Save writes it to the account (`PATCH /v1/me/profile`).
//
// An empty name is allowed and means "no name": the initials fall back to
// the email's first letter.
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { family } from '../design/type';
import { SheetModal } from '../design/profile/SheetModal';
import { P, PT } from '../design/profile/tokens';
import { updateName } from '../commerce/profile';
import { initialsFor } from '../domain/initials';
import { useProfileStore } from '../state/profileStore';
import { useToastStore } from '../state/toastStore';
import type { RootStackParamList } from '../app/routes';

type Props = NativeStackScreenProps<RootStackParamList, 'EditName'>;

export function EditNameSheet(_props: Props) {
  const profile = useProfileStore((s) => s.profile);
  const [name, setName] = useState(profile?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initials = initialsFor(name, profile?.email);
  const changed = name.trim() !== (profile?.name ?? '');

  return (
    <SheetModal kind="action" accessibilityLabel="Edit name" locked={busy} avoidKeyboard>
      {({ close }) => {
        async function save() {
          if (busy) return;
          if (!changed) {
            close();
            return;
          }
          setBusy(true);
          setError(null);
          try {
            await updateName(name);
            setBusy(false);
            close(() => useToastStore.getState().show('Name updated'));
          } catch (e) {
            setBusy(false);
            setError(e instanceof Error ? e.message : 'Your name could not be saved. Try again.');
          }
        }

        return (
          <View style={styles.body}>
            <Text maxFontSizeMultiplier={1.2} accessibilityRole="header" style={[PT.confirmTitle, styles.title]}>
              Your name
            </Text>
            <Text maxFontSizeMultiplier={1.2} style={[PT.body, styles.subtitle]}>
              It appears on your profile, and its initials fill the circle until you add a photo.
            </Text>
            <View style={[styles.field, error ? styles.fieldError : null]}>
              <LinearGradient colors={[P.ember, P.peach]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.preview}>
                <Text allowFontScaling={false} style={styles.previewText}>
                  {initials}
                </Text>
              </LinearGradient>
              <TextInput
                value={name}
                onChangeText={(v) => {
                  setName(v);
                  if (error) setError(null);
                }}
                autoFocus
                autoCapitalize="words"
                autoComplete="name"
                textContentType="name"
                maxLength={80}
                returnKeyType="done"
                onSubmitEditing={save}
                editable={!busy}
                placeholder="Name"
                placeholderTextColor={P.ink35}
                selectionColor={P.ember}
                accessibilityLabel="Name"
                style={styles.input}
              />
            </View>
            {error ? (
              <Text maxFontSizeMultiplier={1.2} accessibilityRole="alert" style={[PT.note, styles.error]}>
                {error}
              </Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Save name"
              accessibilityState={{ busy }}
              disabled={busy}
              onPress={save}
              style={({ pressed }) => [styles.button, pressed && styles.pressed]}
            >
              {busy ? <ActivityIndicator size="small" color={P.bone} /> : null}
              <Text maxFontSizeMultiplier={1.2} style={[PT.button, { color: P.bone }]}>
                {busy ? 'Saving…' : 'Save'}
              </Text>
            </Pressable>
          </View>
        );
      }}
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  body: { paddingTop: 24, paddingHorizontal: 20, paddingBottom: 16, gap: 6 },
  title: { color: P.ink, textAlign: 'center' },
  subtitle: { color: P.ink56, textAlign: 'center', alignSelf: 'center', maxWidth: 300 },
  field: {
    marginTop: 14,
    height: 60,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: P.ink14,
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
  },
  fieldError: { borderColor: P.danger },
  preview: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  previewText: { fontFamily: family.sansSemi, fontWeight: '600', fontSize: 12.5, color: P.emberInk, includeFontPadding: false },
  input: { flex: 1, height: '100%', fontFamily: family.sans, fontSize: 16.5, color: P.ink },
  error: { color: P.danger, marginTop: 4 },
  button: {
    marginTop: 12,
    height: 52,
    borderRadius: 16,
    backgroundColor: P.ink,
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.8 },
});
