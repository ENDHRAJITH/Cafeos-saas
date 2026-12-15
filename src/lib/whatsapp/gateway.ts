import "server-only";
import * as evolution from "./evolution";
import * as openwa from "./openwa";
import type { ConnectResult, ConnectionState, GatewayConfig } from "./evolution";

/**
 * The self-hosted WhatsApp gateway a business chose: OpenWA or Evolution API.
 * Both link a normal WhatsApp account through WhatsApp Web and offer the same
 * five operations, so the worker and the settings page don't care which.
 */
export { GatewayError, allowInsecureGateway, type ConnectResult, type ConnectionState, type GatewayConfig, type GatewayProvider } from "./evolution";

const impl = (cfg: GatewayConfig) => (cfg.provider === "openwa" ? openwa : evolution);

export const ensureInstance = (cfg: GatewayConfig): Promise<void> => impl(cfg).ensureInstance(cfg);
export const connect = (cfg: GatewayConfig): Promise<ConnectResult> => impl(cfg).connect(cfg);
export const connectionState = (cfg: GatewayConfig): Promise<ConnectionState> => impl(cfg).connectionState(cfg);
export const logout = (cfg: GatewayConfig): Promise<void> => impl(cfg).logout(cfg);
export const sendText = (cfg: GatewayConfig, number: string, text: string): Promise<string | null> => impl(cfg).sendText(cfg, number, text);
