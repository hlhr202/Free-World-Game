import type { EditorHandle, EditorMode, EditorMountContext } from '@free-world/engine';
import { createRoot, type Root } from 'react-dom/client';
import { StudioWorkbench, type StudioShellBridge } from './workbench/studio-workbench';

export type { EditorHandle, EditorMode, EditorMountContext };
export * from './state/studio-types';

export function mountEditor(host: EditorMountContext): EditorHandle {
  const parent = host.container ?? document.getElementById('app') ?? document.body;
  const mountEl = document.createElement('div');
  mountEl.dataset['testid'] = 'studio-editor-host';
  parent.appendChild(mountEl);

  let fallbackOpen = true;
  let fallbackMode: EditorMode = 'edit';

  const bridge: StudioShellBridge = {
    setOpen: (nextOpen: boolean) => {
      fallbackOpen = nextOpen;
    },
    setMode: (nextMode: EditorMode) => {
      fallbackMode = nextMode;
    },
    getOpen: () => fallbackOpen,
    getMode: () => fallbackMode,
  };

  let root: Root | null = createRoot(mountEl);
  root.render(<StudioWorkbench host={host} bridge={bridge} />);

  let destroyed = false;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    host.engineHost?.mountCanvasTo(null);
    if (host.store.getState().playSnapshot !== null) {
      host.store.getState().exitPlaySnapshot();
    }
    root?.unmount();
    root = null;
    mountEl.remove();
  };

  return {
    destroy,
    unmount: destroy,
    setMode: (mode: EditorMode) => bridge.setMode(mode),
    getMode: () => bridge.getMode(),
    isOpen: () => bridge.getOpen(),
    toggle: () => bridge.setOpen(!bridge.getOpen()),
  };
}
