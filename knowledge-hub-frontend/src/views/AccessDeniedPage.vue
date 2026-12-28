<script setup>
import { t } from '../i18n';
import AppHeader from '../components/AppHeader.vue';

function goHome() {
  window.location.hash = '/home';
}
</script>

<template>
  <div class="access-denied-page">
    <AppHeader active="" />
    <main class="access-denied-card">
      <div class="access-denied-icon">403</div>
      <h1>{{ t('core.denied') }}</h1>
      <p>{{ t('core.deniedDetail') }}</p>
      <el-button type="primary" @click="goHome">{{ t('core.backHome') }}</el-button>
    </main>
  </div>
</template>

<style scoped>
.access-denied-page { min-height: 100vh; background: #f5f8fc; }
.access-denied-card { width: min(520px, calc(100% - 40px)); margin: 14vh auto; padding: 52px 40px; text-align: center; background: #fff; border: 1px solid #e8eef7; border-radius: 20px; box-shadow: 0 16px 40px rgba(31, 56, 88, .08); }
.access-denied-icon { margin: 0 auto 18px; width: 76px; height: 76px; border-radius: 24px; display: grid; place-items: center; color: #2563eb; background: #eaf2ff; font-size: 22px; font-weight: 800; }
h1 { margin: 0 0 12px; color: #172b4d; font-size: 24px; }
p { margin: 0 0 26px; color: #7b8aa2; line-height: 1.8; }
</style>
