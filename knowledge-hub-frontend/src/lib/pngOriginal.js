import { computed, ref, watch } from 'vue';
import { fetchBoundOriginal, saveOriginalBlob } from './workbookOriginal';

export function isPngOriginal(document) {
  const original = document?.originalFile ?? document?.parseMeta?.originalFile;
  return /^\.?png$/i.test(original?.extension || '') ||
    /\.png$/i.test(original?.name || '') ||
    /^image\/png$/i.test(original?.contentType || '');
}

export async function downloadPngOriginal(id) {
  const response = await fetchBoundOriginal(id, 'png-original');
  saveOriginalBlob(await response.blob(), response, 'original.png');
}

export function usePngOriginal(document, visible, pending = ref(false)) {
  const selected = computed(() =>
    visible.value && !pending.value && isPngOriginal(document.value) ? document.value : null,
  );
  const enabled = computed(() => Boolean(selected.value));
  const url = ref('');
  const loading = ref(false);
  const errorKey = ref('');
  const request = ref({ download: false });

  watch([selected, request], async ([current, action], previous, onCleanup) => {
    url.value = '';
    errorKey.value = '';
    loading.value = Boolean(current?.id);
    if (!current?.id) return;

    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl = '';
    onCleanup(() => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    });

    try {
      const response = await fetchBoundOriginal(current.id, 'png-original', signal);
      const blob = await response.blob();
      if (signal.aborted) return;
      if (blob.type !== 'image/png') throw new Error('Expected a PNG original');
      objectUrl = URL.createObjectURL(blob);
      const image = new Image();
      image.src = objectUrl;
      await image.decode();
      if (signal.aborted) return;
      url.value = objectUrl;
      if (action.download && action !== previous?.[1]) {
        saveOriginalBlob(blob, response, 'original.png');
      }
    } catch (error) {
      if (signal.aborted) return;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = '';
      }
      errorKey.value = ({
        401: 'content.manage.pngOriginalSignIn',
        403: 'content.manage.pngOriginalUnavailable',
        404: 'content.manage.pngOriginalUnavailable',
      })[error?.status] ?? 'content.manage.pngOriginalFailed';
    } finally {
      if (!signal.aborted) loading.value = false;
    }
  }, { flush: 'sync', immediate: true });

  function resolveImage(alt, source) {
    if (pending.value) {
      return alt === '原图' && /\.png$/i.test(source) ? '' : undefined;
    }
    if (!isPngOriginal(document.value)) return undefined;
    const original = document.value.originalFile ?? document.value.parseMeta?.originalFile;
    let decodedSource = source;
    try {
      decodedSource = decodeURIComponent(source);
    } catch {
      // Some historic references contain a literal percent sign.
    }
    if (source === original.url || decodedSource === original.name ||
        (alt === '原图' && /\.png$/i.test(decodedSource))) {
      return url.value;
    }
    return undefined;
  }

  function retry() {
    if (!loading.value) request.value = { download: false };
  }

  function download() {
    if (enabled.value && !loading.value) request.value = { download: true };
  }

  return { enabled, url, loading, errorKey, resolveImage, retry, download };
}
