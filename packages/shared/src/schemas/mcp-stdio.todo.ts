/**
 * TODO(mcp-stdio-adapter): Optional standalone MCP Stdio bridge contract.
 *
 * The Vite+ dev plugin (`vite-plugins/assets-debug-plugin.ts`) exposes
 * `/__debug/*` and `/__authoring/*` HTTP endpoints directly for Playwright and CLI scripts.
 * An external MCP stdio process can wrap these routes using `MCP_HTTP_ROUTE_MAP`.
 */

export type McpToolName =
  | 'debug_health'
  | 'debug_get_snapshot'
  | 'debug_send_command'
  | 'debug_get_screenshot'
  | 'authoring_save_domain';

export interface McpHttpRouteBinding {
  readonly method: 'GET' | 'POST';
  readonly path: `/__debug/${string}` | `/__authoring/${string}`;
  readonly description: string;
}

export const MCP_HTTP_ROUTE_MAP: Readonly<Record<McpToolName, McpHttpRouteBinding>> = {
  debug_health: {
    method: 'GET',
    path: '/__debug/health',
    description: 'Check live debug server readiness, uptime, and pending command count.',
  },
  debug_get_snapshot: {
    method: 'GET',
    path: '/__debug/snapshot',
    description: 'Fetch the latest ECS/rendering telemetry snapshot pushed by the browser.',
  },
  debug_send_command: {
    method: 'POST',
    path: '/__debug/command',
    description:
      'Enqueue a live debug command (e.g. quality switch, reset, capture) for browser execution.',
  },
  debug_get_screenshot: {
    method: 'GET',
    path: '/__debug/screenshot',
    description: 'Retrieve the latest captured WebGPU canvas PNG frame.',
  },
  authoring_save_domain: {
    method: 'POST',
    path: '/__authoring/save',
    description:
      'Atomically persist a validated authoring domain JSON file under packages/shared/src/data/authored/.',
  },
} as const;

export interface McpDebugBridgeContract {
  readonly todoTag: 'TODO(mcp-stdio-adapter)';
  readonly serverBaseUrl: string;
  readonly routeMap: Readonly<Record<McpToolName, McpHttpRouteBinding>>;
  callTool<TResult = unknown>(
    tool: McpToolName,
    args?: Readonly<Record<string, unknown>>,
  ): Promise<TResult>;
  healthCheck(): Promise<{ readonly ok: boolean; readonly status: string }>;
  close(): Promise<void>;
}
