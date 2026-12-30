import * as Sharing from 'expo-sharing';
import { shareExportedFile } from '../shareExportedFile';

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(),
  shareAsync: jest.fn(),
}));

const mockSharing = Sharing as jest.Mocked<typeof Sharing>;

describe('shareExportedFile', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('opens the native share sheet with image metadata', async () => {
    mockSharing.isAvailableAsync.mockResolvedValue(true);
    mockSharing.shareAsync.mockResolvedValue(undefined);

    await expect(shareExportedFile('file:///cache/PhotoPilot.jpg')).resolves.toBe(true);
    expect(mockSharing.shareAsync).toHaveBeenCalledWith('file:///cache/PhotoPilot.jpg', {
      dialogTitle: 'Share PhotoPilot photo',
      mimeType: 'image/jpeg',
      UTI: 'public.jpeg',
    });
  });

  it('reports an unavailable platform without opening a sheet', async () => {
    mockSharing.isAvailableAsync.mockResolvedValue(false);

    await expect(shareExportedFile('file:///cache/PhotoPilot.png')).resolves.toBe(false);
    expect(mockSharing.shareAsync).not.toHaveBeenCalled();
  });
});
