// mobile/src/design/components/AuthTextField.tsx
//
// The email sign-in sheet's text field (Design/design_handoff_sign_in,
// "Text field"): 60pt, radius 16, a leading glyph, and a label that sits in
// the middle of the field until it is focused or filled, then floats to a
// 12pt caption at the top (150ms). Three looks — default, focused (ember
// border and a soft 4pt ring) and error (the same in coral) — and two
// optional trailing affordances: a tick once the email is well-formed, and
// the password's show/hide eye.
//
// Error is set on BOTH fields after a refused sign-in, by the screen: the
// handoff is explicit that the UI must not reveal which of the two was wrong.
import React, { forwardRef, useEffect, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, TextInput, View } from 'react-native';
import type { TextInputProps } from 'react-native';
import { family } from '../type';
import {
  EyeIcon,
  EyeSlashIcon,
  FieldLockIcon,
  MailIcon,
  ValidTickIcon,
} from '../icons/authField';

const BONE = '#F7F4EF';
const EMBER = '#C25A2E';
const EMBER_LIGHT = '#D4703E';
const CORAL = '#EC7A6E';

interface AuthTextFieldProps
  extends Omit<TextInputProps, 'style' | 'placeholder' | 'secureTextEntry'> {
  label: string;
  icon: 'mail' | 'lock' | 'none';
  /** Drawn in place of the glyph — the sign-up Name field's live initials
   *  circle (Design/design_handoff_profile 4h). */
  leading?: React.ReactNode;
  error?: boolean;
  /** Trailing tick — the email field, once its value is well-formed. */
  valid?: boolean;
  /** A password field: masked, with the show/hide button. */
  secure?: boolean;
}

export const AuthTextField = forwardRef<TextInput, AuthTextFieldProps>(function AuthTextField(
  { label, icon, leading, error = false, valid = false, secure = false, value, onFocus, onBlur, editable = true, ...input },
  ref
) {
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const floated = focused || Boolean(value);
  const lift = useRef(new Animated.Value(floated ? 1 : 0)).current;

  useEffect(() => {
    Animated.timing(lift, {
      toValue: floated ? 1 : 0,
      duration: 150,
      // fontSize and top are layout properties; the native driver cannot
      // animate them. A 150ms tween of one label is cheap on the JS thread.
      useNativeDriver: false,
    }).start();
  }, [floated, lift]);

  const accent = error ? CORAL : focused ? EMBER_LIGHT : 'rgba(247,244,239,0.45)';
  const Glyph = icon === 'mail' ? MailIcon : icon === 'lock' ? FieldLockIcon : null;
  const masked = secure && !revealed;

  return (
    <View
      style={[
        styles.field,
        secure && styles.fieldWithButton,
        focused && styles.focused,
        error && styles.error,
        !editable && styles.inert,
      ]}
    >
      {leading ?? (Glyph ? <Glyph size={19} color={accent} /> : null)}
      <View style={styles.body}>
        <Animated.Text
          accessibilityElementsHidden
          importantForAccessibility="no"
          numberOfLines={1}
          style={[
            styles.label,
            {
              fontSize: lift.interpolate({ inputRange: [0, 1], outputRange: [16.5, 12] }),
              top: lift.interpolate({ inputRange: [0, 1], outputRange: [19, 10] }),
            },
          ]}
        >
          {label}
        </Animated.Text>
        <TextInput
          ref={ref}
          {...input}
          value={value}
          editable={editable}
          accessibilityLabel={label}
          secureTextEntry={masked}
          selectionColor={EMBER_LIGHT}
          cursorColor={EMBER_LIGHT}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
          style={[styles.input, masked && Boolean(value) && styles.maskedInput]}
        />
      </View>
      {valid && !secure ? <ValidTickIcon size={18} /> : null}
      {secure ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={revealed ? 'Hide password' : 'Show password'}
          disabled={!editable}
          hitSlop={4}
          onPress={() => setRevealed((r) => !r)}
          style={styles.eye}
        >
          {revealed ? <EyeIcon size={20} /> : <EyeSlashIcon size={20} />}
        </Pressable>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  field: {
    height: 60,
    borderRadius: 16,
    backgroundColor: '#1C1B1A',
    borderWidth: 1,
    borderColor: 'rgba(247,244,239,0.09)',
    paddingLeft: 16,
    paddingRight: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  fieldWithButton: { paddingRight: 8 },
  focused: { borderColor: EMBER, boxShadow: '0px 0px 0px 4px rgba(194,90,46,0.16)' },
  error: { borderColor: CORAL, boxShadow: '0px 0px 0px 4px rgba(236,122,110,0.14)' },
  inert: { opacity: 0.85 },
  body: { flex: 1, alignSelf: 'stretch' },
  label: {
    position: 'absolute',
    left: 0,
    right: 0,
    fontFamily: family.sans,
    color: 'rgba(247,244,239,0.5)',
  },
  input: {
    flex: 1,
    paddingTop: 26,
    paddingBottom: 8,
    paddingHorizontal: 0,
    fontFamily: family.sans,
    fontSize: 16.5,
    color: BONE,
  },
  maskedInput: { letterSpacing: 2 },
  eye: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
