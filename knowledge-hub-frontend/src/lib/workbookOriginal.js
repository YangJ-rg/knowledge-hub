export async function downloadWorkbookOriginal(id) {
  const response = await fetch(`/api/documents/${encodeURIComponent(id)}/workbook-original`, {
    cache: 'no-store',
    handleAuthErrorsLocally: true,
  });
  if (!response.ok) {
    const error = new Error('Workbook original unavailable');
    error.status = response.status;
    throw error;
  }
  const url = URL.createObjectURL(await response.blob());
  const link = window.document.createElement('a');
  const encodedName = response.headers.get('Content-Disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  link.download = encodedName ? decodeURIComponent(encodedName) : 'workbook.xlsx';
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
