import type { RadarApi } from '@radar/contracts';

declare global {
  interface Window {
    /** Exposed by the Electron preload script. Absent when the renderer runs in a plain browser. */
    radar?: RadarApi;
  }
}

export interface ApiHandle {
  api: RadarApi;
  /** True when data comes from the synthetic mock instead of a real workspace. */
  mock: boolean;
}

export async function loadApi(): Promise<ApiHandle> {
  if (window.radar) return { api: window.radar, mock: false };
  // The mock is only bundled into development and test builds.
  if (import.meta.env.DEV || import.meta.env.MODE === 'test') {
    const { createMockApi } = await import('@radar/mock-api');
    return { api: createMockApi(), mock: true };
  }
  throw new Error('后端接口不可用：请在桌面应用中打开。');
}
