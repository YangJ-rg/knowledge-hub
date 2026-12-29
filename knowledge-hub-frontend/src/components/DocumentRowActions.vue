<script setup>
import { Delete, Download, House, Loading, More, Promotion, Refresh, View } from '@element-plus/icons-vue';
import { t } from '../i18n';

defineProps({
  row: { type: Object, required: true },
  owned: { type: Boolean, required: true },
  downloadLoading: Boolean,
  downloadError: { type: String, default: '' },
});
defineEmits(['preview', 'download', 'publish', 'resubmit', 'make-public', 'delete']);
</script>

<template>
  <div class="document-row-actions">
    <button
      type="button"
      :title="row.reviewStatus === 'approved' ? t('content.manage.publish') : t('content.manage.approvalRequired')"
      :disabled="row.status !== 0 || row.reviewStatus !== 'approved' || !owned"
      @click="$emit('publish')"
    >
      <el-icon><Promotion /></el-icon>
    </button>
    <button
      v-if="row.reviewStatus === 'rejected'"
      type="button"
      :title="t('content.manage.retryReview')"
      :disabled="!owned"
      @click="$emit('resubmit')"
    >
      <el-icon><Refresh /></el-icon>
    </button>
    <button type="button" :title="t('content.manage.preview')" @click="$emit('preview')">
      <el-icon><View /></el-icon>
    </button>
    <button
      type="button"
      :title="t('content.manage.download')"
      :disabled="downloadLoading"
      :aria-busy="downloadLoading"
      @click="$emit('download')"
    >
      <el-icon :class="{ 'is-loading': downloadLoading }"><Loading v-if="downloadLoading" /><Download v-else /></el-icon>
    </button>
    <el-dropdown trigger="click">
      <button type="button" :title="t('content.manage.more')">
        <el-icon><More /></el-icon>
      </button>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item @click="$emit('preview')">
            <el-icon><View /></el-icon>
            {{ t('content.call.details') }}
          </el-dropdown-item>
          <el-dropdown-item
            :disabled="row.status !== 0 || row.reviewStatus !== 'approved' || !owned"
            @click="$emit('publish')"
          >
            <el-icon><Promotion /></el-icon>
            {{ t('content.manage.publishDocument') }}
          </el-dropdown-item>
          <el-dropdown-item
            v-if="row.reviewStatus === 'rejected'"
            :disabled="!owned"
            @click="$emit('resubmit')"
          >
            <el-icon><Refresh /></el-icon>
            {{ t('content.manage.uploadAndReview') }}
          </el-dropdown-item>
          <el-dropdown-item
            :disabled="
              row.status !== 1 ||
              row.isPublic ||
              !owned
            "
            @click="$emit('make-public')"
          >
            <el-icon><House /></el-icon>
            {{ t('content.manage.publicAction') }}
          </el-dropdown-item>
          <el-dropdown-item
            divided
            :disabled="!owned"
            @click="$emit('delete')"
          >
            <el-icon><Delete /></el-icon>
            {{ t('content.manage.deleteDocument') }}
          </el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>
  </div>
  <p v-if="downloadError" class="original-download-error" role="alert">{{ t(downloadError) }}</p>
</template>

<style scoped>
.original-download-error { margin: 4px 0 0; color: var(--el-color-danger-dark-2); overflow-wrap: anywhere; }
</style>
