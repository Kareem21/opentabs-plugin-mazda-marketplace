import { ToolError, getAuthCache, setAuthCache, waitUntil } from '@opentabs-dev/plugin-sdk';

export const fbRequire = <T = unknown>(moduleName: string): T | undefined => {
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

type RelayQuery = { params?: { providedVariables?: Record<string, { get: () => unknown }> } };

export function withProviders(name: string, variables: Record<string, unknown>) {
  const providers = fbRequire<RelayQuery>(name + '.graphql')?.params?.providedVariables ?? {};
  const result = { ...variables };
  for (const [key, provider] of Object.entries(providers)) {
    if (key.startsWith('__relay_internal__')) result[key] = provider.get();
  }
  return result;
}

function resolveDocId(name: string) {
  const id = fbRequire<string>(name + '_facebookRelayOperation');
  if (!id || !/^\d+$/.test(String(id)))
    throw ToolError.internal('Open a signed-in Marketplace search tab to load ' + name);
  return String(id);
}

export const graphql = async <T = unknown>(
  operationName: string,
  variables: Record<string, unknown>,
  signal: AbortSignal,
): Promise<T[]> => {
  const auth = requireAuth();
  const docId = resolveDocId(operationName);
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
  const lines = (await resp.text())
    .replace(/^for \(;;\);/, '')
    .trim()
    .split(/\r?\n/);
  const data: T[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const json = JSON.parse(line) as { data?: T; errors?: { code?: number; severity?: string }[] };
    for (const error of json.errors ?? []) {
      if ([4, 17, 32, 613].includes(error.code ?? 0)) throw ToolError.rateLimited('Marketplace rate limit');
      if ([102, 190].includes(error.code ?? 0)) throw ToolError.auth('Facebook session expired');
    }
    const failure = json.errors?.find((e) => e.severity !== 'WARNING' || !json.data);
    if (failure) throw ToolError.internal('GraphQL error ' + (failure.code ?? 'unknown'));
    if (json.data) data.push(json.data);
  }
  if (!data.length) throw ToolError.internal('GraphQL response contained no data');
  return data;
};
