/** Use the browser's file-share API when it supports sharing this image. */
export async function shareExportedFile(uri: string): Promise<boolean> {
  if (!navigator.share) return false;

  const response = await fetch(uri);
  const blob = await response.blob();
  const isPng = blob.type === 'image/png';
  const file = new File([blob], `PhotoPilot.${isPng ? 'png' : 'jpg'}`, {
    type: blob.type || (isPng ? 'image/png' : 'image/jpeg'),
  });
  if (navigator.canShare && !navigator.canShare({ files: [file] })) return false;

  await navigator.share({ files: [file], title: 'PhotoPilot photo' });
  return true;
}
