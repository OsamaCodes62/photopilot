// mobile/src/platform/reduceMotion.ts
//
// Step 34. One source of truth for AccessibilityInfo's reduce-motion flag —
// three call sites need it (design/components/PromptInput.tsx's placeholder
// rotation, screens/ProcessingScreen.tsx's light sweep, design/components/
// Toast.tsx's rise-in), and each reads/subscribes identically, so it lives
// here once rather than three copies of the same effect.
import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

export function useReduceMotionEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (mounted) setEnabled(value);
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setEnabled);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  return enabled;
}
