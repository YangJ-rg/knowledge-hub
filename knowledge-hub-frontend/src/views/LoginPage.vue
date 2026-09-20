<script setup>
import { Lock, User, View, Hide, Message, Key, Iphone, CircleCheck } from '@element-plus/icons-vue';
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

      <div class="login-topbar-status">安全认证中心</div>
    </header>

    <section class="login-content">
      <div class="login-intro">
        <div class="login-intro-copy">
          <h1>企业智能知识库系统</h1>
          <p>构建企业知识中枢，赋能智能决策与高效协作</p>
          <p>让知识管理更简单，知识价值最大化</p>
        </div>

        <div class="login-illustration" aria-hidden="true">
          <div class="illustration-glow" />
          <div class="illustration-platform platform-one" />
          <div class="illustration-platform platform-two" />
          <div class="illustration-platform platform-three" />
          <div class="illustration-cube">
            <span class="cube-top" />
            <span class="cube-left" />
            <span class="cube-right" />
          </div>
          <div class="illustration-card card-doc">
            <span />
            <span />
            <span />
          </div>
          <div class="illustration-orbit orbit-left"><span>◔</span></div>
          <div class="illustration-orbit orbit-right"><span>⌕</span></div>
          <div class="illustration-orbit orbit-bottom"><span>⌘</span></div>
          <i class="illustration-line line-one" />
          <i class="illustration-line line-two" />
        </div>
      </div>

      <div class="login-form-side">
        <section class="login-card" aria-labelledby="login-title">
          <div class="login-card-heading">
            <div class="login-mode-tabs" role="tablist" aria-label="账户操作">
              <button type="button" :class="{ active: !isRegister }" @click="navigate('/login')">登录</button>
              <button type="button" :class="{ active: isRegister }" @click="navigate('/register')">注册</button>
            </div>
            <h2 id="login-title">{{ isRegister ? '创建账号' : '登录系统' }}</h2>
            <p>{{ isRegister ? '注册企业智能知识库账号，开启知识协作' : '欢迎登录企业智能知识库系统' }}</p>
          </div>

          <div v-if="isRegister" class="register-benefits" aria-label="注册权益">
            <span><el-icon><CircleCheck /></el-icon> 默认开通知识检索权限</span>
            <span><el-icon><CircleCheck /></el-icon> 支持团队协作与会话记忆</span>
          </div>

          <form class="login-form" @submit.prevent="handleLogin">
            <label class="login-input-wrap">
              <span class="login-input-icon"><el-icon><User /></el-icon></span>
              <input v-model="account" type="text" autocomplete="username" :placeholder="isRegister ? '请输入用户名（3-64个字符）' : '请输入账号'" required />
            </label>

            <label v-if="isRegister" class="login-input-wrap">
              <span class="login-input-icon"><el-icon><Message /></el-icon></span>
              <input v-model="displayName" type="text" autocomplete="name" placeholder="请输入姓名或昵称（选填）" />
            </label>

            <label v-if="isRegister" class="login-input-wrap">
              <span class="login-input-icon"><el-icon><Iphone /></el-icon></span>
              <input v-model="email" type="email" autocomplete="email" placeholder="请输入企业邮箱（选填）" />
            </label>

            <label class="login-input-wrap">
              <span class="login-input-icon"><el-icon><Lock /></el-icon></span>
              <input v-model="password" :type="passwordType" :autocomplete="isRegister ? 'new-password' : 'current-password'" :placeholder="isRegister ? '请输入密码（至少8位，含字母和数字）' : '请输入密码'" required />
              <button
                class="password-toggle"
                type="button"
                :aria-label="passwordVisible ? '隐藏密码' : '显示密码'"
                @click="passwordVisible = !passwordVisible"
              >
                <el-icon><Hide v-if="passwordVisible" /><View v-else /></el-icon>
              </button>
            </label>

            <label v-if="isRegister" class="login-input-wrap">
              <span class="login-input-icon"><el-icon><Key /></el-icon></span>
              <input v-model="confirmPassword" :type="confirmPasswordType" autocomplete="new-password" placeholder="请再次输入密码" required />
              <button class="password-toggle" type="button" :aria-label="confirmPasswordVisible ? '隐藏密码' : '显示密码'" @click="confirmPasswordVisible = !confirmPasswordVisible">
                <el-icon><Hide v-if="confirmPasswordVisible" /><View v-else /></el-icon>
              </button>
            </label>

            <label v-if="isRegister" class="agreement-option">
              <input v-model="agreed" type="checkbox" />
              <span>我已阅读并同意 <button type="button" class="login-link" @click.stop="showComingSoon('服务条款将在正式上线时展示')">平台服务条款</button></span>
            </label>

            <div v-if="!isRegister" class="login-options">
              <label class="remember-option">
                <input v-model="remember" type="checkbox" />
                <span>30 天内自动登录</span>
              </label>
              <button type="button" class="login-link" @click="showComingSoon('密码找回功能即将开放')">忘记密码?</button>
            </div>

            <button class="login-submit" type="submit" :disabled="submitting">
              {{ submitting ? (isRegister ? '注册中...' : '登录中...') : (isRegister ? '立即注册' : '登录') }}
            </button>
          </form>

          <div class="login-register">
            <span>{{ isRegister ? '已有账号?' : '还没有账号?' }}</span>
            <button type="button" class="login-link" @click="navigate(isRegister ? '/login' : '/register')">{{ isRegister ? '返回登录' : '立即注册' }}</button>
          </div>
        </section>
      </div>
    </section>
  </main>
</template>

<style scoped>
.login-page {
  min-height: 100vh;
  color: #17233d;
  background: #fff;
}

.login-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 44px;
  padding: 0 20px;
  border-bottom: 1px solid #e8ebf0;
  background: rgba(255, 255, 255, 0.97);
}

.login-topbar-status {
  color: #8b96a4;
  font-size: 12px;
  letter-spacing: 0.04em;
}

.login-brand,
.login-nav button,
.login-link,
.password-toggle {
  border: 0;
  background: transparent;
  cursor: pointer;
}

.login-brand {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  flex: 0 0 300px;
  padding: 0;
  color: #202733;
  font-size: 14px;
  font-weight: 700;
  text-align: left;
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

.login-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 1;
  max-width: 730px;
  margin-left: auto;
}

.login-nav button {
  padding: 6px 9px;
  color: #30343c;
  font-size: 12px;
  white-space: nowrap;
  transition: color 0.2s ease;
}

.login-nav button:hover,
.login-link:hover {
  color: var(--app-primary-hover);
}

.login-content {
  display: grid;
  grid-template-columns: minmax(0, 0.96fr) minmax(520px, 1.04fr);
  min-height: calc(100vh - 44px);
}

.login-intro {
  position: relative;
  overflow: hidden;
  padding: clamp(80px, 22vh, 156px) clamp(26px, 4.7vw, 52px) 60px;
  background: linear-gradient(135deg, #f2f6ff 0%, #eaf2ff 100%);
}

.login-intro-copy {
  position: relative;
  z-index: 1;
  max-width: 510px;
}

.login-intro h1 {
  margin: 0 0 26px;
  color: #122342;
  font-size: clamp(28px, 3vw, 32px);
  font-weight: 700;
  letter-spacing: 0.02em;
}

.login-intro p {
  margin: 0 0 10px;
  color: #71809a;
  font-size: 13px;
  line-height: 1.7;
}

.login-illustration {
  position: absolute;
  right: 9%;
  bottom: 11%;
  width: min(430px, 72%);
  height: 300px;
}

.illustration-glow {
  position: absolute;
  right: 5%;
  bottom: 0;
  width: 85%;
  height: 70%;
  border-radius: 50%;
  background: rgba(129, 178, 255, 0.21);
  filter: blur(18px);
}

.illustration-platform {
  position: absolute;
  left: 18%;
  width: 64%;
  height: 33px;
  border: 2px solid rgba(89, 151, 245, 0.26);
  border-radius: 12px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.92), rgba(183, 211, 255, 0.76));
  transform: skewX(-28deg) rotate(-1deg);
  box-shadow: 0 11px 18px rgba(88, 146, 236, 0.12);
}

.platform-one { bottom: 27px; }
.platform-two { bottom: 55px; transform: skewX(-28deg) rotate(-1deg) scale(0.9); }
.platform-three { bottom: 80px; transform: skewX(-28deg) rotate(-1deg) scale(0.77); }

.illustration-cube {
  position: absolute;
  left: 32%;
  bottom: 94px;
  width: 132px;
  height: 132px;
  transform: rotate(30deg) skewY(-2deg);
  filter: drop-shadow(12px 16px 8px rgba(59, 128, 231, 0.18));
}

.illustration-cube span {
  position: absolute;
  display: block;
  width: 88px;
  height: 88px;
  border: 1px solid rgba(66, 137, 240, 0.35);
}

.cube-top { top: 0; left: 22px; background: #d9eaff; transform: skewY(30deg) scaleY(0.57); }
.cube-left { top: 47px; left: 0; background: linear-gradient(135deg, #6ca9ff, #2d79ee); transform: skewY(30deg); }
.cube-right { top: 47px; left: 44px; background: linear-gradient(135deg, #3e8afa, #0f61d7); transform: skewY(-30deg); }

.illustration-card {
  position: absolute;
  right: 10%;
  bottom: 88px;
  display: grid;
  gap: 6px;
  width: 61px;
  height: 76px;
  padding: 18px 10px;
  border: 2px solid rgba(87, 151, 246, 0.32);
  border-radius: 5px;
  background: rgba(236, 245, 255, 0.84);
  transform: rotate(-7deg);
}

.illustration-card span {
  display: block;
  height: 3px;
  border-radius: 3px;
  background: #6ca5f6;
}

.illustration-card span:nth-child(2) { width: 78%; }
.illustration-card span:nth-child(3) { width: 57%; }

.illustration-orbit {
  position: absolute;
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  color: #4c91f5;
  border: 1px solid rgba(97, 158, 245, 0.27);
  border-radius: 8px;
  background: rgba(236, 245, 255, 0.76);
  box-shadow: 0 7px 14px rgba(90, 149, 237, 0.1);
  font-size: 24px;
}

.orbit-left { top: 50px; left: 4%; }
.orbit-right { top: 68px; right: 0; }
.orbit-bottom { right: 20%; bottom: 26px; }
.illustration-line { position: absolute; display: block; width: 13px; height: 52px; border-radius: 8px; background: #a6caff; opacity: 0.68; }
.line-one { left: 15%; bottom: 54px; }
.line-two { left: 23%; bottom: 86px; height: 40px; }

.login-form-side {
  display: grid;
  place-items: center;
  padding: 56px clamp(32px, 5vw, 88px);
  background: radial-gradient(circle at 50% 42%, #ffffff 0%, #ffffff 52%, #fbfcfe 100%);
}

.login-card {
  width: min(520px, 100%);
  padding: 42px 48px 38px;
  border: 1px solid #e7eaf0;
  border-radius: 14px;
  background: #fff;
  box-shadow: 0 18px 50px rgba(35, 49, 74, 0.1), 0 3px 12px rgba(35, 49, 74, 0.04);
}

.login-mode-tabs {
  display: inline-flex;
  gap: 34px;
  margin-bottom: 24px;
  border-bottom: 1px solid #edf0f4;
}

.login-mode-tabs button {
  position: relative;
  padding: 0 2px 12px;
  border: 0;
  color: #9aa2ad;
  background: transparent;
  cursor: pointer;
  font-size: 15px;
}

.login-mode-tabs button.active {
  color: var(--app-primary);
  font-weight: 700;
}

.login-mode-tabs button.active::after {
  position: absolute;
  right: 0;
  bottom: -1px;
  left: 0;
  height: 2px;
  border-radius: 2px;
  background: var(--app-primary);
  content: '';
}

.login-card-heading { text-align: center; }
.login-card-heading h2 { margin: 0 0 12px; color: #20242b; font-size: 28px; font-weight: 700; letter-spacing: 0.01em; }
.login-card-heading p { margin: 0 0 32px; color: #9aa2ad; font-size: 14px; }
.register-benefits { display: grid; gap: 9px; margin: -12px 0 24px; padding: 13px 15px; color: #6f7f98; background: #f5f9ff; border: 1px solid #e3efff; border-radius: 8px; font-size: 12px; }
.register-benefits span { display: inline-flex; align-items: center; gap: 7px; }
.register-benefits .el-icon { color: #2e82f3; font-size: 15px; }
.login-form { display: grid; gap: 20px; }
.login-input-wrap { position: relative; display: flex; align-items: center; height: 52px; border: 1px solid #dfe3e9; border-radius: 7px; transition: border-color 0.2s ease, box-shadow 0.2s ease; }
.login-input-wrap:focus-within { border-color: #3185f5; box-shadow: 0 0 0 3px rgba(49, 133, 245, 0.1); }
.login-input-icon { display: grid; place-items: center; width: 48px; color: #8b96a4; font-size: 18px; }
.login-input-wrap input { min-width: 0; flex: 1; height: 100%; padding: 0 12px 0 0; border: 0; outline: 0; color: #273142; background: transparent; font-size: 13px; }
.login-input-wrap input::placeholder { color: #b5bbc4; }
.password-toggle { display: grid; place-items: center; width: 38px; height: 100%; padding: 0; color: #a3aab5; font-size: 16px; }
.login-options { display: flex; align-items: center; justify-content: space-between; margin-top: -3px; font-size: 12px; }
.agreement-option { display: flex; align-items: flex-start; gap: 8px; color: #929ba8; font-size: 12px; line-height: 1.6; }
.agreement-option input { width: 14px; height: 14px; margin: 2px 0 0; accent-color: var(--app-primary); }
.remember-option { display: inline-flex; align-items: center; gap: 7px; color: #929ba8; cursor: pointer; }
.remember-option input { width: 14px; height: 14px; margin: 0; accent-color: var(--app-primary); }
.login-link { padding: 0; color: var(--app-primary); font-size: 12px; }
.login-submit { height: 50px; margin-top: 2px; border: 0; border-radius: 7px; color: #fff; background: var(--app-primary); box-shadow: 0 10px 20px rgba(64, 158, 255, 0.23); font-size: 15px; font-weight: 600; transition: background 0.2s ease, transform 0.2s ease, box-shadow 0.2s ease; }
.login-submit:hover { background: var(--app-primary-hover); transform: translateY(-1px); }
.login-submit:active { background: var(--app-primary-active); }
.login-submit:disabled { cursor: wait; opacity: 0.72; transform: none; }
.login-register { display: flex; align-items: center; justify-content: center; gap: 5px; margin-top: 27px; padding-top: 21px; border-top: 1px solid #f0f1f3; color: #9da5af; font-size: 12px; }

@media (max-width: 900px) {
  .login-topbar { padding: 0 24px; }
  .login-brand { flex-basis: 250px; font-size: 16px; }
  .login-nav { gap: 2px; }
  .login-nav button { padding: 8px 5px; font-size: 12px; }
  .login-content { grid-template-columns: 1fr; }
  .login-intro { min-height: 390px; padding-top: 74px; }
  .login-illustration { right: 8%; bottom: 4%; width: 330px; transform: scale(0.82); transform-origin: bottom right; }
  .login-form-side { min-height: 540px; }
}

@media (max-width: 620px) {
  .login-topbar { height: auto; min-height: 68px; padding: 14px 18px; }
  .login-brand { flex-basis: auto; }
  .login-nav { display: none; }
  .login-topbar-status { display: none; }
  .login-intro { min-height: 345px; padding: 52px 26px 30px; }
  .login-intro h1 { font-size: 28px; }
  .login-intro p { font-size: 14px; }
  .login-illustration { right: -18px; bottom: -25px; transform: scale(0.63); }
  .login-form-side { padding: 34px 18px 48px; }
  .login-card { padding: 34px 28px 30px; }
}
</style>
