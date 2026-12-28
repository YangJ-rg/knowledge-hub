<script setup>
import { t, formatNumber } from '../i18n';
import { computed } from 'vue';
import {
  Check,
  Close,
  InfoFilled,
  Loading,
  Tools,
  WarningFilled,
} from '@element-plus/icons-vue';
import { getMcpFieldError } from '../lib/mcpInput';
import { apiErrorMessage } from '../lib/apiError';

const props = defineProps({ request: { type: Object, required: true } });
const emit = defineEmits(['update-field', 'confirm', 'cancel']);

const editable = computed(() => ['pending', 'failed'].includes(props.request.status));
const fields = computed(() => props.request.fields ?? []);
const requiredFields = computed(() => fields.value.filter((field) => field.required));
const recoveredCount = computed(() => fields.value.filter((field) => field.extracted).length);
const fieldErrors = computed(() => Object.fromEntries(
  fields.value.map((field) => [
    field.name,
    getMcpFieldError(field, props.request.values?.[field.name]),
  ]),
));
const hasErrors = computed(() => Object.values(fieldErrors.value).some(Boolean));
const statusMeta = computed(() => ({
  pending: { label: t('content.input.pending'), tone: 'pending', icon: InfoFilled },
  executing: { label: t('content.input.running'), tone: 'running', icon: Loading },
  failed: { label: t('content.input.failed'), tone: 'danger', icon: WarningFilled },
  cancelled: { label: t('content.input.cancelled'), tone: 'muted', icon: Close },
  expired: { label: t('content.input.expired'), tone: 'warning', icon: WarningFilled },
}[props.request.status] ?? { label: t('content.input.pending'), tone: 'pending', icon: InfoFilled }));

function fieldDescription(field) {
  return field.description && field.description !== field.label
    ? field.description
    : '';
}

function dateValueFormat(field) {
  return field.format === 'date-time' ? 'YYYY-MM-DDTHH:mm:ssZ' : 'YYYY-MM-DD';
}

function structuredPlaceholder(field) {
  return field.type === 'array'
    ? t('content.input.array')
    : t('content.input.object');
}

</script>

<template>
  <section
    v-if="['pending', 'executing', 'failed'].includes(request.status)"
    class="mcp-input-card"
    :class="`is-${statusMeta.tone}`"
  >
    <header class="mcp-input-heading">
      <div class="mcp-input-identity">
        <span class="mcp-input-tool-icon" aria-hidden="true"><el-icon><Tools /></el-icon></span>
        <div>
          <span class="mcp-input-eyebrow">
            {{ t('content.input.confirmation') }}
          </span>
          <strong>{{ t('content.input.parameters') }}</strong>
          <code>{{ request.service }} / {{ request.tool }}</code>
        </div>
      </div>
      <span class="mcp-input-status" :class="`is-${statusMeta.tone}`">
        <el-icon :class="{ 'is-spinning': request.status === 'executing' }">
          <component :is="statusMeta.icon" />
        </el-icon>
        {{ statusMeta.label }}
      </span>
    </header>

    <div v-if="editable" class="mcp-input-guidance">
      <el-icon><InfoFilled /></el-icon>
      <span>
        {{ t('content.input.instructions', { total: formatNumber(fields.length), detected: formatNumber(recoveredCount) }) }}
      </span>
    </div>

    <el-form
      v-if="['pending', 'executing', 'failed'].includes(request.status)"
      label-position="top"
      class="mcp-input-form"
      :class="{ 'is-readonly': request.status === 'executing' }"
      @submit.prevent="emit('confirm')"
    >
      <el-form-item
        v-for="field in fields"
        :key="field.name"
        :error="editable ? fieldErrors[field.name] : ''"
      >
        <template #label>
          <span class="mcp-field-label">
            <span>{{ field.label }}</span>
            <small>{{ field.required ? t('content.input.required') : t('content.input.optional') }}</small>
          </span>
        </template>

        <el-select
          v-if="field.enum?.length"
          :model-value="request.values?.[field.name]"
          :disabled="request.status === 'executing'"
          :placeholder="t('content.input.select', { name: field.label })"
          clearable
          @update:model-value="emit('update-field', field.name, $event)"
        >
          <el-option
            v-for="option in field.enum"
            :key="String(option)"
            :label="String(option)"
            :value="option"
          />
        </el-select>
        <el-select
          v-else-if="field.type === 'boolean'"
          :model-value="request.values?.[field.name]"
          :disabled="request.status === 'executing'"
          :placeholder="t('content.input.select', { name: field.label })"
          :clearable="!field.required"
          @update:model-value="emit('update-field', field.name, $event)"
        >
          <el-option :label="t('content.input.yes')" :value="true" />
          <el-option :label="t('content.input.no')" :value="false" />
        </el-select>
        <el-input-number
          v-else-if="field.type === 'number' || field.type === 'integer'"
          :model-value="request.values?.[field.name] === '' ? undefined : Number(request.values?.[field.name])"
          :disabled="request.status === 'executing'"
          :min="field.minimum"
          :max="field.maximum"
          :step="field.type === 'integer' ? 1 : undefined"
          controls-position="right"
          @update:model-value="emit('update-field', field.name, $event)"
        />
        <el-date-picker
          v-else-if="field.format === 'date' || field.format === 'date-time'"
          :model-value="request.values?.[field.name]"
          :type="field.format === 'date-time' ? 'datetime' : 'date'"
          :value-format="dateValueFormat(field)"
          :disabled="request.status === 'executing'"
          :placeholder="t('content.input.select', { name: field.label })"
          @update:model-value="emit('update-field', field.name, $event)"
        />
        <el-input
          v-else-if="field.type === 'array' || field.type === 'object'"
          :model-value="request.values?.[field.name]"
          type="textarea"
          :autosize="{ minRows: 3, maxRows: 8 }"
          :disabled="request.status === 'executing'"
          :placeholder="structuredPlaceholder(field)"
          @update:model-value="emit('update-field', field.name, $event)"
        />
        <el-input
          v-else
          :model-value="request.values?.[field.name]"
          :disabled="request.status === 'executing'"
          :maxlength="field.maxLength"
          :minlength="field.minLength"
          :placeholder="t('content.input.enter', { name: field.label })"
          @update:model-value="emit('update-field', field.name, $event)"
        />

        <div v-if="fieldDescription(field) || field.extracted" class="mcp-field-meta">
          <span v-if="fieldDescription(field)">{{ fieldDescription(field) }}</span>
          <span v-if="field.extracted" class="mcp-field-recovered">
            <el-icon><Check /></el-icon> {{ t('content.input.recognized') }}
          </span>
        </div>
      </el-form-item>
    </el-form>

    <div v-if="request.error" class="mcp-input-error" role="alert">
      <el-icon><WarningFilled /></el-icon>
      <span>{{ apiErrorMessage(request.error, t('content.ask.callFailed')) }}</span>
    </div>

    <footer v-if="editable" class="mcp-input-actions">
      <span>{{ t('content.input.requiredCount', { count: formatNumber(requiredFields.length) }) }}</span>
      <div>
        <el-button @click="emit('cancel')"><el-icon><Close /></el-icon>{{ t('content.input.cancel') }}</el-button>
        <el-button type="primary" :disabled="hasErrors" @click="emit('confirm')">
          <el-icon><Check /></el-icon>{{ t('content.input.continue') }}
        </el-button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.mcp-input-card {
  width: min(760px, 100%);
  margin-top: 14px;
  overflow: hidden;
  color: #263247;
  border: 1px solid #dce4ef;
  border-radius: 8px;
  background: #fff;
  box-shadow: 0 10px 30px rgba(31, 48, 76, .08), 0 2px 7px rgba(31, 48, 76, .04);
}

.mcp-input-card.is-success { border-color: #cfe5d7; }
.mcp-input-card.is-danger { border-color: #f0cfcf; }

.mcp-input-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 20px 15px;
  border-bottom: 1px solid #edf0f4;
  background: #fbfcfe;
}

.mcp-input-identity { display: flex; min-width: 0; align-items: flex-start; gap: 12px; }
.mcp-input-identity > div { display: grid; min-width: 0; gap: 2px; }
.mcp-input-tool-icon {
  display: grid;
  width: 34px;
  height: 34px;
  flex: 0 0 34px;
  place-items: center;
  color: #fff;
  border-radius: 8px;
  background: #315f91;
  box-shadow: 0 5px 12px rgba(49, 95, 145, .2);
}
.mcp-input-tool-icon .el-icon { font-size: 17px; }
.mcp-input-eyebrow { color: #778399; font-size: 11px; line-height: 1.2; }
.mcp-input-identity strong { color: #202b3d; font-size: 15px; line-height: 1.5; }
.mcp-input-identity code {
  overflow: hidden;
  color: #637087;
  font: 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mcp-input-status {
  display: inline-flex;
  min-height: 26px;
  flex: 0 0 auto;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  color: #315f91;
  border: 1px solid #cddced;
  border-radius: 6px;
  background: #f2f7fc;
  font-size: 12px;
  line-height: 1;
}
.mcp-input-status.is-success { color: #28704c; border-color: #c8e3d2; background: #f0f8f3; }
.mcp-input-status.is-danger { color: #a23c3c; border-color: #efcccc; background: #fff5f5; }
.mcp-input-status.is-warning { color: #94651c; border-color: #ebdbb8; background: #fff9ec; }
.mcp-input-status.is-muted { color: #687386; border-color: #dce1e8; background: #f6f7f9; }
.mcp-input-status.is-running { color: #315f91; }
.is-spinning { animation: mcp-spin .9s linear infinite; }
@keyframes mcp-spin { to { transform: rotate(360deg); } }

.mcp-input-guidance {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 16px 20px 0;
  padding: 10px 12px;
  color: #526176;
  border-left: 3px solid #6b93bc;
  background: #f6f9fc;
  font-size: 12px;
  line-height: 1.6;
}
.mcp-input-guidance .el-icon { flex: 0 0 auto; margin-top: 2px; color: #4777a5; }

.mcp-input-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px 16px;
  padding: 18px 20px 4px;
}
.mcp-input-form.is-readonly { opacity: .76; }
.mcp-input-form :deep(.el-form-item) { min-width: 0; margin-bottom: 19px; }
.mcp-input-form :deep(.el-form-item__label) { width: 100%; margin-bottom: 7px; line-height: 1.3; }
.mcp-input-form :deep(.el-form-item__error) { padding-top: 4px; }
.mcp-input-form :deep(.el-select),
.mcp-input-form :deep(.el-input-number),
.mcp-input-form :deep(.el-date-editor) { width: 100%; }
.mcp-input-form :deep(.el-input__wrapper),
.mcp-input-form :deep(.el-select__wrapper),
.mcp-input-form :deep(.el-textarea__inner) { border-radius: 6px; }

.mcp-field-label { display: flex; width: 100%; min-width: 0; align-items: center; gap: 7px; }
.mcp-field-label > span { overflow: hidden; color: #344055; font-size: 13px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.mcp-field-label small { padding: 2px 5px; color: #7d899b; border-radius: 4px; background: #f0f2f5; font-size: 10px; font-weight: 400; }
.mcp-field-meta { display: flex; width: 100%; justify-content: space-between; gap: 8px; margin-top: 5px; color: #8792a3; font-size: 11px; line-height: 1.45; }
.mcp-field-recovered { display: inline-flex; flex: 0 0 auto; align-items: center; gap: 3px; color: #34745a; }

.mcp-input-error {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin: 0 20px 16px;
  padding: 10px 12px;
  color: #9f3d3d;
  border: 1px solid #f0d0d0;
  border-radius: 6px;
  background: #fff6f6;
  font-size: 12px;
  line-height: 1.55;
}
.mcp-input-error .el-icon { flex: 0 0 auto; margin-top: 2px; }

.mcp-input-actions {
  display: flex;
  min-height: 62px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 20px;
  border-top: 1px solid #edf0f4;
  background: #fbfcfd;
}
.mcp-input-actions > span { color: #8792a3; font-size: 11px; }
.mcp-input-actions > div { display: flex; gap: 8px; }
.mcp-input-actions :deep(.el-button + .el-button) { margin-left: 0; }
.mcp-input-actions :deep(.el-button span) { display: inline-flex; align-items: center; gap: 5px; }

@media (max-width: 760px) {
  .mcp-input-heading { padding: 15px; }
  .mcp-input-status { padding: 4px 6px; }
  .mcp-input-guidance { margin: 14px 15px 0; }
  .mcp-input-form { grid-template-columns: 1fr; padding: 16px 15px 2px; }
  .mcp-input-actions { align-items: stretch; flex-direction: column; padding: 12px 15px 15px; }
  .mcp-input-actions > div { display: grid; grid-template-columns: 1fr 1fr; }
  .mcp-input-actions :deep(.el-button) { width: 100%; }
  .mcp-input-error { margin-right: 15px; margin-left: 15px; }
}
@media (max-width: 600px) {
  .mcp-input-card { min-width: 0; overflow-wrap: anywhere; }
  .mcp-input-card header, .mcp-input-card footer, .mcp-input-card footer > div { flex-wrap: wrap; gap: 8px; }
  .mcp-input-card .el-button { white-space: normal; height: auto; min-height: 32px; }
}
</style>
