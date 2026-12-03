export interface DesktopPermissionState {
  microphone: 'granted' | 'denied' | 'prompt';
  notifications: 'granted' | 'denied' | 'prompt';
  runtime: 'tauri' | 'web-fallback';
}

interface TauriInternals {
  invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

function getTauri(): TauriInternals | null {
  if (typeof globalThis !== 'undefined' && (globalThis as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__) {
    return (globalThis as unknown as { __TAURI_INTERNALS__: TauriInternals }).__TAURI_INTERNALS__;
  }
  return null;
}

export async function checkNativePermissions(): Promise<DesktopPermissionState> {
  const tauri = getTauri();
  if (tauri) {
    return tauri.invoke<DesktopPermissionState>('check_microphone_permission');
  }
  return {
    microphone: 'prompt',
    notifications: 'prompt',
    runtime: 'web-fallback'
  };
}

export async function startNativeRecording(meetingId: string): Promise<{ recordingPath: string; active: boolean }> {
  const tauri = getTauri();
  if (!tauri) {
    throw new Error('Native desktop recording requires the Tauri runtime');
  }
  return tauri.invoke('start_desktop_recording', { meetingId });
}

export async function stopNativeRecording(meetingId: string): Promise<{ recordingPath: string; active: boolean }> {
  const tauri = getTauri();
  if (!tauri) {
    throw new Error('Native desktop recording requires the Tauri runtime');
  }
  return tauri.invoke('stop_desktop_recording', { meetingId });
}

export async function sendNativeNotification(title: string, body: string): Promise<boolean> {
  const tauri = getTauri();
  if (tauri) {
    await tauri.invoke('send_native_notification', { title, body });
    return true;
  }
  return false;
}
