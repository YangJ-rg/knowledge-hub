export async function downloadWorkbookOriginal(id) {
  const response = await fetchBoundOriginal(id, 'workbook-original');
  saveOriginalBlob(await response.blob(), response, 'workbook.xlsx');
}

export async function fetchBoundOriginal(id, endpoint, signal) {
  const response = await fetch(`/api/documents/${encodeURIComponent(id)}/${endpoint}`, {
    signal,
    cache: 'no-store',
    handleAuthErrorsLocally: true,
  });
  if (!response.ok) {
    const error = new Error('Original file unavailable');
    error.status = response.status;
    throw error;
  }
  return response;
}

export function saveOriginalBlob(blob, response, fallbackName) {
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement('a');
  const encodedName = response.headers.get('Content-Disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  link.download = encodedName ? decodeURIComponent(encodedName) : fallbackName;
  link.href = url;
  window.document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function originalDownloadErrorKey(error) {
  if (error?.status === 401) return 'content.manage.originalSignIn';
  if (error?.status === 403) return 'content.manage.originalForbidden';
  if (error?.status === 404) return 'content.manage.originalUnavailable';
  return 'content.manage.originalRetry';
}
