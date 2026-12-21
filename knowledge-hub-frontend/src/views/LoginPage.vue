<script setup>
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

async function handleLogin() {
  if (!account.value.trim()) {
    ElMessage.warning('请输入账号');
    return;
  }
  if (!password.value) {
    ElMessage.warning('请输入密码');
    return;
  }

  if (isRegister.value) {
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
    ElMessage.success('登录成功');
    window.location.hash = '/home';
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '登录失败，请稍后重试');
  } finally {
    submitting.value = false;
  }
}

async function handleRegister() {
  if (account.value.trim().length < 3) {
    ElMessage.warning('用户名至少 3 个字符');
    return;
  }
  if (!/(?=.*[A-Za-z])(?=.*\d)/.test(password.value) || password.value.length < 8) {
    ElMessage.warning('密码至少 8 位，并同时包含字母和数字');
    return;
  }
  if (password.value !== confirmPassword.value) {
    ElMessage.warning('两次输入的密码不一致');
    return;
  }
  if (!agreed.value) {
    ElMessage.warning('请先阅读并同意平台服务条款');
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
    ElMessage.success('注册成功，请使用新账号登录');
    window.location.hash = '/login';
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '注册失败，请稍后重试');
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
        <span>企业智能知识库系统</span>
      </button>
    </header>
    <aside class="login-intro">
      <div>
        <h2>从团队知识中找到答案</h2>
        <p>搜索文档、提问，并通过引用查看原文。</p>
      </div>
      <img src="../assets/knowledge-search.svg" alt="" width="520" height="340" />
    </aside>
    <section class="login-form-side" aria-labelledby="login-title">
      <div class="login-card" :class="{ registering: isRegister }">
        <h1 id="login-title">{{ isRegister ? '创建账号' : '欢迎回来' }}</h1>
        <form class="login-form" @submit.prevent="handleLogin">
          <label for="auth-account">{{ isRegister ? '用户名' : '账号' }}</label>
          <div class="login-input-wrap">
            <span class="login-input-icon"
              ><el-icon><User /></el-icon
            ></span>
            <input
              id="auth-account"
              v-model="account"
              type="text"
              autocomplete="username"
              :placeholder="isRegister ? '3–64 个字符' : '请输入账号'"
              required
            />
          </div>

          <label v-if="isRegister" for="auth-displayName">姓名或昵称（选填）</label>
          <div v-if="isRegister" class="login-input-wrap">
            <span class="login-input-icon"
              ><el-icon><User /></el-icon
            ></span>
            <input
              id="auth-displayName"
              v-model="displayName"
              type="text"
              autocomplete="name"
              placeholder="请输入姓名或昵称"
            />
          </div>

          <label v-if="isRegister" for="auth-email">企业邮箱（选填）</label>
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

          <label for="auth-password">密码</label>
          <div class="login-input-wrap">
            <span class="login-input-icon"
              ><el-icon><Lock /></el-icon
            ></span>
            <input
              id="auth-password"
              v-model="password"
              :type="passwordType"
              :autocomplete="isRegister ? 'new-password' : 'current-password'"
              :placeholder="isRegister ? '至少 8 位，含字母和数字' : '请输入密码'"
              required
            />
            <button
              class="password-toggle"
              type="button"
              :aria-label="passwordVisible ? '隐藏密码' : '显示密码'"
              @click="passwordVisible = !passwordVisible"
            >
              <el-icon><Hide v-if="passwordVisible" /><View v-else /></el-icon>
            </button>
          </div>

          <label v-if="isRegister" for="auth-confirmPassword">确认密码</label>
          <div v-if="isRegister" class="login-input-wrap">
            <span class="login-input-icon"
              ><el-icon><Key /></el-icon
            ></span>
            <input
              id="auth-confirmPassword"
              v-model="confirmPassword"
              :type="confirmPasswordType"
              autocomplete="new-password"
              placeholder="请再次输入密码"
              required
            />
            <button
              class="password-toggle"
              type="button"
              :aria-label="confirmPasswordVisible ? '隐藏密码' : '显示密码'"
              @click="confirmPasswordVisible = !confirmPasswordVisible"
            >
              <el-icon><Hide v-if="confirmPasswordVisible" /><View v-else /></el-icon>
            </button>
          </div>

          <label v-if="isRegister" class="agreement-option">
            <input v-model="agreed" type="checkbox" />
            <span
              >我已阅读并同意
              <button
                type="button"
                class="login-link"
                @click.stop="showComingSoon('服务条款将在正式上线时展示')"
              >
                平台服务条款
              </button></span
            >
          </label>

          <div v-if="!isRegister" class="login-options">
            <label class="remember-option">
              <input v-model="remember" type="checkbox" />
              <span>30 天内自动登录</span>
            </label>
            <button type="button" class="login-link" @click="showComingSoon('密码找回功能即将开放')">
              忘记密码？
            </button>
          </div>

          <button class="login-submit" type="submit" :disabled="submitting">
            {{ submitting ? (isRegister ? '注册中…' : '登录中…') : isRegister ? '立即注册' : '登录' }}
          </button>
        </form>

        <div class="login-register">
          <span>{{ isRegister ? '已有账号？' : '还没有账号？' }}</span>
          <button type="button" class="login-link" @click="navigate(isRegister ? '/login' : '/register')">
            {{ isRegister ? '返回登录' : '立即注册' }}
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
  grid-area: 1 / 1;
  z-index: 1;
  padding: clamp(24px, 4vw, 52px);
}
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
  padding: 40px clamp(32px, 5vw, 80px);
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
  color: #8998ae;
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
  gap: 2px;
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
    padding: 24px;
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
</style>
