declare module '@free-world/studio' {
  import type { EditorHandle, EditorMountContext } from './src/core/editor-host';
  export function mountEditor(host: EditorMountContext): EditorHandle;
}
