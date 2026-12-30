import { Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';

export interface PickedImage {
  uri: string;
  width: number;
  height: number;
}

export async function pickImageFromLibrary(): Promise<PickedImage | null> {
  // Android's system Photo Picker grants access only to the image the user
  // selects; asking for the whole library is both unnecessary here and a
  // higher-risk Play declaration. iOS still needs its photo-library prompt.
  if (Platform.OS !== 'android') {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (permission.status !== 'granted') {
      throw new Error('Photo library access is required to import images.');
    }
  }

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    quality: 1,
    allowsEditing: false,
  });

  if (result.canceled || !result.assets[0]) return null;

  const asset = result.assets[0];
  return {
    uri: asset.uri,
    width: asset.width,
    height: asset.height,
  };
}

/** M1's Import sheet (plan/05-milestone-1.md Step 24): expo-image-picker
 *  already exports launchCameraAsync, so "Take a Photo" is this sibling
 *  function rather than a reason to add expo-camera — that would buy a
 *  custom viewfinder the design never draws, for another native module. */
export async function pickImageFromCamera(): Promise<PickedImage | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (permission.status !== 'granted') {
    throw new Error('Camera access is required to take a photo.');
  }

  const result = await ImagePicker.launchCameraAsync({
    mediaTypes: ['images'],
    quality: 1,
    allowsEditing: false,
  });

  if (result.canceled || !result.assets[0]) return null;

  const asset = result.assets[0];
  return {
    uri: asset.uri,
    width: asset.width,
    height: asset.height,
  };
}

/** A picture for the profile photo (Design/design_handoff_profile 4c),
 *  uncropped: screens/AvatarCropScreen.tsx frames it in the circle, which
 *  the system's own square crop could not show. The camera opens on the
 *  front lens — "Use the front camera". */
export async function pickProfilePhoto(source: 'camera' | 'library'): Promise<PickedImage | null> {
  if (source === 'library') return pickImageFromLibrary();
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (permission.status !== 'granted') {
    throw new Error('Camera access is required to take a photo.');
  }
  const result = await ImagePicker.launchCameraAsync({
    mediaTypes: ['images'],
    quality: 1,
    allowsEditing: false,
    cameraType: ImagePicker.CameraType.front,
  });
  if (result.canceled || !result.assets[0]) return null;
  const asset = result.assets[0];
  return { uri: asset.uri, width: asset.width, height: asset.height };
}
