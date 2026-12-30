import * as Sharing from 'expo-sharing';

/** Hand a finished local export to the native OS share sheet. */
export async function shareExportedFile(uri: string): Promise<boolean> {
  if (!(await Sharing.isAvailableAsync())) return false;

  const isPng = uri.toLowerCase().endsWith('.png');
  await Sharing.shareAsync(uri, {
    dialogTitle: 'Share PhotoPilot photo',
    mimeType: isPng ? 'image/png' : 'image/jpeg',
    UTI: isPng ? 'public.png' : 'public.jpeg',
  });
  return true;
}
