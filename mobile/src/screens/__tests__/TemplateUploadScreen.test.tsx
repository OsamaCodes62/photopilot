// Design/design_handoff_template_upload_flow §"Interactions & Behavior":
// empty -> pick -> ready, Generate vs paywall, Edit in editor with and
// without a photo, and a failed pick staying on the slot as an inline error.
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const mockPickLibrary = jest.fn();
const mockPickCamera = jest.fn();
jest.mock('../../platform/pickImage', () => ({
  pickImageFromLibrary: () => mockPickLibrary(),
  pickImageFromCamera: () => mockPickCamera(),
}));

const mockCreateProjectFromImport = jest.fn();
jest.mock('../../domain/createProject', () => ({
  createProjectFromImport: (image: unknown) => mockCreateProjectFromImport(image),
}));

import { TemplateUploadScreen } from '../TemplateUploadScreen';
import { useEntitlementStore } from '../../state/entitlementStore';
import { useProjectStore } from '../../state/projectStore';
import { SEED_CATEGORIES } from '../../domain/styleCatalog';
import type { Style } from '../../domain/styleCatalog';
import { useStyleCatalogStore } from '../../state/styleCatalogStore';

const METRICS = {
  frame: { x: 0, y: 0, width: 402, height: 874 },
  insets: { top: 54, left: 0, right: 0, bottom: 34 },
};

const STYLE = SEED_CATEGORIES.flatMap((c) => c.styles).find((s) => s.id === 'headshot')!;
const PICKED = { uri: 'file:///tmp/me.jpg', width: 1200, height: 1600 };
const PROJECT = { id: 'p1', versions: [{ id: 'v0' }] };

const navigate = jest.fn();
const goBack = jest.fn();

function renderScreen(styleId: string = STYLE.id) {
  const props = {
    route: { key: 'TemplateUpload', name: 'TemplateUpload', params: { styleId } },
    navigation: { navigate, goBack },
  } as unknown as React.ComponentProps<typeof TemplateUploadScreen>;
  return render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <TemplateUploadScreen {...props} />
    </SafeAreaProvider>
  );
}

async function pickPhoto(utils: ReturnType<typeof renderScreen>) {
  fireEvent.press(utils.getByLabelText('Add your photo'));
  await act(async () => {
    fireEvent.press(utils.getByLabelText('Choose from Photos'));
  });
}

describe('TemplateUploadScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPickLibrary.mockResolvedValue(PICKED);
    mockCreateProjectFromImport.mockResolvedValue(PROJECT);
    useEntitlementStore.setState({ credits: 120, subscribed: false });
    useProjectStore.setState({ current: null });
  });

  it('shows the template name, the reference and an empty slot', () => {
    const { getByText, getByLabelText } = renderScreen();
    expect(getByText(STYLE.name)).toBeTruthy();
    expect(getByText('REFERENCE')).toBeTruthy();
    expect(getByText('Add your photo')).toBeTruthy();
    expect(getByText(`Generate · ${STYLE.creditCost} credits`)).toBeTruthy();
    // Disabled until there is a photo.
    expect(getByLabelText(`Generate · ${STYLE.creditCost} credits`).props.accessibilityState.disabled).toBe(true);
  });

  it('labels Generate "Unlock with Pro" without enough credits, and sends it to the paywall', async () => {
    useEntitlementStore.setState({ credits: 0 });
    const utils = renderScreen();
    await pickPhoto(utils);
    fireEvent.press(utils.getByText('Unlock with Pro'));
    expect(navigate).toHaveBeenCalledWith('Paywall');
    expect(mockCreateProjectFromImport).not.toHaveBeenCalled();
  });

  it('picks a photo into the ready state, and ✕ empties it again', async () => {
    const utils = renderScreen();
    await pickPhoto(utils);
    expect(utils.getByLabelText('Replace photo')).toBeTruthy();
    // Nothing is imported until Generate or the editor needs it.
    expect(mockCreateProjectFromImport).not.toHaveBeenCalled();

    fireEvent.press(utils.getByLabelText('Remove photo'));
    expect(utils.getByText('Add your photo')).toBeTruthy();
  });

  it('generates with the template prompt at the quality its cost buys', async () => {
    const utils = renderScreen();
    await pickPhoto(utils);
    await act(async () => {
      fireEvent.press(utils.getByText(`Generate · ${STYLE.creditCost} credits`));
    });

    expect(mockCreateProjectFromImport).toHaveBeenCalledWith({ ...PICKED, origin: 'library' });
    // A style without template data runs as one fixed sentence around the
    // user's photo, resolved to the server's image numbering.
    expect(navigate).toHaveBeenCalledWith('Processing', {
      projectId: 'p1',
      sourceVersionId: 'v0',
      prompt: 'In image 1, convert to a professional headshot on a neutral background.',
      mask: null,
      quality: 'high',
      referenceImageUris: [],
      referenceRole: 'style',
      label: 'In Photo 1, convert to a professional headshot on a neutral background.',
      template: { styleId: 'headshot', name: STYLE.name, origin: 'upload', imageCount: 1 },
    });
    expect(useProjectStore.getState().current?.id).toBe('p1');
  });

  it("sends a template's reference as image 2", async () => {
    const utils = renderScreen('fluted-glass');
    await pickPhoto(utils);
    await act(async () => {
      fireEvent.press(utils.getByText('Generate · 20 credits'));
    });
    const [, params] = navigate.mock.calls.find(([name]) => name === 'Processing')!;
    expect(params.prompt).toBe(
      'Place image 1 behind fluted glass in the style of image 2, wearing white headphones, with soft, diffused light and a grey ribbed backdrop.'
    );
    expect(params.referenceImageUris).toHaveLength(1);
    expect(params.template).toMatchObject({ styleId: 'fluted-glass', imageCount: 2 });
    expect(params.referenceRole).toBe('style');
  });

  it('sends Character swap as a scene edit', async () => {
    const utils = renderScreen('character-swap');
    await pickPhoto(utils);
    await act(async () => {
      fireEvent.press(utils.getByText('Generate · 20 credits'));
    });
    const [, params] = navigate.mock.calls.find(([name]) => name === 'Processing')!;
    expect(params.referenceRole).toBe('scene');
    expect(params.prompt).toMatch(/^Replace the character in image 2 with image 1/);
  });

  it('opens the guided editor, and reuses the same project on a second trip', async () => {
    const utils = renderScreen();
    await pickPhoto(utils);
    await act(async () => {
      fireEvent.press(utils.getByLabelText('Edit in editor'));
    });
    await act(async () => {
      fireEvent.press(utils.getByLabelText('Edit in editor'));
    });

    // Opened in template mode — the guided editor reads the template itself.
    expect(navigate).toHaveBeenCalledWith('Editor', { projectId: 'p1', templateStyleId: 'headshot' });
    expect(mockCreateProjectFromImport).toHaveBeenCalledTimes(1);
  });

  it('Edit in editor with no photo picks first, then goes straight to the editor', async () => {
    const utils = renderScreen();
    fireEvent.press(utils.getByLabelText('Edit in editor'));
    await act(async () => {
      fireEvent.press(utils.getByLabelText('Choose from Photos'));
    });
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('Editor', expect.objectContaining({ projectId: 'p1' })));
  });

  it('keeps a failed pick on the slot as an inline error', async () => {
    mockPickLibrary.mockRejectedValue(new Error('Photo library access is required to import images.'));
    const utils = renderScreen();
    await pickPhoto(utils);
    expect(utils.getByText('Photo library access is required to import images.')).toBeTruthy();
    expect(utils.getByText('REFERENCE')).toBeTruthy();
  });

  it('cancelling the sheet leaves the screen empty', async () => {
    const utils = renderScreen();
    fireEvent.press(utils.getByLabelText('Add your photo'));
    fireEvent.press(utils.getByLabelText('Cancel'));
    expect(mockPickLibrary).not.toHaveBeenCalled();
    expect(utils.getByText('Add your photo')).toBeTruthy();
  });

  describe('a couple template', () => {
    const COUPLE: Style = {
      id: 'test-couple',
      name: 'Garden wedding',
      description: 'A couple portrait.',
      prompt: 'p',
      beforeUri: null,
      afterUri: 'file:///card.webp',
      heroUri: 'file:///couple-reference.jpg',
      exampleUris: [],
      creditCost: 20,
      pro: false,
      template: {
        referenceRole: 'couple',
        generatingStep: 'Creating your portrait',
        copy: { refTitle: '', refSub: '', photoTitle: '', photoSub: '', bothSub: '', refNeed: '' },
        ideas: [
          {
            label: 'Garden wedding',
            isTemplate: true,
            segments: [
              { kind: 'text', text: 'Recreate ' },
              { kind: 'image', role: 'ref' },
              { kind: 'text', text: ' with ' },
              { kind: 'image', role: 'photo' },
              { kind: 'text', text: ' and ' },
              { kind: 'image', role: 'partner' },
              { kind: 'text', text: '.' },
            ],
          },
        ],
      },
    };
    const PARTNER = { uri: 'file:///tmp/partner.jpg', width: 1000, height: 1400 };

    beforeEach(() => {
      useStyleCatalogStore.setState({ categories: [{ id: 'c', name: 'C', layout: 'scroller', styles: [COUPLE] }] });
    });

    it('asks for two photos, and keeps Generate off until both are in', async () => {
      mockPickLibrary.mockResolvedValueOnce(PICKED).mockResolvedValueOnce(PARTNER);
      const utils = renderScreen('test-couple');
      expect(utils.getByLabelText('Add your photo')).toBeTruthy();
      expect(utils.getByLabelText("Add your partner's photo")).toBeTruthy();
      const generate = () => utils.getByLabelText('Generate · 20 credits').props.accessibilityState.disabled;
      expect(generate()).toBe(true);

      fireEvent.press(utils.getByLabelText('Add your photo'));
      await act(async () => {
        fireEvent.press(utils.getByLabelText('Choose from Photos'));
      });
      expect(generate()).toBe(true); // one person is not a couple

      fireEvent.press(utils.getByLabelText("Add your partner's photo"));
      await act(async () => {
        fireEvent.press(utils.getByLabelText('Choose from Photos'));
      });
      expect(utils.getByLabelText('Remove partner\'s photo')).toBeTruthy();
      expect(utils.getByLabelText('Remove photo')).toBeTruthy();
      expect(generate()).toBe(false);
    });

    it('sends the reference, then the partner, as a couple', async () => {
      mockPickLibrary.mockResolvedValueOnce(PICKED).mockResolvedValueOnce(PARTNER);
      const utils = renderScreen('test-couple');
      fireEvent.press(utils.getByLabelText('Add your photo'));
      await act(async () => {
        fireEvent.press(utils.getByLabelText('Choose from Photos'));
      });
      fireEvent.press(utils.getByLabelText("Add your partner's photo"));
      await act(async () => {
        fireEvent.press(utils.getByLabelText('Choose from Photos'));
      });
      await act(async () => {
        fireEvent.press(utils.getByText('Generate · 20 credits'));
      });
      const [, params] = navigate.mock.calls.find(([name]) => name === 'Processing')!;
      expect(params.referenceRole).toBe('couple');
      expect(params.referenceImageUris).toEqual(['file:///couple-reference.jpg', PARTNER.uri]);
      expect(params.prompt).toBe('Recreate image 2 with image 1 and image 3.');
      expect(params.template).toMatchObject({ styleId: 'test-couple', imageCount: 3 });
    });

    it('has no Edit in editor link, since the editor has no partner slot', () => {
      const utils = renderScreen('test-couple');
      expect(utils.queryByLabelText('Edit in editor')).toBeNull();
    });
  });
});
