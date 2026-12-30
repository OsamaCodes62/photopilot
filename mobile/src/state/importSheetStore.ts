// mobile/src/state/importSheetStore.ts
//
// Why this exists: the Import sheet has to render ABOVE the custom tab bar
// (app/TabBar.tsx), which is absolutely positioned by react-navigation's
// bottom-tabs as a sibling of the active tab's own screen content, one
// level higher in the tree than anything Home renders inside itself. A
// BottomSheet mounted inside HomeScreen can raise its OWN zIndex all it
// wants — that only wins against siblings within HomeScreen's own render
// tree, not against the tab bar's container, which react-navigation mounts
// outside it. The fix (app/ImportSheetHost.tsx) hoists the actual Scrim/
// BottomSheet to a sibling of the whole navigator in App.tsx, so it's
// what's on top; this store is just the thin open/close signal connecting
// HomeScreen's "+ New photo" button to that hoisted host.
import { create } from 'zustand';

interface ImportSheetState {
  open: boolean;
  setOpen(open: boolean): void;
}

export const useImportSheetStore = create<ImportSheetState>((set) => ({
  open: false,
  setOpen(open) {
    set({ open });
  },
}));
