// Permissions of the sandboxed app frame. It stays opaque-origin (no
// allow-same-origin, no allow-top-navigation); pointer lock is allowed so a
// first-person app can capture the mouse for look controls.
export const FRAME_SANDBOX = "allow-scripts allow-forms allow-pointer-lock";
export const FRAME_ALLOW =
  "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; pointer-lock";
