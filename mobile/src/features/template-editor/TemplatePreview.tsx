// mobile/src/features/template-editor/TemplatePreview.tsx
//
// A thumbnail of the template's own reference, pinned to the photo's
// top-right while the guided sentence is in charge. The guided editor shows
// the user's UNEDITED photo on the stage, so until they send there is
// nothing on screen that says what the template is going to do with it —
// the sentence describes it in words and the chips name it, but neither is
// a picture.
//
// Labelled EXAMPLE, not RESULT, and that is not a quibble: nothing has been
// generated at this point. This is the reference the template ships with,
// which is what the look is, not what THEIR photo became. Calling it a
// result would promise a render that does not exist yet.
//
// Deliberately small (design/layout.ts's `templatePreview`) and in the one
// corner guided mode leaves free — the version chip holds the top-left, and
// guided mode has already traded the select-area and adjust pills for the
// idea chips along the bottom.
import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { colors, radii } from '../../design';
import { AppText } from '../../design/components/AppText';

const WIDTH = 58;
const HEIGHT = 77; // 3:4, the aspect every template reference is exported at.

interface TemplatePreviewProps {
  uri: string;
}

export function TemplatePreview({ uri }: TemplatePreviewProps) {
  return (
    <View
      style={styles.wrap}
      pointerEvents="none"
      accessible
      accessibilityLabel="Example of what this template makes"
    >
      <Image source={{ uri }} style={styles.image} />
      <View style={styles.caption}>
        <AppText variant="projBadge" color={colors.bone}>
          EXAMPLE
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    top: 12,
    right: 12,
    width: WIDTH,
    height: HEIGHT,
    borderRadius: radii.sm,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(247,244,239,0.28)',
    backgroundColor: colors.tileLight,
  },
  image: { width: '100%', height: '100%' },
  caption: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    paddingVertical: 2,
    backgroundColor: 'rgba(16,15,14,0.66)',
  },
});
