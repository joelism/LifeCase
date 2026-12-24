// Only the selected provider's existing non-secret account reference is used.
// An absent account reference is not interpreted as a new provider identity.
export function selectedAccount(accounts,provider) {
  const value=accounts?.[provider];
  const identity=value?.connected ? String(value.accountRef || value.email || '').trim() : '';
  return provider==='drive'?identity.toLowerCase():identity;
}
export function providerCacheIdentity(accounts,provider) {
  if (!accounts?.[provider]?.connected) return '';
  return selectedAccount(accounts,provider) || 'connected';
}
export const providerRefreshNeeded=({loaded,loading,error,checkedAt,attemptedAt,foreground=false,now=Date.now()}) =>
  !loading && (!loaded || Boolean(error) ? !attemptedAt || now-attemptedAt>=120000 :
    !checkedAt || now-checkedAt>=(foreground?120000:300000));
