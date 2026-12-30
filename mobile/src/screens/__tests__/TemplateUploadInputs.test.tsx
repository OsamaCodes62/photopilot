// A template that asks for more than a photo: a required list (hobbies) and
// two optional text fields. The grammar is in domain/templateInputs.ts; this
// is the Template upload form drawing it and sending what it produced.
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const mockPickLibrary = jest.fn();
jest.mock('../../platform/pickImage', () => ({
  pickImageFromLibrary: () => mockPickLibrary(),
  pickImageFromCamera: jest.fn(),
}));

const mockCreateProjectFromImport = jest.fn();
jest.mock('../../domain/createProject', () => ({
  createProjectFromImport: (image: unknown) => mockCreateProjectFromImport(image),
}));

import { TemplateUploadScreen } from '../TemplateUploadScreen';
import { useEntitlementStore } from '../../state/entitlementStore';
import { useProjectStore } from '../../state/projectStore';
import { useStyleCatalogStore } from '../../state/styleCatalogStore';
import type { Style } from '../../domain/styleCatalog';
import type { TemplateSegment, TemplateSpec } from '../../domain/templates';

const METRICS = {
  frame: { x: 0, y: 0, width: 402, height: 874 },
  insets: { top: 54, left: 0, right: 0, bottom: 34 },
};

const t = (text: string) => ({ kind: 'text' as const, text });
const PIN_SEGMENTS: TemplateSegment[] = [
  t('Turn the person in '),
  { kind: 'image', role: 'photo' },
  t(' into an enamel-pin illustration, surrounded by enamel pins for: '),
  { kind: 'list', key: 'hobbies', placeholder: 'your hobbies' },
  { kind: 'optional', key: 'name', segments: [t(', a name tag reading '), { kind: 'blank', key: 'name', placeholder: 'your name', defaultValue: '' }] },
  t('.'),
];
const SPEC: TemplateSpec = {
  ideas: [{ label: 'Pins', isTemplate: true, segments: PIN_SEGMENTS }],
  generatingStep: 'Making your pins',
  copy: { refTitle: '', refSub: '', photoTitle: '', photoSub: '', bothSub: '', refNeed: '' },
  inputs: [
    { kind: 'text', key: 'name', label: 'NAME', required: false, maxLength: 12 },
    { kind: 'list', key: 'hobbies', label: 'HOBBIES', itemLabel: 'hobby', required: true, min: 3, max: 4, itemMaxLength: 20, suggestions: ['cooking'] },
  ],
};
const STYLE: Style = {
  id: 'pins',
  name: 'Pin sheet',
  prompt: '',
  description: '',
  beforeUri: null,
  afterUri: null,
  heroUri: null,
  exampleUris: [],
  creditCost: 20,
  pro: false,
  template: SPEC,
};

const PICKED = { uri: 'file:///tmp/me.jpg', width: 1200, height: 1600 };
const navigate = jest.fn();

function renderScreen() {
  const props = {
    route: { key: 'TemplateUpload', name: 'TemplateUpload', params: { styleId: STYLE.id } },
    navigation: { navigate, goBack: jest.fn(), addListener: () => () => undefined },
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

function addHobby(utils: ReturnType<typeof renderScreen>, text: string) {
  fireEvent.changeText(utils.getByLabelText(/^Add (a|another) hobby$/), `${text},`);
}

describe('Template upload with declared inputs', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPickLibrary.mockResolvedValue(PICKED);
    mockCreateProjectFromImport.mockResolvedValue({ id: 'p1', versions: [{ id: 'v0' }] });
    useEntitlementStore.setState({ credits: 120, subscribed: false });
    useProjectStore.setState({ current: null });
    useStyleCatalogStore.setState({
      categories: [{ id: 'start-here', name: 'Start here', layout: 'scroller', styles: [STYLE] }],
    });
  });

  it('labels each field required or optional and shows the list limit', () => {
    const { getByText, getAllByText } = renderScreen();
    expect(getByText('HOBBIES')).toBeTruthy();
    expect(getByText('NAME')).toBeTruthy();
    expect(getAllByText('REQUIRED')).toHaveLength(1);
    expect(getAllByText('OPTIONAL')).toHaveLength(1);
    expect(getByText('0/4')).toBeTruthy();
  });

  it('keeps Generate off, and says why, until the list has enough items', async () => {
    const utils = renderScreen();
    await pickPhoto(utils);
    const generate = () => utils.getByLabelText(/^Generate/);
    expect(generate().props.accessibilityState.disabled).toBe(true);
    expect(generate().props.accessibilityHint).toBe('Add at least 3: hobbies');

    addHobby(utils, 'tennis');
    addHobby(utils, 'camera');
    expect(generate().props.accessibilityState.disabled).toBe(true);
    // A suggestion adds in one tap, and a repeat cannot be added twice.
    fireEvent.press(utils.getByLabelText('Add cooking'));
    expect(utils.queryByLabelText('Add cooking')).toBeNull();
    expect(utils.getByText('3/4')).toBeTruthy();
    expect(generate().props.accessibilityState.disabled).toBe(false);
  });

  it('removes an item with its chip', async () => {
    const utils = renderScreen();
    addHobby(utils, 'tennis');
    expect(utils.getByLabelText('Remove tennis')).toBeTruthy();
    fireEvent.press(utils.getByLabelText('Remove tennis'));
    expect(utils.queryByLabelText('Remove tennis')).toBeNull();
    expect(utils.getByText('0/4')).toBeTruthy();
  });

  it('sends the list, and leaves the optional name out when it is empty', async () => {
    const utils = renderScreen();
    await pickPhoto(utils);
    addHobby(utils, 'tennis');
    addHobby(utils, 'camera');
    addHobby(utils, 'books');
    await act(async () => {
      fireEvent.press(utils.getByLabelText(/^Generate/));
    });
    expect(navigate).toHaveBeenCalledWith(
      'Processing',
      expect.objectContaining({
        prompt: 'Turn the person in image 1 into an enamel-pin illustration, surrounded by enamel pins for: tennis, camera, books.',
      })
    );
  });

  it('adds the optional name fragment when a name is typed', async () => {
    const utils = renderScreen();
    await pickPhoto(utils);
    addHobby(utils, 'tennis');
    addHobby(utils, 'camera');
    addHobby(utils, 'books');
    fireEvent.changeText(utils.getByLabelText('name'), 'Janice');
    await act(async () => {
      fireEvent.press(utils.getByLabelText(/^Generate/));
    });
    expect(navigate).toHaveBeenCalledWith(
      'Processing',
      expect.objectContaining({
        prompt:
          'Turn the person in image 1 into an enamel-pin illustration, surrounded by enamel pins for: tennis, camera, books, a name tag reading Janice.',
      })
    );
  });
});
