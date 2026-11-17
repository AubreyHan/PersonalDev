const TOKEN_KEY = 'english_word_token';
const USER_KEY = 'english_word_user';
const DB_OWNER_KEY = 'english_word_db_owner';

let unauthorizedHandler: (() => void) | null = null;
let isHandlingUnauthorized = false;

export function registerUnauthorizedHandler(handler: () => void): void {
  unauthorizedHandler = handler;
}

export function getStoredToken(): string | null {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredAuth(token: string, user: any): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearStoredAuth(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export function getStoredUser(): any | null {
  if (typeof localStorage === 'undefined') return null;
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function getStoredDbOwner(): string | null {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem(DB_OWNER_KEY);
}

export function setStoredDbOwner(userId: string): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(DB_OWNER_KEY, userId);
}

export function clearStoredDbOwner(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(DB_OWNER_KEY);
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(options.headers || {});

  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(path, {
    ...options,
    headers,
  });

  if (!response.ok) {
    if (
      response.status === 401 &&
      !path.includes('/api/auth/login') &&
      unauthorizedHandler &&
      !isHandlingUnauthorized
    ) {
      isHandlingUnauthorized = true;
      try {
        unauthorizedHandler();
      } finally {
        isHandlingUnauthorized = false;
      }
    }

    let errBody: any;
    try {
      errBody = await response.json();
    } catch {
      errBody = { message: `请求失败 (${response.status})` };
    }
    const error: any = new Error(errBody.message || '网络请求错误');
    error.status = response.status;
    error.data = errBody;
    throw error;
  }

  return response.json();
}
