/**
 * @file Authorization + PII policy for POD InC KYC MCP Apps.
 *
 * Two layers on top of authentication (auth/entra.ts):
 *   1. Scope gate — a caller must hold `kyc.read` to use any tool at all.
 *   2. PII tier — only callers holding `kyc.pii.read` see customer contact PII;
 *      everyone else gets it redacted at the server boundary (defense in depth:
 *      the data is already masked, AND low-tier callers never receive it).
 *
 * Scopes are matched from EITHER delegated scopes (`scp`) or app roles (`roles`),
 * so the same policy works for user-delegated and daemon/app-only tokens.
 */
import type { CallerIdentity } from "./entra.ts";
import type { OriginationWorkflow } from "../shared/types.ts";

export const SCOPE_READ = "kyc.read";
export const SCOPE_PII = "kyc.pii.read";

export type PiiTier = "redacted" | "pii";

export interface Authz {
  caller: CallerIdentity;
  canRead: boolean;
  piiTier: PiiTier;
}

function holds(caller: CallerIdentity, scope: string): boolean {
  return caller.scopes.includes(scope) || caller.roles.includes(scope);
}

export function authorize(caller: CallerIdentity): Authz {
  return {
    caller,
    canRead: holds(caller, SCOPE_READ),
    piiTier: holds(caller, SCOPE_PII) ? "pii" : "redacted",
  };
}

const REDACTED = "•••• (PII — requires kyc.pii.read)";

/**
 * Apply the PII tier to a workflow before it leaves the server. For redacted
 * callers, contact fields are dropped entirely (not just masked).
 */
export function applyPii(w: OriginationWorkflow, tier: PiiTier): OriginationWorkflow {
  if (tier === "pii") return w;
  return {
    ...w,
    customer: {
      ...w.customer,
      maskedEmail: REDACTED,
      maskedPhone: REDACTED,
    },
  };
}
