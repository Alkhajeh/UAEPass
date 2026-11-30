import { gatewayJsonType, loginContextPath } from '../protocol/auth.js';
import type { LoginFields } from '../types.js';

// The /logincontext call each sign-in page makes before it accepts input or polls.

function loginContextFields({ relyingParty, authenticators, sessionDataKey, sp, tenantDomain }: LoginFields, preflight: boolean) {
  return {
    sessionDataKey,
    ...(preflight ? { application: sp, authenticators } : { relyingParty }),
    tenantDomain,
  };
}

export function loginContextUrl(fields: LoginFields, preflight = false): string {
  return `${loginContextPath}?${new URLSearchParams(loginContextFields(fields, preflight))}`;
}

export function loginContext() {
  // The identity host acknowledges this call even without an active sign-in context.
  return Response.json({ status: 'success' }, { headers: { 'Content-Type': gatewayJsonType } });
}
