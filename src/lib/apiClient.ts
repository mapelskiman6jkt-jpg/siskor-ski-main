import { getFreshIdToken } from './firebaseClient';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

const RAW_API_BASE = (import.meta as any)?.env?.VITE_API_BASE_URL || '';
const API_BASE = String(RAW_API_BASE).replace(/\/+$/, '');

function resolveApiUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) {
    return url;
  }
  if (url.startsWith('/api') && API_BASE) {
    return `${API_BASE}${url}`;
  }
  return url;
}

export async function apiFetch(
  url: string,
  init?: RequestInit,
  retryOn401: boolean = true
): Promise<Response> {
  const targetUrl = resolveApiUrl(url);

  let token: string | null = null;
  try {
    token = await getFreshIdToken();
  } catch {
    token = 'guest_preview_user';
  }

  const headers = new Headers(init?.headers || {});
  headers.set('Authorization', `Bearer ${token || 'guest_preview_user'}`);

  let res: Response;
  try {
    res = await fetch(targetUrl, {
      ...init,
      headers,
    });
  } catch (err: any) {
    throw new ApiError(err?.message || 'Gagal menghubungi server (Failed to fetch).', 0);
  }

  if (res.status === 401 && retryOn401 && token && token !== 'guest_preview_user') {
    try {
      const refreshedToken = await getFreshIdToken(true);
      headers.set('Authorization', `Bearer ${refreshedToken}`);
      return await fetch(targetUrl, {
        ...init,
        headers,
      });
    } catch {
      // ignore token refresh failure
    }
  }

  return res;
}

export async function apiDeleteJson<T>(url: string): Promise<T> {
  const res = await apiFetch(url, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `Permintaan gagal dengan status ${res.status}.`, res.status);
  }
  return data as T;
}

export async function apiGetJson<T>(url: string): Promise<T> {
  const res = await apiFetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `Permintaan gagal dengan status ${res.status}.`, res.status);
  }
  return data as T;
}

export async function apiPostJson<T>(url: string, payload: unknown): Promise<T> {
  const res = await apiFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `Permintaan gagal dengan status ${res.status}.`, res.status);
  }
  return data as T;
}

export async function apiPutJson<T>(url: string, payload: unknown): Promise<T> {
  const res = await apiFetch(url, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `Permintaan gagal dengan status ${res.status}.`, res.status);
  }
  return data as T;
}

export async function apiPostFormData<T>(url: string, formData: FormData): Promise<T> {
  const res = await apiFetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json' },
    body: formData,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `Unggahan gagal dengan status ${res.status}.`, res.status);
  }
  return data as T;
}

export async function apiPostFormDataNdjson<T>(
  url: string,
  formData: FormData,
  onProgress?: (p: { done: number; total: number; message: string }) => void
): Promise<T> {
  const res = await apiFetch(url, {
    method: 'POST',
    body: formData,
  });

  const ctype = res.headers.get('content-type') ?? '';
  if (!ctype.includes('ndjson') || !res.body) {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(data.error || 'Terjadi kesalahan pada server.', res.status);
    }
    return data as T;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: T | null = null;

  while (true) {
    const { value, done } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    let newlineIdx = buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);
      if (line) {
        const msg = JSON.parse(line);
        if (msg.type === 'progress') {
          onProgress?.({
            done: Number(msg.done ?? 0),
            total: Number(msg.total ?? 0),
            message: String(msg.message ?? 'Memproses...'),
          });
        } else if (msg.type === 'error') {
          throw new ApiError(msg.error || 'Gagal memproses dokumen tugas.', res.status || 500);
        } else if (msg.type === 'result') {
          finalResult = msg.data as T;
        }
      }
      newlineIdx = buffer.indexOf('\n');
    }
    if (done) break;
  }

  if (buffer.trim()) {
    const msg = JSON.parse(buffer.trim());
    if (msg.type === 'error') throw new ApiError(msg.error || 'Gagal memproses dokumen.', res.status || 500);
    if (msg.type === 'result') finalResult = msg.data as T;
  }

  if (!finalResult) {
    throw new ApiError('Server selesai tanpa mengembalikan hasil penilaian.', res.status || 500);
  }
  return finalResult;
}

export async function apiDownloadBlob(url: string, payload: unknown): Promise<Blob> {
  const res = await apiFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new ApiError(err.error || `Gagal mengunduh file (status ${res.status}).`, res.status);
  }

  return res.blob();
}
