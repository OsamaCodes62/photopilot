// One render pass over every glyph. Visual fidelity (stroke weight, the
// "no glyph heavier than its neighbours" acceptance clause in
// plan/05-milestone-1.md Step 8) is a manual on-device gallery check, not
// something Jest can assert — this catches the other class of bug: a bad
// import, a malformed path string, a crash on mount.
import React from 'react';
import { render } from '@testing-library/react-native';
import { SparkleIcon } from '../sparkle';
import { PlusIcon } from '../plus';
import { ChevronBackIcon } from '../chevronBack';
import { KebabIcon } from '../kebab';
import { VersionMarkerIcon } from '../versionMarker';
import { CheckIcon } from '../check';
import { SelectAreaIcon } from '../selectArea';
import { EraseIcon } from '../erase';
import { AdjustIcon } from '../adjust';
import { SaveIcon } from '../save';
import { UndoIcon } from '../undo';
import { RedoIcon } from '../redo';
import { ShareIcon } from '../share';
import { HistoryIcon } from '../history';
import { ErrorMarkIcon } from '../errorMark';
import { CloseIcon } from '../close';
import { ChevronDisclosureIcon } from '../chevronDisclosure';
import { TabHomeIcon } from '../tabHome';
import { TabProjectsIcon } from '../tabProjects';
import { TabProfileIcon } from '../tabProfile';
import { CropIcon } from '../crop';
import { RotateIcon } from '../rotate';
import { FlipIcon } from '../flip';
import { PhotoLibraryIcon } from '../photoLibrary';
import { CameraIcon } from '../camera';
import { CompareChevronIcon } from '../compareChevron';
import { CompareIcon } from '../compare';
import { BoltIcon } from '../bolt';
import { WifiOffIcon } from '../wifiOff';
import { PencilIcon } from '../pencil';

const GLYPHS: [string, React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>][] = [
  ['SparkleIcon', SparkleIcon],
  ['PlusIcon', PlusIcon],
  ['ChevronBackIcon', ChevronBackIcon],
  ['KebabIcon', KebabIcon],
  ['VersionMarkerIcon', VersionMarkerIcon],
  ['CheckIcon', CheckIcon],
  ['SelectAreaIcon', SelectAreaIcon],
  ['EraseIcon', EraseIcon],
  ['AdjustIcon', AdjustIcon],
  ['SaveIcon', SaveIcon],
  ['UndoIcon', UndoIcon],
  ['RedoIcon', RedoIcon],
  ['ShareIcon', ShareIcon],
  ['HistoryIcon', HistoryIcon],
  ['ErrorMarkIcon', ErrorMarkIcon],
  ['CloseIcon', CloseIcon],
  ['ChevronDisclosureIcon', ChevronDisclosureIcon],
  ['TabHomeIcon', TabHomeIcon],
  ['TabProjectsIcon', TabProjectsIcon],
  ['TabProfileIcon', TabProfileIcon],
  ['CropIcon', CropIcon],
  ['RotateIcon', RotateIcon],
  ['FlipIcon', FlipIcon],
  ['PhotoLibraryIcon', PhotoLibraryIcon],
  ['CameraIcon', CameraIcon],
  ['CompareChevronIcon', CompareChevronIcon],
  ['CompareIcon', CompareIcon],
  ['BoltIcon', BoltIcon],
  ['WifiOffIcon', WifiOffIcon],
  ['PencilIcon', PencilIcon],
];

describe('icon set', () => {
  // Step 8's own ~25 spec, plus CompareIcon (EditorScreen.tsx's header
  // compare toggle, added after that step), RedoIcon (the brush-mode
  // full-screen mask editor's redo button, undo.tsx's mirror), and BoltIcon
  // (the startup sign-in bonus pitch, design/components/SignInBonusModal.tsx),
  // and WifiOffIcon + PencilIcon (the template flow's offline banner and
  // guided editor's "Edit as text").
  it('has exactly 30 glyphs', () => {
    expect(GLYPHS.length).toBe(30);
  });

  it.each(GLYPHS)('%s renders without throwing', (_name, IconComponent) => {
    expect(() => render(<IconComponent />)).not.toThrow();
  });
});
