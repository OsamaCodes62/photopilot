// mobile/src/screens/RenameProjectSheet.tsx
//
// The project options sheet's Rename: one field, above the keyboard, the
// same action-sheet shape as the Account screen's name editor. An empty
// title falls back to "Untitled" rather than leaving a card with no name.
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { family } from '../design/type';
import { SheetModal } from '../design/profile/SheetModal';
import { P, PT } from '../design/profile/tokens';
import { TITLE_MAX, UNTITLED, renameProject } from '../app/projectActions';
import type { RootStackParamList } from '../app/routes';

type Props = NativeStackScreenProps<RootStackParamList, 'RenameProject'>;

export function RenameProjectSheet({ route }: Props) {
  const { projectId, title } = route.params;
  // "Untitled" is the absence of a name, not one to edit around.
  const [value, setValue] = useState(title === UNTITLED ? '' : title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <SheetModal kind="action" accessibilityLabel="Rename project" locked={busy} avoidKeyboard>
      {({ close }) => {
        async function save() {
          if (busy) return;
          setBusy(true);
          setError(null);
          try {
            await renameProject(projectId, value);
            setBusy(false);
            close();
          } catch (e) {
            setBusy(false);
            setError(e instanceof Error ? e.message : 'This project could not be renamed. Try again.');
          }
        }

        return (
          <View style={styles.body}>
            <Text maxFontSizeMultiplier={1.2} accessibilityRole="header" style={[PT.confirmTitle, styles.title]}>
              Rename project
            </Text>
            <TextInput
              value={value}
              onChangeText={(v) => {
                setValue(v);
                if (error) setError(null);
              }}
              autoFocus
              selectTextOnFocus
              autoCapitalize="sentences"
              maxLength={TITLE_MAX}
              returnKeyType="done"
              onSubmitEditing={save}
              editable={!busy}
              placeholder={UNTITLED}
              placeholderTextColor={P.ink35}
              selectionColor={P.ember}
              accessibilityLabel="Project name"
              clearButtonMode="while-editing"
              style={[styles.input, error ? styles.inputError : null]}
            />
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
                Save
              </Text>
            </Pressable>
          </View>
        );
      }}
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  body: { paddingTop: 22, paddingHorizontal: 20, paddingBottom: 16, gap: 6 },
  title: { color: P.ink, textAlign: 'center' },
  input: {
    marginTop: 12,
    height: 56,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: P.ink14,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    fontFamily: family.sans,
    fontSize: 16.5,
    color: P.ink,
  },
  inputError: { borderColor: P.danger },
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
