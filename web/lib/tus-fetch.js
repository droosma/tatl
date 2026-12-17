// Minimal tus 1.0 client over fetch, for the service worker (no XHR there).
// kind: 'auth' = sign-in needed, 'retry' = network or 5xx (try later), 'fatal' = the server refused the file.
export class UploadError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

/** Throws UploadError for a login redirect, 401/403, 5xx and any other non-2xx. Returns the response otherwise. */
export function check(response) {
  const { status, type } = response;
  if (type === 'opaqueredirect' || (status >= 300 && status < 400)) throw new UploadError('auth', 'redirected to login');
  if (status === 401 || status === 403) throw new UploadError('auth', String(status));
  if (status >= 500) throw new UploadError('retry', String(status));
  if (status < 200 || status >= 300) throw new UploadError('fatal', String(status));
  return response;
}

/** The recording id of a finished upload whose final PATCH answer was lost, or null when the server has no recording for it. */
export async function finishedRecording(uploadUrl, fetchFn = fetch) {
  const fileId = new URL(uploadUrl, 'http://x').pathname.split('/').pop();
  const response = await fetchFn(`/api/upload-result/${encodeURIComponent(fileId)}`, { redirect: 'manual' });
  return response.ok ? (await response.json()).id : null;
}

const b64 = (text) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const encode = (metadata) => Object.entries(metadata).map(([k, v]) => `${k} ${b64(String(v))}`).join(',');

/** Uploads file in chunks; resumes at uploadUrl when given. onProgress(sent, total) runs at the start offset and after each chunk. Returns { recordingId, uploadUrl }. */
export async function tusUpload({ file, endpoint, metadata, uploadUrl, fetchFn = fetch, chunkSize = 5 * 1024 * 1024, onUrl, onProgress }) {
  const send = async (url, init) => {
    let response;
    try {
      response = await fetchFn(url, { redirect: 'manual', ...init, headers: { 'Tus-Resumable': '1.0.0', ...init.headers } });
    } catch (e) {
      throw new UploadError('retry', e.message);
    }
    return response;
  };

  let offset = 0;
  if (uploadUrl) {
    const head = await send(uploadUrl, { method: 'HEAD' });
    // The server dropped the upload (expired or finished). A finished one has a recording: use it. Otherwise start again.
    if (head.status === 404 || head.status === 410) {
      const recordingId = await finishedRecording(uploadUrl, fetchFn).catch(() => null);
      if (recordingId) return { recordingId, uploadUrl };
      uploadUrl = null;
    }
    else offset = Number(check(head).headers.get('Upload-Offset'));
  }
  if (!uploadUrl) {
    const created = check(await send(endpoint, {
      method: 'POST', headers: { 'Upload-Length': String(file.size), 'Upload-Metadata': encode(metadata) },
    }));
    uploadUrl = created.headers.get('Location');
    await onUrl?.(uploadUrl);
  }

  let recordingId = null;
  onProgress?.(offset, file.size);
  while (offset < file.size) {
    const body = file.slice(offset, offset + chunkSize);
    const response = check(await send(uploadUrl, {
      method: 'PATCH', body, headers: { 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' },
    }));
    offset = Number(response.headers.get('Upload-Offset'));
    recordingId = response.headers.get('X-Tatl-Recording');
    onProgress?.(offset, file.size);
  }
  if (!recordingId) throw new UploadError('retry', 'no recording id');
  return { recordingId, uploadUrl };
}
