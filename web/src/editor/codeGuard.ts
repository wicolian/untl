import { useCallback, useRef } from "react";

// The Code tab unmounts when another tab opens. This asks first when the code
// has edits that were not saved as a version, as its old Close button did.
export function useCodeGuard() {
  const dirty = useRef(false);
  const onDirty = useCallback((value: boolean) => {
    dirty.current = value;
  }, []);
  const leave = useCallback(
    () =>
      !dirty.current ||
      window.confirm("Leave the code? Your unsaved changes will be lost."),
    [],
  );
  return { onDirty, leave };
}
