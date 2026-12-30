import { ToolError, getAuthCache, setAuthCache, waitUntil } from '@opentabs-dev/plugin-sdk';

const fbRequire = <T = unknown>(moduleName: string): T | undefined => {
  try {
    const req = (globalThis as Record<string, unknown>).require as ((name: string) => T) | undefined;
    if (typeof req !== 'function') return undefined;
    return req(moduleName);
  } catch {
    return undefined;
  }
};

interface FacebookAuth {
  userId: string;
  fbDtsg: string;
  lsd: string;
}

const getAuth = (): FacebookAuth | null => {
  const cached = getAuthCache<FacebookAuth>('facebook');
  if (cached?.userId && cached?.fbDtsg && cached?.lsd) return cached;
  const userId = fbRequire<{ USER_ID?: string }>('CurrentUserInitialData')?.USER_ID ?? undefined;
  const fbDtsg = fbRequire<{ token?: string }>('DTSGInitialData')?.token ?? undefined;
  const lsd = fbRequire<{ token?: string }>('LSD')?.token ?? undefined;
  if (!userId || !fbDtsg || !lsd) return null;
  const auth: FacebookAuth = { userId, fbDtsg, lsd };
  setAuthCache('facebook', auth);
  return auth;
};

export const isAuthenticated = (): boolean => getAuth() !== null;

export const waitForAuth = async (): Promise<boolean> => {
  try {
    await waitUntil(() => isAuthenticated(), { interval: 500, timeout: 5000 });
    return true;
  } catch {
    return false;
  }
};

const requireAuth = (): FacebookAuth => {
  const auth = getAuth();
  if (!auth) throw ToolError.auth('Not authenticated — please log in to Facebook.');
  return auth;
};

const getDocIdCache = (): Record<string, string> => {
  const g = globalThis as Record<string, unknown>;
  if (!g.__fbDocIdCache || typeof g.__fbDocIdCache !== 'object') g.__fbDocIdCache = {};
  return g.__fbDocIdCache as Record<string, string>;
};

const populateFromSSRScripts = (cache: Record<string, string>): void => {
  if (typeof document === 'undefined') return;
  const scripts = document.querySelectorAll('script');
  const pattern =
    /"queryID"\s*:\s*"(\d{10,})"\s*,\s*"variables"\s*:\s*\{[^}]*\}\s*,\s*"queryName"\s*:\s*"([A-Za-z]+Query|[A-Za-z]+Mutation)"/g;
  for (const script of scripts) {
    const text = script.textContent ?? '';
    for (const match of text.matchAll(pattern)) {
      const queryId = match[1];
      const queryName = match[2];
      if (queryName && queryId && !cache[queryName]) cache[queryName] = queryId;
    }
  }
};

const populateDocIdCache = (): void => {
  const knownOps = [
    'CometMarketplaceRootQuery',
    'CometMarketplaceSearchContentContainerQuery',
    'CometMarketplaceSearchRootQuery',
    'CometMarketplaceBuyingRootContentQuery',
    'CometSaveDashboardRootQuery',
    'CometSavePrimaryNavigationQuery',
  ];
  const cache = getDocIdCache();
  for (const op of knownOps) {
    if (cache[op]) continue;
    const id = fbRequire<string>(`${op}_facebookRelayOperation`);
    if (id !== undefined) cache[op] = String(id);
  }
  populateFromSSRScripts(cache);
};

populateDocIdCache();

export const resolveDocId = (operationName: string): string => {
  const freshId = fbRequire<string>(`${operationName}_facebookRelayOperation`);
  if (freshId !== undefined) {
    const cache = getDocIdCache();
    cache[operationName] = String(freshId);
    return String(freshId);
  }
  const cached = getDocIdCache()[operationName];
  if (cached) return cached;
  throw ToolError.internal(
    `Could not resolve doc_id for ${operationName}. ` +
      'The required Relay module may not be loaded — try navigating to the relevant Facebook page first.',
  );
};

export const graphql = async <T = unknown>(
  operationName: string,
  variables: Record<string, unknown> = {},
  pageDocId?: string,
  signal?: AbortSignal,
): Promise<T[]> => {
  const auth = requireAuth();
  const docId = pageDocId ?? resolveDocId(operationName);
  const body = new URLSearchParams({
    av: auth.userId,
    __user: auth.userId,
    __a: '1',
    __comet_req: '15',
    fb_dtsg: auth.fbDtsg,
    lsd: auth.lsd,
    fb_api_caller_class: 'RelayModern',
    fb_api_req_friendly_name: operationName,
    doc_id: docId,
    variables: JSON.stringify(variables),
    server_timestamps: 'true',
  });
  const resp = await fetch('/api/graphql/', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: '*/*',
      'X-FB-Friendly-Name': operationName,
    },
    body: body.toString(),
    credentials: 'include',
  });
  if (resp.status === 429) throw ToolError.rateLimited('Marketplace rate limit');
  if (resp.status === 401 || resp.status === 403) throw ToolError.auth('Marketplace access unavailable');
  if (!resp.ok) throw ToolError.internal(`GraphQL request failed with status ${resp.status}`);
  const lines = (await resp.text()).replace(/^for \(;;\);/, '').trim().split(/\r?\n/);
  const data: T[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const json = JSON.parse(line) as {data?: T; errors?: {code?:number}[]};
    for (const error of json.errors ?? []) {
      if ([4,17,32,613].includes(error.code ?? 0)) throw ToolError.rateLimited('Marketplace rate limit');
      if ([102,190].includes(error.code ?? 0)) throw ToolError.auth('Facebook session expired');
    }
    if (json.data) data.push(json.data);
  }
  if (!data.length) throw ToolError.internal('GraphQL response contained no data');
  return data;
};
