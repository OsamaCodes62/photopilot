// mobile/src/state/toastStore.ts
// Global because it renders above every screen at bottom:106px. Auto-dismisses
// at 2200ms per design/motion.ts — see plan/05-milestone-1.md Step 32.
//
// `tone` exists because the pill's glyph is an ember CHECK. That is right for
// "Saved to Photos" and actively misleading for "Allow photo access in
// Settings to save" — a failure reported with a tick reads as a success the
// user then cannot find in their gallery. It defaults to 'success', so every
// existing caller keeps the pill it already had.
import { create } from 'zustand';

export type ToastTone = 'success' | 'error';

interface ToastState {
  message: string | null;
  tone: ToastTone;
  show(message: string, tone?: ToastTone): void;
  clear(): void;
}

export const useToastStore = create<ToastState>((set) => ({
  message: null,
  tone: 'success',
  show(message, tone = 'success') {
    set({ message, tone });
  },
  clear() {
    // `tone` is deliberately left alone: Toast.tsx keeps rendering the old
    // text through the fade-out, and swapping the glyph underneath it
    // mid-fade would be a visible flicker on the way out.
    set({ message: null });
  },
}));
