<script setup>
import { t } from '../i18n';
import LanguageSwitch from '../components/LanguageSwitch.vue';
import { Lock, User, View, Hide, Message, Key } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { clearAuthSession, requestAuth, saveAuthSession } from '../lib/auth.js';

const mode = ref(window.location.hash.includes('register') ? 'register' : 'login');
const account = ref('');
const displayName = ref('');
const email = ref('');
const password = ref('');
const confirmPassword = ref('');
const remember = ref(true);
const agreed = ref(false);
const passwordVisible = ref(false);
const confirmPasswordVisible = ref(false);
const submitting = ref(false);

const passwordType = computed(() => (passwordVisible.value ? 'text' : 'password'));
const confirmPasswordType = computed(() => (confirmPasswordVisible.value ? 'text' : 'password'));
const isRegister = computed(() => mode.value === 'register');

function syncMode() {
  mode.value = window.location.hash.includes('register') ? 'register' : 'login';
}

async function handleLogin(event) {
  if (!account.value.trim()) {
    ElMessage.warning(t('core.auth.accountPrompt'));
    return;
  }
  if (!password.value) {
    ElMessage.warning(t('core.auth.passwordPrompt'));
    return;
  }

  if (isRegister.value) {
    if (event.currentTarget.elements.namedItem('auth-email')?.validity.typeMismatch) {
      ElMessage.warning(t('core.auth.emailInvalid'));
      return;
    }
    await handleRegister();
    return;
  }

  submitting.value = true;
  try {
    const result = await requestAuth('/api/auth/login', {
      username: account.value.trim(),
      password: password.value,
      remember: remember.value,
    });
    saveAuthSession({ ...result, loggedInAt: new Date().toISOString() }, remember.value);
    ElMessage.success(t('core.auth.success'));
    window.location.hash = '/home';
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('core.auth.failed'));
  } finally {
    submitting.value = false;
  }
}

async function handleRegister() {
  if (account.value.trim().length < 3) {
    ElMessage.warning(t('core.auth.minUsername'));
    return;
  }
  if (!/(?=.*[A-Za-z])(?=.*\d)/.test(password.value) || password.value.length < 8) {
    ElMessage.warning(t('core.auth.passwordRule'));
    return;
  }
  if (password.value !== confirmPassword.value) {
    ElMessage.warning(t('core.auth.mismatch'));
    return;
  }
  if (!agreed.value) {
    ElMessage.warning(t('core.auth.agreeFirst'));
    return;
  }

  submitting.value = true;
  try {
    await requestAuth('/api/auth/register', {
      username: account.value.trim(),
      password: password.value,
      displayName: displayName.value.trim() || undefined,
      email: email.value.trim() || undefined,
    });
    // 注册与登录分离：注册接口只创建账号，不保存后端返回的 Token。
    clearAuthSession();
    password.value = '';
    confirmPassword.value = '';
    agreed.value = false;
    ElMessage.success(t('core.auth.registered'));
    window.location.hash = '/login';
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('core.auth.registerFailed'));
  } finally {
    submitting.value = false;
  }
}

function showComingSoon(message) {
  ElMessage.info(message);
}

function navigate(path) {
  window.location.hash = path;
}

onMounted(() => window.addEventListener('hashchange', syncMode));
onUnmounted(() => window.removeEventListener('hashchange', syncMode));
</script>

<template>
  <main class="login-page">
    <header class="login-topbar">
      <button class="login-brand" type="button" @click="navigate('/login')">
        <span class="login-brand-mark" aria-hidden="true">
          <span class="login-brand-cube login-brand-cube-back" />
          <span class="login-brand-cube login-brand-cube-front" />
        </span>
        <span>{{ t('core.brand') }}</span>
      </button>
      <LanguageSwitch />
    </header>
    <aside class="login-intro">
      <div>
        <h2>{{ t('core.auth.intro') }}</h2>
        <p>{{ t('core.auth.description') }}</p>
      </div>
      <img src="../assets/knowledge-search.svg" alt="" width="520" height="340" />
    </aside>
    <section class="login-form-side" aria-labelledby="login-title">
      <div class="login-card" :class="{ registering: isRegister }">
        <h1 id="login-title">{{ isRegister ? t('core.nav.register') : t('core.auth.welcome') }}</h1>
        <form class="login-form" novalidate @submit.prevent="handleLogin">
          <label for="auth-account">{{ isRegister ? t('core.auth.username') : t('core.auth.account') }}</label>
          <div class="login-input-wrap">
            <span class="login-input-icon"
              ><el-icon><User /></el-icon
            ></span>
            <input
              id="auth-account"
              v-model="account"
              type="text"
              autocomplete="username"
              :placeholder="isRegister ? t('core.auth.usernameHint') : t('core.auth.accountPrompt')"
              required
            />
          </div>

          <label v-if="isRegister" for="auth-displayName">{{ t('core.auth.name') }}</label>
          <div v-if="isRegister" class="login-input-wrap">
            <span class="login-input-icon"
              ><el-icon><User /></el-icon
            ></span>
            <input
              id="auth-displayName"
              v-model="displayName"
              type="text"
              autocomplete="name"
              :placeholder="t('core.auth.nameHint')"
            />
          </div>

          <label v-if="isRegister" for="auth-email">{{ t('core.auth.email') }}</label>
          <div v-if="isRegister" class="login-input-wrap">
            <span class="login-input-icon"
              ><el-icon><Message /></el-icon
            ></span>
            <input
              id="auth-email"
              v-model="email"
              type="email"
              autocomplete="email"
              placeholder="name@company.com"
            />
          </div>

          <label for="auth-password">{{ t('core.auth.password') }}</label>
          <div class="login-input-wrap">
            <span class="login-input-icon"
              ><el-icon><Lock /></el-icon
            ></span>
            <input
              id="auth-password"
              v-model="password"
              :type="passwordType"
              :autocomplete="isRegister ? 'new-password' : 'current-password'"
              :placeholder="isRegister ? t('core.auth.passwordHint') : t('core.auth.passwordPrompt')"
              :aria-describedby="isRegister ? 'auth-password-rule' : undefined"
              required
            />
            <button
              class="password-toggle"
              type="button"
              :aria-label="passwordVisible ? t('core.auth.hide') : t('core.auth.show')"
              @click="passwordVisible = !passwordVisible"
            >
              <el-icon><Hide v-if="passwordVisible" /><View v-else /></el-icon>
            </button>
          </div>

          <p v-if="isRegister" id="auth-password-rule" class="password-rule">
            {{ t('core.auth.passwordRule') }}
          </p>

          <label v-if="isRegister" for="auth-confirmPassword">{{ t('core.auth.confirm') }}</label>
          <div v-if="isRegister" class="login-input-wrap">
            <span class="login-input-icon"
              ><el-icon><Key /></el-icon
            ></span>
            <input
              id="auth-confirmPassword"
              v-model="confirmPassword"
              :type="confirmPasswordType"
              autocomplete="new-password"
              :placeholder="t('core.auth.confirmHint')"
              required
            />
            <button
              class="password-toggle"
              type="button"
              :aria-label="confirmPasswordVisible ? t('core.auth.hide') : t('core.auth.show')"
              @click="confirmPasswordVisible = !confirmPasswordVisible"
            >
              <el-icon><Hide v-if="confirmPasswordVisible" /><View v-else /></el-icon>
            </button>
          </div>

          <label v-if="isRegister" class="agreement-option">
            <input v-model="agreed" type="checkbox" />
            <span
              >{{ t('core.auth.agree') }}
              <button
                type="button"
                class="login-link"
                @click.stop="showComingSoon(t('core.auth.termsPending'))"
              >
                {{ t('core.auth.terms') }}
              </button></span
            >
          </label>

          <div v-if="!isRegister" class="login-options">
            <label class="remember-option">
              <input v-model="remember" type="checkbox" />
              <span>{{ t('core.auth.remember') }}</span>
            </label>
            <button type="button" class="login-link" @click="showComingSoon(t('core.auth.recoveryPending'))">
              {{ t('core.auth.forgot') }}
            </button>
          </div>

          <button class="login-submit" type="submit" :disabled="submitting">
            {{ submitting ? (isRegister ? t('core.auth.registering') : t('core.auth.signingIn')) : isRegister ? t('core.auth.register') : t('core.nav.login') }}
          </button>
        </form>

        <div class="login-register">
          <span>{{ isRegister ? t('core.auth.existing') : t('core.auth.new') }}</span>
          <button type="button" class="login-link" @click="navigate(isRegister ? '/login' : '/register')">
            {{ isRegister ? t('core.auth.back') : t('core.auth.register') }}
          </button>
        </div>
      </div>
    </section>
  </main>
</template>
<style scoped>
.login-page {
  --accent: #236dea;
  display: grid;
  grid-template-columns: 49% 1fr;
  grid-template-rows: auto 1fr;
  min-height: 100vh;
  min-height: 100dvh;
  color: #182c4c;
  background: white;
}
.login-topbar {
  grid-area: 1 / 1 / 2 / -1;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  pointer-events: none;
  z-index: 1;
  padding: clamp(24px, 4vw, 52px);
}
.login-topbar > * { pointer-events: auto; }
button {
  border: 0;
  padding: 0;
  background: none;
  cursor: pointer;
}
button:focus-visible {
  outline: 3px solid #8abaff;
  outline-offset: 4px;
}
.login-brand {
  display: inline-flex;
  align-items: center;
  gap: 11px;
  color: inherit;
  font-size: 17px;
  font-weight: 650;
}
.login-brand-mark {
  position: relative;
  display: inline-block;
  flex: none;
  width: 30px;
  height: 30px;
  overflow: hidden;
  border-radius: 5px;
  background: linear-gradient(145deg, #2d8bff 0%, #1168e9 100%);
  box-shadow: 0 5px 12px rgba(23, 111, 235, 0.2);
}

.login-brand-cube {
  position: absolute;
  display: block;
  background: rgba(255, 255, 255, 0.92);
  transform: skewY(30deg) rotate(30deg);
}

.login-brand-cube-back {
  top: 5px;
  left: 8px;
  width: 12px;
  height: 8px;
  opacity: 0.55;
}

.login-brand-cube-front {
  top: 11px;
  left: 7px;
  flex: none;
  width: 15px;
  height: 12px;
}

.login-intro {
  grid-area: 1 / 1 / 3 / 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: clamp(24px, 6vh, 64px);
  padding: 112px 24px 56px;
  text-align: center;
  background:
    radial-gradient(ellipse at 55% 68%, #d8eaff, transparent 62%), linear-gradient(135deg, #f4f8ff, #e9f2ff);
}
.login-intro h2 {
  margin: 0;
  font-size: clamp(26px, 2.55vw, 42px);
  line-height: 1.4;
  letter-spacing: 0.02em;
}
.login-intro p {
  margin: 14px 0 0;
  color: #546c90;
  font-size: clamp(14px, 1.1vw, 17px);
}
.login-intro img {
  width: min(88%, 520px);
  height: auto;
}
.login-form-side {
  grid-area: 1 / 2 / 3 / 3;
  display: grid;
  place-items: center;
  padding: 108px clamp(32px, 5vw, 80px) 40px;
}
.login-card {
  width: min(100%, 400px);
  min-width: 0;
}
h1 {
  font-size: 30px;
  margin: 0 0 32px;
  line-height: 1.35;
}
.login-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  row-gap: 20px;
}
.login-form > label[for] {
  color: #354967;
  margin-bottom: -12px;
  font-size: 14px;
  font-weight: 500;
}
.login-input-wrap {
  display: flex;
  align-items: center;
  height: 48px;
  border: 1px solid #d5deeb;
  border-radius: 9px;
  transition:
    border-color 0.2s,
    box-shadow 0.2s;
}
.login-input-wrap:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px #236dea17;
}
.login-input-icon,
.password-toggle {
  display: grid;
  place-items: center;
  width: 44px;
  color: #7386a3;
  font-size: 18px;
}
.password-toggle {
  height: 100%;
}
.login-input-wrap input {
  width: 0;
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0 8px 0 0;
  border: 0;
  outline: none;
  background: transparent;
  color: inherit;
  font-size: 14px;
}
.login-input-wrap input::placeholder {
  color: #566783;
  opacity: 1;
}
.password-rule {
  margin: -8px 0 0;
  color: #566783;
  font-size: 14px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.login-options,
.agreement-option,
.remember-option,
.login-register {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  color: #566783;
}
.login-options {
  justify-content: space-between;
  flex-wrap: wrap;
}
input[type='checkbox'] {
  margin: 0;
  flex: none;
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
}
.login-link {
  color: var(--accent);
  font-size: inherit;
}
.login-link:hover {
  text-decoration: underline;
}
.login-submit {
  height: 48px;
  color: white;
  background: var(--accent);
  border-radius: 9px;
  font-size: 16px;
  font-weight: 600;
  box-shadow: 0 6px 16px #236dea24;
}
.login-submit:hover {
  background: #165dd1;
}
.login-submit:disabled {
  opacity: 0.7;
  cursor: wait;
}
.login-register {
  justify-content: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 26px;
}
.registering h1 {
  margin-bottom: 22px;
}
.registering .login-form {
  row-gap: 14px;
}
.registering .login-form > label[for] {
  margin-bottom: -8px;
}
.registering .login-register {
  margin-top: 18px;
}
@media (max-width: 800px) {
  .login-page {
    grid-template-columns: minmax(0, 1fr);
  }
  .login-intro {
    display: none;
  }
  .login-topbar {
    padding: 16px;
  }
  .login-form-side {
    grid-area: 2 / 1;
    padding: 20px 24px 64px;
  }
  .login-input-wrap input {
    font-size: 16px;
  }
  h1 {
    font-size: 26px;
  }
}
@media (max-width: 420px) {
  .login-brand { font-size: 15px; gap: 6px; }
  .login-link { min-height: 44px; }
}
</style>
