import { escapeJsonForScript } from "../url";
import { installClientBridge, type ClientBridgeConfig } from "./client-bridge";

export function serializeClientBridge(config: ClientBridgeConfig): string {
  return `(${installClientBridge.toString()})(${escapeJsonForScript(config)});`;
}
