// Thin fetch wrapper around the VYRO REST API.
const TOKEN_KEY = 'vyro_token';
let token: string = localStorage.getItem(TOKEN_KEY) || '';

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number) {
    super(message || code);
    this.code = code;
    this.status = status;
  }
}

export function setToken(t: string | null): void {
  token = t || '';
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}
export function getToken(): string {
  return token;
}

function handleAuthFailure(status: number, code?: string, message?: string): void {
  if (status === 401) window.dispatchEvent(new CustomEvent('vyro:unauthorized'));
  if (status === 403 && code === 'SUSPENDED') window.dispatchEvent(new CustomEvent('vyro:suspended', { detail: message }));
}

export async function api<T = any>(method: string, path: string, body?: any, signal?: AbortSignal): Promise<T> {
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      signal,
    });
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError('NETWORK', 'Cannot reach the server. Check your connection.', 0);
  }
  let data: any = null;
  const text = await res.text();
  if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  if (!res.ok) {
    handleAuthFailure(res.status, data?.error, data?.message);
    throw new ApiError(data?.error || 'ERROR', data?.message || 'Request failed.', res.status);
  }
  return data as T;
}

/** Multipart upload with real progress events (XHR is needed for upload progress). */
export function uploadWithProgress<T = any>(path: string, form: FormData, onProgress?: (pct: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path);
    if (token) xhr.setRequestHeader('authorization', 'Bearer ' + token);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      let data: any = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
      handleAuthFailure(xhr.status, data?.error, data?.message);
      reject(new ApiError(data?.error || 'UPLOAD_FAILED', data?.message || 'Upload failed.', xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('NETWORK', 'Upload failed. Check your connection.', 0));
    xhr.onabort = () => reject(new ApiError('ABORTED', 'Upload cancelled.', 0));
    xhr.send(form);
  });
}

export function downloadWithProgress(path: string, onProgress?: (pct: number) => void): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', path);
    xhr.responseType = 'blob';
    if (token) xhr.setRequestHeader('authorization', 'Bearer ' + token);
    xhr.onprogress = (e) => { if (e.lengthComputable && e.total > 0 && onProgress) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve(xhr.response as Blob);
      reject(new ApiError(xhr.status === 404 ? 'NOT_FOUND' : 'DOWNLOAD_FAILED', xhr.status === 404 ? 'File is no longer available.' : 'Download failed.', xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('NETWORK', 'Download failed. Check your connection.', 0));
    xhr.send();
  });
}
