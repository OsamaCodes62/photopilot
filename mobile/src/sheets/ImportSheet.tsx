// mobile/src/sheets/ImportSheet.tsx
//
// Step 24. Two rows: "Choose from Photos" (src/platform/pickImage.ts's
// pickImageFromLibrary, already wraps launchImageLibraryAsync) and "Take a
// Photo" (pickImageFromCamera, the sibling this step added — no expo-camera
// needed).
//
// M1 uses the OS picker, not the design's custom 3-column grid: the custom
// picker forces full-library permission instead of iOS's limited/"selected
// photos" access, an App Store privacy consideration the design's
// visual-consistency gain doesn't justify here. Deferred to M3 with that
// trade-off on the record, per this step's own text — this sheet is
// intentionally just two rows, not a grid.
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { colors, touch } from '../design';
import { AppText } from '../design/components/AppText';
import { CameraIcon } from '../design/icons/camera';
import { PhotoLibraryIcon } from '../design/icons/photoLibrary';

interface ImportSheetProps {
  onChoosePhotos: () => void;
  onTakePhoto: () => void;
}

export function ImportSheet({ onChoosePhotos, onTakePhoto }: ImportSheetProps) {
  return (
    <View style={styles.container}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Choose from Photos"
        accessibilityHint="Opens your photo library to pick a photo to edit"
        style={styles.row}
        onPress={onChoosePhotos}
      >
        <PhotoLibraryIcon size={22} />
        <AppText variant="row" color={colors.bone}>
          Choose from Photos
        </AppText>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Take a Photo"
        accessibilityHint="Opens the camera to take a new photo to edit"
        style={styles.row}
        onPress={onTakePhoto}
      >
        <CameraIcon size={22} />
        <AppText variant="row" color={colors.bone}>
          Take a Photo
        </AppText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 20,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    height: touch.listRow,
  },
});
