<script setup>
import McpAppCard from '../components/McpAppCard.vue';
import AnswerText from '../components/AnswerText.vue';
import { useLatestRequest, requestJson } from '../lib/requests';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useChat } from '@ai-sdk/vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Close,
  Delete,
  EditPen,
  Menu,
  Operation,
  Paperclip,
  Plus,
  Promotion,
  QuestionFilled,
  Refresh,
  Setting,
  User,
} from '@element-plus/icons-vue';
import { Code2, FileSearch, GitBranch, ListChecks, LoaderCircle, MessagesSquare, Sparkles, Star, ThumbsDown, ThumbsUp } from '@lucide/vue';
import { createAskSseTransport } from '../lib/askSseTransport';
import { stripCitationMarkers, hideEvidenceFooter } from '../lib/citationMarkers';
import { getLatestFinishedMcpCall, mergeMcpCallEvents } from '../lib/mcpCalls';
import { advanceTypewriterText, transferTypewriterProgress } from '../lib/typewriter';
import { getCurrentUserContext } from '../lib/userContext';
import { createMcpFormValues, normalizeMcpArguments } from '../lib/mcpInput';
import AppHeader from '../components/AppHeader.vue';
import McpInputRequestCard from '../components/McpInputRequestCard.vue';
import IntentTaskDetails from '../components/IntentTaskDetails.vue';
import McpCallDetails from '../components/McpCallDetails.vue';

defineOptions({ name: 'AiQaPage' });

const conversations = ref([]);
const conversationTitleElements = new Map();
const conversationTitleElementIds = new WeakMap();
const overflowingConversationTitleIds = ref(new Set());
let conversationTitleResizeObserver = null;
const composerInput = ref(null);
const likeStarParticles = [
  { x: -25, y: -22, delay: 0, size: 10, rotate: -28 },
  { x: -7, y: -32, delay: 35, size: 8, rotate: 12 },
  { x: 18, y: -27, delay: 70, size: 11, rotate: 34 },
  { x: 29, y: -7, delay: 15, size: 8, rotate: 58 },
  { x: 22, y: 18, delay: 55, size: 9, rotate: 86 },
  { x: -2, y: 27, delay: 85, size: 8, rotate: -18 },
  { x: -27, y: 14, delay: 45, size: 9, rotate: -62 },
];

const draft = ref('');
function insertCardText(text) {
  const next = draft.value ? draft.value + '\n' + text : text;
  if (next.length > 2000) return ElMessage.warning('输入内容不能超过 2000 字');
  draft.value = next;
}
const questionQueue = ref([]);
const queueRunnerActive = ref(false);
const answerTaskActive = ref(false);
const queueAutoAdvance = ref(true);
const editingQueueId = ref('');
const editingQueueText = ref('');
const priorityQuestion = ref(null);
let questionQueueId = 0;
// AI 回答消息使用统一的品牌头像，避免与用户头像混淆。
const assistantAvatarUrl = '';
// 默认查询文档知识库，避免普通业务问题仅因“接口”等词被自动误路由到代码。
// 用户可在每次发送前明确切换，当前选择会持续用于本会话后续提问。
const knowledgeScope = ref('knowledge');
const skills = ref([]);
const selectedSkillId = ref('');
const messageList = ref(null);
const messageTimeCache = ref({});
const feedbackState = ref({});
const feedbackAnimationState = ref({});
const mcpInputState = ref({});
const mcpInputTargets = ref({});
const mcpCallsByUserMessageId = ref({});
const mobileSidebarOpen = ref(false);
const sidebarSettingsVisible = ref(false);
const modelConfigVisible = ref(false);
const modelConfigs = ref([]);
const modelConfigLoading = ref(false);
const modelConfigLoadError = ref('');
const modelConfigSavingPurpose = ref('');
const modelPurposeLabels = { answer: '问答模型', embedding: '向量模型', graph: '图谱抽取模型', ocr: '图片识别模型', rerank: '重排模型', code: '代码分析模型' };
const modelPurposeMeta = {
  answer: { description: '生成知识库回答，并为长期记忆提取提供模型能力。', group: '问答生成' },
  embedding: { description: '为文档分块和用户问题生成向量，用于语义召回。', group: '检索增强' },
  rerank: { description: '对混合检索候选结果进行语义重排，失败时自动回退 RRF。', group: '检索增强' },
  graph: { description: '从文档内容中识别实体与关系，辅助构建知识图谱。', group: '内容处理' },
  ocr: { description: '识别图片文字和版面信息，用于图片类文档解析。', group: '内容处理' },
  code: { description: '分析已导入代码仓库，生成代码证据与业务问答结果。', group: '代码能力' },
};
const modelPurposeDefaults = {
  rerank: { model: 'qwen3-rerank', provider: 'openai-compatible' },
};
const enabledModelCount = computed(() => modelConfigs.value.filter((item) => item.enabled).length);

function formatModelUpdatedAt(value) {
  if (!value) return '尚未保存';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '已保存';
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date);
}

function openModelConfig() {
  sidebarSettingsVisible.value = false;
  modelConfigVisible.value = true;
  void loadModelConfigs();
}

function modelBaseUrlPlaceholder(item) {
  return item.purpose === 'rerank'
    ? 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-api/v1'
    : 'https://api.openai.com/v1';
}

function modelNamePlaceholder(item) {
  return item.purpose === 'rerank' ? 'qwen3-rerank' : 'qwen-plus';
}

async function loadModelConfigs() {
  modelConfigLoading.value = true;
  modelConfigLoadError.value = '';
  let data = [];
  try {
    const response = await fetch('/api/rbac/model-config');
    if (!response.ok) throw new Error('模型配置读取失败');
    const payload = await response.json();
    data = Array.isArray(payload) ? payload : [];
  } catch (error) {
    data = [];
    modelConfigLoadError.value = error instanceof Error ? error.message : '模型配置读取失败';
  } finally {
    modelConfigLoading.value = false;
  }
  const existing = new Map(data.map((item) => [item.purpose, item]));
  modelConfigs.value = Object.keys(modelPurposeLabels).map((purpose) => {
    const defaults = modelPurposeDefaults[purpose] || {};
    return existing.get(purpose) || ({
      purpose,
      model: defaults.model || '',
      baseUrl: '',
      provider: defaults.provider || 'openai-compatible',
      enabled: false,
      apiKey: '',
      apiKeyConfigured: false,
    });
  });
}
async function saveModelConfig(item) {
  modelConfigSavingPurpose.value = item.purpose;
  try {
    const submittedApiKey = item.apiKey?.trim() || '';
    const payload = {
      provider: item.provider || 'openai-compatible',
      ...(submittedApiKey ? { apiKey: submittedApiKey } : {}),
      ...(item.baseUrl?.trim() ? { baseUrl: item.baseUrl.trim() } : {}),
      model: item.model?.trim() || '',
      enabled: Boolean(item.enabled),
    };
    const response = await fetch(`/api/rbac/model-config/${encodeURIComponent(item.purpose)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const errorPayload = await response.json().catch(() => null);
      const message = Array.isArray(errorPayload?.message)
        ? errorPayload.message.join('；')
        : errorPayload?.message;
      throw new Error(message || '保存失败');
    }
    item.apiKey = '';
    item.apiKeyConfigured = item.apiKeyConfigured || Boolean(submittedApiKey);
    item.updatedAt = new Date().toISOString();
    ElMessage.success('模型配置已保存');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '模型配置保存失败');
  } finally {
    modelConfigSavingPurpose.value = '';
  }
}
const contextCompressionMessage = ref('');
const waitingSince = ref(0);
const waitingSeconds = ref(0);
const processingStageMessage = ref('请稍后，正在检索中');
const codeDrawerVisible = ref(false);
const activeCodeCitation = ref(null);
const activePendingQuestion = ref(null);
const stopRequested = ref(false);
const stoppingAnswer = ref(false);
const recoveringPendingQuestion = ref(false);
let conversationOpenRevision = 0;
let chatInitializationPromise = Promise.resolve();
let activeQuestionRunId = 0;
let activeAnswerUserMessageId = null;
let activeTypewriterSessionId = '';
let activeTypewriterMessageId = '';
const typewriterContent = ref({});
const typewriterTargets = new Map();
const typingIds = ref(new Set());
let previousFrame = 0;
let typewriterTimer = null;
const mcpAnswerUserMessageIds = new Map();
const pendingQuestionIdsByLocalMessageId = new Map();
let mcpInputRecoveryTimer = null;
let answerDeliveryRecoveryTimer = null;
const askTransport = createAskSseTransport();
const { messages, status, error, sendMessage, stop, clearError } = useChat({
  transport: askTransport.transport,
  onFinish: ({ isAbort }) => {
    stopAnswerDeliveryRecovery();
    // 当前队列会在 dispatchQuestion 收尾。这里不处理仍在运行中的队列，
    // 防止已经取消的旧流迟到后清理掉一条新的问答状态。
    if (queueRunnerActive.value) return;
    clearContextCompressionStatus();
    activePendingQuestion.value = null;
    if (isAbort || stopRequested.value) {
      stopRequested.value = false;
      stoppingAnswer.value = false;
      return;
    }
    void refreshChatLists();
  },
  onError: () => {
    stopAnswerDeliveryRecovery();
    stopMcpInputRecovery();
    clearContextCompressionStatus();
    activePendingQuestion.value = null;
    if (stopRequested.value) return;
  },
  onData: (part) => {
    lastStreamActivity = Date.now();
    if (part.type === 'data-done') {
      stopMcpInputRecovery();
      stopAnswerDeliveryRecovery();
    }
    if (part.type === 'data-pending-question') {
      activePendingQuestion.value = part.data;
      if (activeAnswerUserMessageId && part.data?.messageId) {
        mcpAnswerUserMessageIds.set(
          part.data.messageId,
          activeAnswerUserMessageId,
        );
        pendingQuestionIdsByLocalMessageId.set(
          activeAnswerUserMessageId,
          part.data.messageId,
        );
      }

      return;
    }
    if (part.type === 'data-intent-task') {
      attachDataPartToCurrentAnswer(part);
      if (part.data?.message) processingStageMessage.value = part.data.message;
      return;
    }
    if (part.type === 'data-mcp-input-request') {
      registerMcpInputRequest(part.data);
      bindMcpInputRequest(part.data);
      finishMcpInputPause();
      return;
    }
    if (part.type === 'data-done') {
      ensureCurrentAnswerText(part.data?.answer);
      attachDataPartToCurrentAnswer(part);
      return;
    }
    if (part.type === 'data-mcp-call') {
      if (part.data?.status === 'started' && activePendingQuestion.value)
        scheduleMcpInputRecovery(activePendingQuestion.value);
      registerMcpCallEvent(part.data);
      const tool = part.data?.tool;
      if (typeof tool === 'string' && tool) {
        processingStageMessage.value = part.data.status === 'started'
          ? `正在调用 MCP 工具：${tool}`
          : part.data.status === 'failed'
            ? `MCP 工具调用失败：${tool}，正在继续回答`
            : `已调用 MCP 工具：${tool}，正在生成回答`;
      }
      return;
    }
    if (part.type !== 'data-status') return;
    if (part.data?.message) {
      processingStageMessage.value = part.data.message;
    }
    const stage = part.data?.stage;
    if (stage === 'context_compressing') {
      const message = part.data?.message || '正在压缩上下文';
      contextCompressionMessage.value = message;
      processingStageMessage.value = message;
      return;
    }
    if (stage === 'context_ready') {
      clearContextCompressionStatus();
    }
  },
});

// useChat 的 messages 必须在流式响应期间保持稳定，否则切换会话会把正在
// 增长的 assistant message 覆盖掉。非当前流会话使用独立快照展示。
const messagesSessionId = ref('');
const sessionMessageCache = ref({});
// 初始会话和切换历史会话时，避免把尚未到达的消息误认为新会话。
const isConversationHistoryLoading = ref(true);

const activeConversation = computed(() => {
  return conversations.value.find((item) => item.active) ?? null;
});
const activeTitle = computed(
  () => activeConversation.value?.title ?? 'AI智能问答',
);
const isAnswering = computed(() => {
  return (
    answerTaskActive.value ||
    queueRunnerActive.value ||
    recoveringPendingQuestion.value ||
    status.value === 'submitted' ||
    status.value === 'streaming'
  );
});
const waitingAnswerMessage = computed(() => {
  return knowledgeScope.value === 'code' ? '正在检索代码库' : '请稍后，正在检索中';
});
const errorMessage = computed(() =>
  activeConversation.value?.id === messagesSessionId.value ? error.value?.message ?? '' : '',
);
const visibleMessages = computed(() => {
  const sessionId = activeConversation.value?.id;
  if (!sessionId || sessionId === messagesSessionId.value) return messages.value;
  return sessionMessageCache.value[sessionId] ?? [];
});
// 只缓存持久化消息的不可变部分。反馈、补参和当前流状态仍实时计算。
const historyParts = new WeakMap();
function parseMessage(message) {
  const cached = historyParts.get(message.parts);
  if (cached) return cached;
  const result = {
    evaluation: getMessageEvaluation(message),
    fullContent: getDisplayText(message),
    completed: hasCompletedAnswer(message),
    calls: message.historical ? getMessageMcpCalls(message) : undefined,
      apps: (message.parts ?? []).filter(part => part?.type === 'data-mcp-app' && part.data?.ticket).map(part => part.data),
      multiIntent: [...(message.parts ?? [])].reverse().find(part => part?.type === 'data-done')?.data?.multiIntent ?? null,
      intentEvents: (message.parts ?? []).filter(part => part?.type === 'data-intent-task').map(part => part.data),
  };
  if (message.historical && message.parts) historyParts.set(message.parts, result);
  return result;
}
const displayMessages = computed(() => {
  const sourceMessages = visibleMessages.value;
  const isLiveSession = String(activeConversation.value?.id ?? '') === messagesSessionId.value;
  const baseMessages = sourceMessages.map((message, index) => {
    const { evaluation, fullContent, apps, multiIntent, intentEvents, completed, calls } = parseMessage(message);
    const local = feedbackState.value[message.id] ?? {};
    const key = getTypewriterMessageKey(message);
    const isTyping = isLiveSession && typingIds.value.has(key);
    const content = fullContent;
    return {
      id: message.id,
      role: message.role,
      content,
      isTyping,
      progress: isTyping ? () => typewriterContent.value[key] : undefined,
      hasAnswerText: Boolean(fullContent.trim()),
      code: getMessageCode(),
      apps, multiIntent, intentEvents, historical: message.historical,
      mcpInputRequests: getMessageMcpInputRequests(message),
      mcpCalls: calls ?? getMessageMcpCalls(
        message,
        getLiveMcpCallsForAssistant(sourceMessages, index),
      ),
      time: formatMessageTime(getMessageCreatedAt(message, index)),
      evaluation: { ...evaluation, ...local },
      feedbackAnimation: feedbackAnimationState.value[message.id] ?? null,
      // data-done 是服务端明确发出的回答完成信号。仅依赖全局 status
      // 会在自动处理下一条问题或状态切换的瞬间，把等待提示挂在上一条答案上。
      isCompleted: completed && !isTyping,
    };
  });
  const requestsByAssistant = new Map();
  const syntheticRequestsByUser = new Map();
  const completedPromptAssistantIndices = new Set();
  for (const request of Object.values(mcpInputState.value)) {
    const targetUserId = mcpInputTargets.value[request.requestId];
    const userIndex = baseMessages.findIndex(
      (message) => message.id === targetUserId && message.role === 'user',
    );
    if (userIndex < 0) continue;
    const assistantIndex = findAssistantAfterUser(
      baseMessages,
      userIndex,
    );
    if (request.status === 'completed') {
      const assistant = baseMessages[assistantIndex];
      if (
        request.answer &&
        assistant?.content?.startsWith('为继续调用 ')
      ) {
        completedPromptAssistantIndices.add(assistantIndex);
      }
      continue;
    }
    if (!['pending', 'executing', 'failed'].includes(request.status)) continue;
    if (assistantIndex >= 0) {
      const requests = requestsByAssistant.get(assistantIndex) ?? [];
      requests.push(request);
      requestsByAssistant.set(assistantIndex, requests);
    } else {
      const requests = syntheticRequestsByUser.get(userIndex) ?? [];
      requests.push(request);
      syntheticRequestsByUser.set(userIndex, requests);
    }
  }
  const composed = baseMessages.flatMap((message, index) => {
    if (completedPromptAssistantIndices.has(index)) return [];
    const requests = requestsByAssistant.get(index);
    const current = requests?.length
      ? { ...message, mcpInputRequests: mergeMcpInputRequests(message.mcpInputRequests, requests) }
      : message;
    const syntheticRequests = syntheticRequestsByUser.get(index);
    if (!syntheticRequests?.length) return [current];
    return [
      current,
      {
        id: `mcp-input-${syntheticRequests.map((request) => request.requestId).join('-')}`,
        role: 'assistant',
        content: `为继续调用 ${[...new Set(syntheticRequests.map((request) => request.tool || 'MCP 工具'))].join('、')}，请在下方补充并确认参数。`,
        code: null,
        mcpInputRequests: syntheticRequests,
        mcpCalls: [],
        time: '',
        evaluation: {},
        feedbackAnimation: null,
        isCompleted: true,
      },
    ];
  });
  const latestAssistantIndex = composed.findLastIndex(
    (message) => message.role === 'assistant',
  );
  return composed.map((message, index) => ({
    ...message,
    isLiveAnswer: isLiveSession && isAnswering.value &&
      index === latestAssistantIndex && index === composed.length - 1 &&
      !message.isCompleted,
  })).filter((message) =>
    message.role !== 'assistant' || message.isLiveAnswer || message.isTyping ||
    message.apps?.length || message.content.trim() || message.mcpInputRequests.length || message.mcpCalls.length ||
    message.intentEvents?.length || message.multiIntent || message.code,
  );
});

// 以流中收到的正文为准，打字动画和后续生成不计入等待时间。
watch(
  () => {
    const last = displayMessages.value.at(-1);
    return last?.role === 'assistant' && last.isLiveAnswer &&
      !last.hasAnswerText && !last.mcpInputRequests.length
      ? waitingSince.value : 0;
  },
  (startedAt, _, onCleanup) => {
    if (!startedAt) return;
    const update = () => {
      waitingSeconds.value = Math.floor((Date.now() - startedAt) / 1000);
    };
    update();
    const timer = window.setInterval(update, 250);
    onCleanup(() => window.clearInterval(timer));
  },
);

function findAssistantAfterUser(messagesToSearch, userIndex) {
  for (let index = userIndex + 1; index < messagesToSearch.length; index += 1) {
    const message = messagesToSearch[index];
    if (message.role === 'user') return -1;
    if (message.role === 'assistant') return index;
  }
  return -1;
}
async function createConversation(title = '新的知识问答', options = {}) {
  const sessionTitle = typeof title === 'string' ? title : '新的知识问答';
  try {
    await stop();
    clearContextCompressionStatus();
    clearQuestionQueue();
    const session = await createChatSession(sessionTitle);
    conversations.value.forEach((item) => {
      item.active = false;
    });
    conversations.value.unshift(toConversation(session, true));
    messages.value = [];
    messagesSessionId.value = String(session.id);
    isConversationHistoryLoading.value = false;
    draft.value = '';
    mobileSidebarOpen.value = false;
    clearError();

    if (!options.silent) {
      ElMessage.success('新会话已创建');
    }
    return session;
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '新建会话失败');
    return null;
  }
}

const isNewChat = computed(() =>
  !isConversationHistoryLoading.value && !displayMessages.value.length &&
  !isAnswering.value && !questionQueue.value.length
);

const suggestions = computed(() => knowledgeScope.value === 'code'
  ? [
      { icon: Code2, label: '梳理项目结构', text: '请梳理项目的目录结构，介绍核心模块及其职责。' },
      { icon: GitBranch, label: '分析调用链路', text: '请梳理登录接口从接收请求到返回结果的调用链路。' },
      { icon: FileSearch, label: '定位鉴权逻辑', text: '请定位项目中的鉴权逻辑，并列出关键文件和函数。' },
    ]
  : [
      { icon: FileSearch, label: '查找制度', text: '请查找差旅报销制度，列出申请流程和所需材料，并标明出处。' },
      { icon: ListChecks, label: '整理会议纪要', text: '请根据最近一次会议纪要，整理关键结论、待办事项和负责人。' },
      { icon: Sparkles, label: '总结文档', text: '请总结《填写文档名称》的核心观点，并列出需要关注的细节。' },
    ]
);

function useSuggestion(text) {
  if (draft.value) return;
  draft.value = text;
  nextTick(() => composerInput.value?.focus());
}

function enqueueQuestion(text) {
  questionQueue.value.push({
    id: `question-${Date.now()}-${questionQueueId++}`,
    text,
    knowledgeScope: knowledgeScope.value,
    fromQueue: true,
  });
}

function createOptimisticUserMessage(text) {
  const message = {
    id: `local-user-${Date.now()}-${questionQueueId++}`,
    role: 'user',
    parts: [{ type: 'text', text }],
    createdAt: new Date().toISOString(),
  };
  messages.value = [...messages.value, message];
  if (activeConversation.value?.id) {
    messagesSessionId.value = String(activeConversation.value.id);
  }
  void nextTick().then(scrollToBottom);
  return message;
}

function ensureOptimisticMessageVisible(message) {
  if (messages.value.some((item) => item.id === message.id)) return;
  messages.value = [...messages.value, message];
}

function removeQueuedQuestion(index) {
  questionQueue.value.splice(index, 1);
}

function startEditQueuedQuestion(item) {
  editingQueueId.value = item.id;
  editingQueueText.value = item.text;
}

function cancelEditQueuedQuestion() {
  editingQueueId.value = '';
  editingQueueText.value = '';
}

async function confirmEditQueuedQuestion(index) {
  const text = editingQueueText.value.trim();
  if (!text) {
    ElMessage.warning('请输入调整后的问题');
    return;
  }

  const item = questionQueue.value[index];
  if (!item) {
    cancelEditQueuedQuestion();
    return;
  }

  const adjustedQuestion = {
    ...item,
    text,
    id: `question-${Date.now()}-${questionQueueId++}`,
    fromQueue: false,
  };
  questionQueue.value.splice(index, 1);
  cancelEditQueuedQuestion();

  // 标记为优先问题。当前 runner 在停止流返回后会优先消费它，
  // 从而实现“中断当前回答 -> 立即回答调整后的问题”，其余队列顺序保持不变。
  priorityQuestion.value = adjustedQuestion;
  queueAutoAdvance.value = false;
  if (isAnswering.value) {
    await stopAnswer();
  }

  if (!queueRunnerActive.value) {
    queueAutoAdvance.value = true;
    const nextQuestion = priorityQuestion.value;
    priorityQuestion.value = null;
    if (nextQuestion) void runQuestionQueue(nextQuestion);
  }
}

function moveQueuedQuestion(index, direction) {
  const targetIndex = index + direction;
  if (targetIndex < 0 || targetIndex >= questionQueue.value.length) return;
  const nextQueue = [...questionQueue.value];
  const [item] = nextQueue.splice(index, 1);
  nextQueue.splice(targetIndex, 0, item);
  questionQueue.value = nextQueue;
}

function clearQuestionQueue() {
  questionQueue.value = [];
}

async function dispatchQuestion(
  question,
  scope,
  pendingQuestionId,
  optimisticMessage,
  runId,
  { waitForInitialization = true } = {},
) {
  waitingSince.value = Date.now();
  processingStageMessage.value =
    scope === 'code' ? '正在检索代码库' : '请稍后，正在检索中';
  clearError();
  clearContextCompressionStatus();

  // 页面初始化和首次创建会话都可能发生网络等待。用户消息先由本地状态
  // 即时展示，待会话稳定后再使用同一个 ID 交给 useChat，避免闪烁或重复。
  // 刷新恢复是在 initializeChatPage 内触发的，此时不能再次等待自身的
  // 初始化 Promise，否则会先移除 pending 消息再永久停在等待状态。
  if (waitForInitialization) await chatInitializationPromise;
  if (runId !== activeQuestionRunId) {
    if (optimisticMessage) ensureOptimisticMessageVisible(optimisticMessage);
    return;
  }
  await ensureActiveConversation(question);
  const conversation = await ensureWritableConversation(question);
  if (!conversation) {
    return;
  }
  const visibleUserMessage = optimisticMessage ?? createOptimisticUserMessage(question);
  ensureOptimisticMessageVisible(visibleUserMessage);
  if (runId !== activeQuestionRunId) {
    return;
  }
  followAnswer.value = true;
  conversation.title = question;
  const sessionId = String(conversation.id);
  messagesSessionId.value = sessionId;
  activeAnswerUserMessageId = visibleUserMessage.id;
  activeTypewriterSessionId = sessionId;
  activeTypewriterMessageId = '';
  lastStreamActivity = Date.now();
  scheduleAnswerDeliveryRecovery(visibleUserMessage, runId);
  await nextTick();
  scrollToBottom();

  await sendMessage(
    { text: question, messageId: visibleUserMessage.id },
    {
      body: {
        sessionId,
        knowledgeScope: scope,
        ...(selectedSkillId.value && scope === 'knowledge' ? { skillId: selectedSkillId.value } : {}),
        ...(pendingQuestionId ? { pendingQuestionId } : {}),
      },
    },
  );
  if (runId === activeQuestionRunId) {
    const { assistantIndex } = findLocalQuestionMessages(visibleUserMessage);
    const answer = messages.value[assistantIndex];
    const recovered = (answer && hasCompletedAnswer(answer) && getMessageText(answer)) ||
      await recoverMissingAssistantMessage(visibleUserMessage, runId);
    if (recovered || hasPendingMcpInputRequest(visibleUserMessage.id)) {
      stopAnswerDeliveryRecovery();
    } else {
      // 部分服务端路径会先关闭 SSE、再异步提交回答。此时重新启动补偿读取，
      // 直到持久化结果可见，避免页面永远停留在空助手消息。
      scheduleAnswerDeliveryRecovery(visibleUserMessage, runId);
    }
    activePendingQuestion.value = null;
    void refreshChatLists();
  }
}

async function recoverMissingAssistantMessage(userMessage, runId) {
  const sessionId = activeTypewriterSessionId;
  if (!sessionId || runId !== activeQuestionRunId || !userMessage?.id) return false;
  if (messagesSessionId.value !== sessionId) return false;

  // MCP 补参卡已由实时 data part 挂到当前用户消息上，不能用持久化快照替换，
  // 否则会丢失用户刚填写但尚未确认的字段。
  if (hasPendingMcpInputRequest(userMessage.id)) return false;

  try {
    const questionId = pendingQuestionIdsByLocalMessageId.get(userMessage.id) || userMessage.pendingQuestionId;
    const persistedAssistant = questionId
      ? (await fetchJson(`/api/chat/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(questionId)}`)).answer
      : findPersistedAssistantForQuestion(await fetchJson(
          `/api/chat/sessions/${encodeURIComponent(sessionId)}/messages?limit=30`,
        ), userMessage);
    if (runId !== activeQuestionRunId || messagesSessionId.value !== sessionId) return false;
    if (!persistedAssistant?.content) return false;
    if (persistedAssistant.content.startsWith('为继续调用 ')) return false;

    const { userIndex, assistantIndex } = findLocalQuestionMessages(userMessage);
    if (userIndex < 0) return false;
    const recoveredMessages = [...messages.value];
    recoveredMessages.splice(userIndex + 1, assistantIndex < 0 ? 0 : 1, toUiMessage(persistedAssistant));
    messages.value = recoveredMessages;
    messagesSessionId.value = String(sessionId);
    sessionMessageCache.value = {
      ...sessionMessageCache.value,
      [String(sessionId)]: recoveredMessages,
    };
    await nextTick();
    scrollToBottom();
    return true;
  } catch {
    // 流式消息仍是主路径；补偿读取失败时不覆盖用户当前界面。
    return false;
  }
}

function findLocalQuestionMessages(userMessage) {
  let userIndex = messages.value.findIndex(
    (message) => message.id === userMessage?.id && message.role === 'user',
  );
  if (userIndex < 0) {
    const content = getMessageText(userMessage);
    if (content) {
      userIndex = messages.value.findLastIndex(
        (message) => message.role === 'user' && getMessageText(message) === content,
      );
    }
  }
  return {
    userIndex,
    assistantIndex: userIndex >= 0
      ? findAssistantAfterUser(messages.value, userIndex)
      : -1,
  };
}

function findPersistedAssistantForQuestion(persistedMessages, userMessage) {
  const pendingMessageId = pendingQuestionIdsByLocalMessageId.get(userMessage?.id);
  let userIndex = pendingMessageId
    ? persistedMessages.findIndex(
      (message) => message.id === pendingMessageId && message.role === 'user',
    )
    : -1;

  if (userIndex < 0) {
    const content = getMessageText(userMessage);
    if (!content) return null;
    userIndex = persistedMessages.findLastIndex(
      (message) => message.role === 'user' && message.content === content,
    );
  }
  if (userIndex < 0) return null;

  const user = persistedMessages[userIndex];
  if (user.turnId) {
    return persistedMessages.find(
      (message) => message.role === 'assistant' && message.turnId === user.turnId,
    ) ?? null;
  }

  for (let index = userIndex + 1; index < persistedMessages.length; index += 1) {
    const message = persistedMessages[index];
    if (message.role === 'user') break;
    if (message.role === 'assistant') return message;
  }
  return null;
}

function hasPendingMcpInputRequest(userMessageId) {
  return Object.values(mcpInputState.value).some(
    (request) =>
      mcpInputTargets.value[request.requestId] === userMessageId &&
      ['pending', 'executing', 'failed'].includes(request.status),
  );
}

let lastStreamActivity = 0;
function scheduleAnswerDeliveryRecovery(userMessage, runId) {
  stopAnswerDeliveryRecovery();
  let attempt = 0;

  const poll = async () => {
    if (runId !== activeQuestionRunId) {
      stopAnswerDeliveryRecovery();
      return;
    }

    const { assistantIndex } = findLocalQuestionMessages(userMessage);
    const localAssistant = assistantIndex >= 0
      ? messages.value[assistantIndex]
      : null;
    if (localAssistant && hasCompletedAnswer(localAssistant) && getMessageText(localAssistant)) {
      stopAnswerDeliveryRecovery();
      return;
    }

    if (document.hidden || Date.now() - lastStreamActivity < 7000) {
      answerDeliveryRecoveryTimer = window.setTimeout(poll, 4000);
      return;
    }
    const recovered = await recoverMissingAssistantMessage(
      userMessage,
      runId,
    );
    if (recovered && runId === activeQuestionRunId) {
      // 服务端答案已经完整持久化而 SDK 流仍未回调时，主动释放本地流状态。
      // 此时不发送服务端取消，避免影响已完成的问答审计记录。
      activeQuestionRunId += 1;
      queueAutoAdvance.value = false;
      activePendingQuestion.value = null;
      queueRunnerActive.value = false;
      answerTaskActive.value = false;
      clearContextCompressionStatus();
      askTransport.abortCurrentRequest();
      void stop().catch(() => undefined).finally(() => {
        clearError();
        status.value = 'ready';
      });
      stopAnswerDeliveryRecovery();
      return;
    }

    if (attempt++ < 16) {
      answerDeliveryRecoveryTimer = window.setTimeout(poll, Math.min(8000, 1000 * 2 ** attempt));
    } else {
      stopAnswerDeliveryRecovery();
    }
  };

  answerDeliveryRecoveryTimer = window.setTimeout(poll, 8000);
}

function stopAnswerDeliveryRecovery() {
  if (!answerDeliveryRecoveryTimer) return;
  window.clearTimeout(answerDeliveryRecoveryTimer);
  answerDeliveryRecoveryTimer = null;
}

async function runQuestionQueue(firstQuestion, options = {}) {
  if (queueRunnerActive.value) return;
  const runId = ++activeQuestionRunId;
  stopRequested.value = false;
  stoppingAnswer.value = false;
  queueRunnerActive.value = true;
  answerTaskActive.value = true;

  let currentQuestion = firstQuestion;
  try {
    while (currentQuestion) {
      try {
        await dispatchQuestion(
          currentQuestion.text,
          currentQuestion.knowledgeScope,
          currentQuestion.pendingQuestionId,
          currentQuestion.optimisticMessage,
          runId,
          options,
        );
      } catch {
        if (currentQuestion.fromQueue) {
          questionQueue.value.unshift(currentQuestion);
          ElMessage.warning('当前问题回答失败，待回答队列已暂停');
        }
        break;
      }

      if (runId !== activeQuestionRunId) break;

      if (priorityQuestion.value) {
        currentQuestion = priorityQuestion.value;
        priorityQuestion.value = null;
        queueAutoAdvance.value = true;
        continue;
      }

      // 停止回答时保留剩余队列，避免用户尚未确认的问题被静默发送。
      if (!queueAutoAdvance.value) break;
      currentQuestion = questionQueue.value.shift() ?? null;
    }
  } finally {
    if (runId === activeQuestionRunId) {
      queueRunnerActive.value = false;
      answerTaskActive.value = false;
      stopRequested.value = false;
      stoppingAnswer.value = false;
    }
  }
}

async function sendQuestion() {
  const question = draft.value.trim();
  if (!question) return;

  draft.value = '';
  if (isAnswering.value || queueRunnerActive.value) {
    enqueueQuestion(question);
    return;
  }

  const optimisticMessage = createOptimisticUserMessage(question);
  queueAutoAdvance.value = true;
  void runQuestionQueue({
    text: question,
    knowledgeScope: knowledgeScope.value,
    fromQueue: false,
    optimisticMessage,
  });
}

function openCodeCitation(citation) {
  if (!citation) {
    ElMessage.warning('该调用链节点没有可展示的源码片段');
    return;
  }
  activeCodeCitation.value = citation;
  codeDrawerVisible.value = true;
}

async function stopAnswer() {
  if (!isAnswering.value || stoppingAnswer.value) return;
  queueAutoAdvance.value = false;
  stopRequested.value = true;
  stoppingAnswer.value = true;
  const stoppedRunId = activeQuestionRunId;
  // 使正在等待网络或 SDK 收尾的旧任务立刻失效；它随后返回时不会再推进队列。
  activeQuestionRunId += 1;
  const sessionId = activeConversation.value?.id;
  const pendingQuestion = activePendingQuestion.value;
  if (
    pendingQuestion?.sessionId &&
    pendingQuestion?.messageId &&
    String(pendingQuestion.sessionId) === String(activeConversation.value?.id)
  ) {
    void fetchJson(
      `/api/chat/sessions/${encodeURIComponent(pendingQuestion.sessionId)}/pending-questions/${encodeURIComponent(pendingQuestion.messageId)}/cancel`,
      { method: 'POST' },
    ).catch(() => {
      // 浏览器侧 stop 仍会中断 SSE；显式取消失败不能阻塞用户停止当前输出。
    });
  }
  if (sessionId) {
    void fetchJson(
      `/api/chat/sessions/${encodeURIComponent(sessionId)}/active-asks/cancel`,
      { method: 'POST' },
    ).catch(() => {
      // 此接口用于覆盖尚未取得 pendingQuestionId 的早期取消场景。
    });
  }
  activePendingQuestion.value = null;
  askTransport.abortCurrentRequest();
  await stop().catch(() => undefined);
  clearContextCompressionStatus();
  // AI SDK 可能因代理层未及时关闭而保持 streaming。中断已发出后立即恢复
  // 可发送状态，旧任务由 runId 隔离，不能再占用或污染后续问答。
  if (activeQuestionRunId === stoppedRunId + 1) {
    queueRunnerActive.value = false;
    answerTaskActive.value = false;
    status.value = 'ready';
    stopRequested.value = false;
    stoppingAnswer.value = false;
    ElMessage.info('已停止当前问答');
  }
}

function clearContextCompressionStatus() {
  contextCompressionMessage.value = '';
}

async function submitFeedback(message, rating) {
  const qaRecordId = message.evaluation?.qaRecordId;
  if (!qaRecordId || message.evaluation?.pending) return;

  const previousRating = message.evaluation.feedbackRating ?? null;
  const previousComment = message.evaluation.feedbackComment ?? null;
  const nextRating = previousRating === rating ? 0 : rating;

  let comment = '';
  if (nextRating < 0) {
    try {
      const result = await ElMessageBox.prompt(
        '请说明回答中不准确或需要改进的内容（可留空）',
        '反馈回答',
        {
          confirmButtonText: '提交',
          cancelButtonText: '取消',
          inputType: 'textarea',
          inputPlaceholder: '例如：引用没有支持第二段结论',
          inputValidator: (value) =>
            !value || value.length <= 2000 || '反馈不能超过 2000 字',
        },
      );
      comment = result.value?.trim() ?? '';
    } catch {
      return;
    }
  }

  setFeedbackState(message.id, {
    pending: true,
    feedbackRating: nextRating === 0 ? null : nextRating,
    feedbackComment: nextRating === 0 ? null : comment || null,
  });
  if (nextRating === 1) {
    triggerFeedbackAnimation(message.id, 'liked');
  } else if (nextRating === 0 && previousRating === 1) {
    triggerFeedbackAnimation(message.id, 'unliked');
  }

  try {
    const result = await fetchJson(
      `/api/chat/qa-records/${qaRecordId}/feedback`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          rating: nextRating,
          ...(comment ? { comment } : {}),
        }),
      },
    );
    setFeedbackState(message.id, {
      pending: false,
      feedbackRating: result.feedbackRating,
      feedbackComment: result.feedbackComment,
      reviewStatus: result.reviewStatus,
    });
    if (rating < 0) {
      ElMessage.success(nextRating === 0 ? '已取消反馈' : '反馈已提交');
    }
  } catch (err) {
    setFeedbackState(message.id, {
      pending: false,
      feedbackRating: previousRating,
      feedbackComment: previousComment,
    });
    ElMessage.error(err instanceof Error ? err.message : '反馈提交失败');
  }
}

function triggerFeedbackAnimation(messageId, type) {
  feedbackAnimationState.value = {
    ...feedbackAnimationState.value,
    [messageId]: {
      type,
      key: `${type}-${Date.now()}-${Math.random()}`,
    },
  };
}

function setFeedbackState(messageId, state) {
  feedbackState.value = {
    ...feedbackState.value,
    [messageId]: {
      ...(feedbackState.value[messageId] ?? {}),
      ...state,
    },
  };
}

const followAnswer = ref(true);
let scrollFrame;
function scrollToBottom() {
  if (!messageList.value || !followAnswer.value || scrollFrame != null) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = null;
    const el = messageList.value;
    if (el && followAnswer.value) el.scrollTop = el.scrollHeight;
  });
}
function jumpToLatest() {
  followAnswer.value = true;
  scrollToBottom();
}
function onMessageScroll() {
  const el = messageList.value;
  if (!el || loadingEarlier.value) return;
  followAnswer.value = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  if (el.scrollTop < 32 && !followAnswer.value && hasEarlier.value) void loadEarlier();
}

function getTypewriterMessageKey(message) {
  return String(message?.id || '');
}

function scheduleTypewriterTick() {
  if (typewriterTimer || !typewriterTargets.size) return;
  typewriterTimer = requestAnimationFrame(runTypewriterTick);
}

function runTypewriterTick(now) {
  typewriterTimer = null;
  if (now - previousFrame < 15) return scheduleTypewriterTick();
  previousFrame = now;
  const nextContent = { ...typewriterContent.value };
  let changed = false;

  for (const [messageId, target] of typewriterTargets) {
    const current = nextContent[messageId] ?? '';
    const next = advanceTypewriterText(current, target);
    if (next !== current) {
      nextContent[messageId] = next;
      changed = true;
    }
    if (next === target) {
      typewriterTargets.delete(messageId);
      typingIds.value.delete(messageId);
    }
  }

  if (changed) {
    typewriterContent.value = nextContent;
    void nextTick().then(scrollToBottom);
  }
  scheduleTypewriterTick();
}

function syncCurrentAnswerTypewriter(messageList) {
  if (
    !activeAnswerUserMessageId ||
    !activeTypewriterSessionId ||
    String(messagesSessionId.value) !== activeTypewriterSessionId
  ) return;

  let userIndex = messageList.findIndex(
    (message) => message.id === activeAnswerUserMessageId && message.role === 'user',
  );
  // 持久化补偿会把前端临时 ID 换成数据库 ID，但当前问题仍是最后一条用户消息。
  if (userIndex < 0) {
    userIndex = messageList.findLastIndex((message) => message.role === 'user');
  }
  const assistantIndex = userIndex >= 0
    ? findAssistantAfterUser(messageList, userIndex)
    : -1;
  if (assistantIndex < 0) return;

  const assistant = messageList[assistantIndex];
  const messageId = getTypewriterMessageKey(assistant);
  const target = getDisplayText(assistant);
  if (target && target !== typewriterTargets.get(messageId)) lastStreamActivity = Date.now();
  if (!messageId || !target) return;
  if (activeTypewriterMessageId && activeTypewriterMessageId !== messageId) {
    typewriterContent.value = transferTypewriterProgress(
      typewriterContent.value, activeTypewriterMessageId, messageId, target,
    );
    typewriterTargets.delete(activeTypewriterMessageId);
    typingIds.value.delete(activeTypewriterMessageId);
  }
  activeTypewriterMessageId = messageId;
  // 多任务回答可能一次收到全部正文和完成事件，流结束后仍按字素展示剩余内容。
  const current = typewriterContent.value[messageId];
  if (current === target) {
    typingIds.value.delete(messageId);
    typewriterTargets.delete(messageId);
    return;
  }
  if (current === undefined || !target.startsWith(current)) {
    typewriterContent.value = {
      ...typewriterContent.value,
      [messageId]: advanceTypewriterText('', target),
    };
  }

  typingIds.value.add(messageId);
  typewriterTargets.set(messageId, target);
  scheduleTypewriterTick();
}

function stopTypewriter() {
  if (typewriterTimer) cancelAnimationFrame(typewriterTimer);
  typewriterTimer = null;
  typewriterTargets.clear();
  typingIds.value.clear();
}

// 预览只用于展示，不参与持久化补偿、取消或完成状态判断。
function getDisplayText(message) {
  const text = getMessageText(message);
  if (message.role !== 'assistant') return text;
  const complete = message.historical || hasCompletedAnswer(message);
  const preview = !text && !complete
    ? message.parts?.findLast(part => part.type === 'data-intent-preview')
    : undefined;
  return hideEvidenceFooter(text || stripCitationMarkers(preview?.data ?? ''), !complete);
}

function getMessageText(message) {
  if (!Array.isArray(message.parts)) return '';

  const finalAnswer = message.role === 'assistant'
    ? message.parts.findLast(part => part.type === 'data-done')?.data?.answer
    : undefined;
  if (typeof finalAnswer === 'string') return stripCitationMarkers(finalAnswer);
  const text = message.parts
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('');

  return message.role === 'assistant' ? stripCitationMarkers(text) : text;
}

function getMessageCode() {
  // 代码问答使用源码证据生成结论，但用户可见结果不展示证据列表卡片。
  // 保留后端返回的 code 元数据，便于回答生成、审计和后续诊断使用。
  return null;
}

function registerMcpInputRequest(request) {
  if (!request?.requestId) return;
  const current = mcpInputState.value[request.requestId] ?? {};
  const preserveLocalValues =
    ['pending', 'failed'].includes(current.status) &&
    ['pending', 'failed'].includes(request.status);
  const values = createMcpFormValues(
    request,
    preserveLocalValues ? current.values : undefined,
  );
  mcpInputState.value = {
    ...mcpInputState.value,
    [request.requestId]: { ...current, ...request, values },
  };
}

function getMcpInputTargetUserMessageId(request) {
  const sourceMessageId = request?.sourceMessageId;
  return (
    (sourceMessageId && mcpAnswerUserMessageIds.get(sourceMessageId)) ||
    activeAnswerUserMessageId
  );
}

function bindMcpInputRequest(request) {
  if (!request?.requestId) return;
  const targetUserMessageId = getMcpInputTargetUserMessageId(request);
  if (!targetUserMessageId) return;
  mcpInputTargets.value = {
    ...mcpInputTargets.value,
    [request.requestId]: targetUserMessageId,
  };
  stopMcpInputRecovery();
  stopAnswerDeliveryRecovery();
  processingStageMessage.value = `请补充 ${request.tool || 'MCP 工具'} 的调用参数`;
  void nextTick().then(scrollToBottom);
}

function scheduleMcpInputRecovery(pendingQuestion) {
  stopMcpInputRecovery();
  const runId = activeQuestionRunId;
  const sessionId = pendingQuestion?.sessionId;
  const sourceMessageId = pendingQuestion?.messageId;
  let attempt = 0;

  const poll = async () => {
    if (
      runId !== activeQuestionRunId ||
      !sessionId ||
      !sourceMessageId ||
      !isAnswering.value
    ) {
      stopMcpInputRecovery();
      return;
    }
    if (document.hidden || Date.now() - lastStreamActivity < 4000) {
      mcpInputRecoveryTimer = window.setTimeout(poll, 4000);
      return;
    }
    const requests = await fetchJson(
      `/api/chat/mcp-input-requests?sessionId=${encodeURIComponent(sessionId)}`,
    ).catch(() => []);
    if (runId !== activeQuestionRunId || !isAnswering.value) return;
    const currentRequests = requests.filter(
      (request) =>
        request.sourceMessageId === sourceMessageId &&
        ['pending', 'failed', 'executing'].includes(request.status),
    );
    if (currentRequests.length) {
      currentRequests.forEach((request) => {
        registerMcpInputRequest(request);
        bindMcpInputRequest(request);
      });
      finishMcpInputPause();
      return;
    }
    if (attempt++ < 32) {
      // SSE 长时间无活动后再检查补参，并逐步降低频率。
      const delay = Math.min(8000, 2000 * 2 ** attempt);
      mcpInputRecoveryTimer = window.setTimeout(poll, delay);
    } else {
      stopMcpInputRecovery();
    }
  };

  mcpInputRecoveryTimer = window.setTimeout(poll, 4000);
}

function stopMcpInputRecovery() {
  if (!mcpInputRecoveryTimer) return;
  window.clearTimeout(mcpInputRecoveryTimer);
  mcpInputRecoveryTimer = null;
}

function attachDataPartToCurrentAnswer(partToAttach) {
  const messageIndex = findCurrentAnswerMessageIndex();
  if (messageIndex < 0) return false;

  const message = messages.value[messageIndex];
  const parts = Array.isArray(message.parts) ? message.parts : [];
  const hasPart = parts.some((part) => {
    if (part?.type !== partToAttach.type) return false;
    if (partToAttach.id && part.id === partToAttach.id) return true;
    return (
      partToAttach.type === 'data-mcp-input-request' &&
      part.data?.requestId === partToAttach.data?.requestId
    );
  });
  if (hasPart) {
    if (partToAttach.type === 'data-intent-task') {
      messages.value = messages.value.map((item, index) => index === messageIndex ? { ...item, parts: parts.map(part => part.type === partToAttach.type && part.id === partToAttach.id ? partToAttach : part) } : item);
    }
    return true;
  }

  messages.value = messages.value.map((item, index) => index === messageIndex
    ? {
        ...item,
        parts: [...parts, partToAttach],
      }
    : item);
  return true;
}

function findCurrentAnswerMessageIndex() {
  const userIndex = messages.value.findIndex(
    (message) => message.id === activeAnswerUserMessageId && message.role === 'user',
  );
  if (userIndex >= 0) return findAssistantAfterUser(messages.value, userIndex);
  return messages.value.findLastIndex((message) => message.role === 'assistant');
}

function ensureCurrentAnswerText(answer) {
  const text = typeof answer === 'string' ? answer.trim() : '';
  if (!text) return false;

  const userIndex = messages.value.findIndex(
    (message) => message.id === activeAnswerUserMessageId && message.role === 'user',
  );
  const assistantIndex = userIndex >= 0
    ? findAssistantAfterUser(messages.value, userIndex)
    : -1;
  if (assistantIndex >= 0) {
    const assistant = messages.value[assistantIndex];
    if (getMessageText(assistant)) return true;
    const parts = Array.isArray(assistant.parts) ? assistant.parts : [];
    messages.value = messages.value.map((message, index) => (
      index === assistantIndex
        ? { ...assistant, content: text, parts: [...parts, { type: 'text', text }] }
        : message
    ));
    return true;
  }

  const answerMessage = {
    id: `stream-answer-${Date.now()}`,
    role: 'assistant',
    content: text,
    parts: [{ type: 'text', text }],
    createdAt: new Date().toISOString(),
  };
  const nextMessages = [...messages.value];
  if (userIndex >= 0) nextMessages.splice(userIndex + 1, 0, answerMessage);
  else nextMessages.push(answerMessage);
  messages.value = nextMessages;
  return true;
}

function finishMcpInputPause() {
  // 服务端在 data-mcp-input-request 后紧接着输出 data-done 与 finish。
  // 这里不能提前 abort：AI SDK 仍在串行处理同一条流的收尾，强制中断会让
  // 下一条请求到达服务端却无法把响应写回 messages。自然完成后，onFinish
  // 与 runQuestionQueue 会统一恢复可发送状态。
  stopMcpInputRecovery();
}

function getMessageMcpInputRequests(message) {
  if (!Array.isArray(message.parts)) return [];
  const requests = message.parts
    .filter((part) => part?.type === 'data-mcp-input-request')
    .map((part) => mcpInputState.value[part.data.requestId] ?? part.data)
    .filter((request) => request && !['cancelled', 'completed', 'expired'].includes(request.status));
  const unique = new Map();
  for (const request of requests) {
    const identity = JSON.stringify([
      request.service,
      request.tool,
      (request.fields ?? []).map((field) => [
        field.name,
        request.values?.[field.name] ?? field.value ?? null,
      ]),
    ]);
    unique.set(identity, request);
  }
  return [...unique.values()];
}

function mergeMcpInputRequests(existing = [], incoming = []) {
  const requests = new Map();
  for (const request of [...existing, ...incoming]) {
    if (request?.requestId) requests.set(request.requestId, request);
  }
  return [...requests.values()];
}

function registerMcpCallEvent(event) {
  if (!activeAnswerUserMessageId || !event?.id) return;
  const current = mcpCallsByUserMessageId.value[activeAnswerUserMessageId] ?? [];
  mcpCallsByUserMessageId.value = {
    ...mcpCallsByUserMessageId.value,
    [activeAnswerUserMessageId]: mergeMcpCallEvents(current, [event]),
  };
}

function getLiveMcpCallsForAssistant(messageList, assistantIndex) {
  if (messageList[assistantIndex]?.role !== 'assistant') return [];
  let userIndex = assistantIndex - 1;
  while (userIndex >= 0 && messageList[userIndex]?.role !== 'user') userIndex -= 1;
  const userMessageId = messageList[userIndex]?.id;
  const direct = mcpCallsByUserMessageId.value[userMessageId] ?? [];
  if (direct.length) return direct;

  // 持久化补偿可能会把临时用户消息 ID 替换为数据库 ID。当前回答仍需读取
  // 本轮缓存，避免 SSE 已结束但调用详情随临时 ID 一起丢失。
  const isCurrentAnswer =
    String(messagesSessionId.value) === activeTypewriterSessionId &&
    findAssistantAfterUser(messageList, userIndex) === assistantIndex &&
    !messageList.slice(assistantIndex + 1).some((item) => item.role === 'user');
  return isCurrentAnswer
    ? mcpCallsByUserMessageId.value[activeAnswerUserMessageId] ?? []
    : [];
}

function getMessageMcpCalls(message, liveCalls = []) {
  if (message.hideMcpCallDetails) return [];
  const streamedEvents = [];
  for (const part of message.parts ?? []) {
    if (part?.type !== 'data-mcp-call' || !part.data?.id) continue;
    streamedEvents.push(part.data);
  }
  const latestStreamedCall = getLatestFinishedMcpCall(
    mergeMcpCallEvents(streamedEvents, liveCalls),
  );
  // 当前流式消息同时包含 data-mcp-call 和 data-done。已有实时终态记录时
  // 直接使用它，避免再从 data-done 的 Agent 轮次恢复出一条重复记录。
  // 一次回答可能连续调用多个工具，列表只展示最后一次已结束的调用详情。
  if (latestStreamedCall) return [latestStreamedCall];

  // 页面刷新后的历史消息不再保留 SSE part，此时才从持久化轮次恢复。
  const donePart = [...(message.parts ?? [])]
    .reverse()
    .find((part) => part?.type === 'data-done');
  const rounds = donePart?.data?.retrieval?.agent?.rounds ?? [];
  const historyCalls = [];
  for (const round of rounds) {
    for (const [index, step] of (round.steps ?? []).entries()) {
      if (step.source !== 'mcp') continue;
      const id = `history-${round.round}-${index}`;
      historyCalls.push({
        id,
        tool: String(step.tool || '').split('.').pop() || step.tool,
        service: step.mcpService,
        status: step.error ? 'failed' : 'completed',
        arguments: step.arguments ?? {},
        output: step.output ?? null,
        error: step.error ?? null,
      });
    }
  }
  // 历史消息没有实时 part，同样只保留最后一次调用，保持和流式回答一致。
  const latestHistoryCall = getLatestFinishedMcpCall(historyCalls);
  return latestHistoryCall ? [latestHistoryCall] : [];
}

function updateMcpInputValue(requestId, name, value) {
  const request = mcpInputState.value[requestId];
  if (!request) return;
  mcpInputState.value = {
    ...mcpInputState.value,
    [requestId]: {
      ...request,
      values: { ...request.values, [name]: value },
    },
  };
}

async function confirmMcpInput(request) {
  const currentRequest = mcpInputState.value[request.requestId] ?? request;
  let normalizedArguments;
  try {
    normalizedArguments = normalizeMcpArguments(currentRequest);
  } catch (err) {
    ElMessage.warning(err instanceof Error ? err.message : '请检查工具参数');
    return;
  }
  mcpInputState.value = {
    ...mcpInputState.value,
    [request.requestId]: {
      ...currentRequest,
      status: 'executing',
      error: null,
    },
  };
  try {
    const result = await fetchJson(
      `/api/chat/mcp-input-requests/${encodeURIComponent(request.requestId)}/confirm`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ arguments: normalizedArguments }),
      },
    );
    mcpInputState.value = {
      ...mcpInputState.value,
      [request.requestId]: {
        ...currentRequest,
        status: result.status,
        result: result.result,
        answer: result.answer,
        error: null,
      },
    };
    if (result.status === 'completed') {
      replaceMcpInputPromptWithAnswer(
        currentRequest,
        result.answer,
        normalizedArguments,
        result.result,
        result.intentResponse,
        result.app,
      );
    }
    ElMessage.success('参数已确认，MCP 工具调用完成');
  } catch (err) {
    mcpInputState.value = {
      ...mcpInputState.value,
      [request.requestId]: {
        ...currentRequest,
        status: 'failed',
        error: getMcpInputFailureMessage(err),
      },
    };
  }
}

function replaceMcpInputPromptWithAnswer(
  request,
  answer,
  argumentsValue = request.values ?? {},
  output = null,
  intentResponse = null,
  app = null,
) {
  const appParts = app ? [{ type: 'data-mcp-app', data: app }] : [];
  const text = typeof answer === 'string' ? answer.trim() : '';
  const callPart = {
    type: 'data-mcp-call',
    data: {
      id: `mcp-input-${request.requestId}`,
      tool: request.tool || 'MCP 工具',
      service: request.service || '',
      status: 'completed',
      arguments: argumentsValue,
      output: output ?? null,
      error: null,
    },
  };

  const targetUserId = mcpInputTargets.value[request.requestId];
  const userIndex = messages.value.findIndex(
    (message) => message.id === targetUserId && message.role === 'user',
  );
  const assistantIndex = userIndex >= 0
    ? findAssistantAfterUser(messages.value, userIndex)
    : -1;
  const answerPart = { type: 'text', text };

  if (assistantIndex >= 0) {
    const assistant = messages.value[assistantIndex];
    const doneParts = intentResponse ? [{ type: 'data-done', id: 'done', data: intentResponse }] : (assistant.parts ?? []).filter(
      (part) => part?.type === 'data-done',
    );
    messages.value = messages.value.map((message, index) => (
      index === assistantIndex
        ? {
          ...assistant,
          ...(text ? { content: text } : {}),
          parts: [answerPart, callPart, ...appParts, ...doneParts],
          hideMcpCallDetails: false,
        }
        : message
    ));
  } else {
    const answerMessage = {
      id: `mcp-answer-${request.requestId}`,
      role: 'assistant',
      content: text || 'MCP 工具调用已完成。',
      parts: [answerPart, callPart, ...appParts, ...(intentResponse ? [{ type: 'data-done', id: 'done', data: intentResponse }] : [])],
      createdAt: new Date().toISOString(),
      hideMcpCallDetails: false,
    };
    const nextMessages = [...messages.value];
    if (userIndex >= 0) nextMessages.splice(userIndex + 1, 0, answerMessage);
    else nextMessages.push(answerMessage);
    messages.value = nextMessages;
  }
  void nextTick().then(scrollToBottom);
}

function getMcpInputFailureMessage(error) {
  const fallback = 'MCP 工具调用失败，请检查参数后重试';
  const rawMessage = error instanceof Error ? error.message : '';
  if (!rawMessage) return fallback;
  try {
    const payload = JSON.parse(rawMessage);
    if (Array.isArray(payload?.message)) return payload.message.join('；');
    if (typeof payload?.message === 'string') return payload.message;
    if (typeof payload?.error === 'string') return payload.error;
  } catch {
    // 非 JSON 错误已是可展示的服务端文本。
  }
  return rawMessage;
}

async function cancelMcpInput(request) {
  try {
    const result = await fetchJson(
      `/api/chat/mcp-input-requests/${encodeURIComponent(request.requestId)}/cancel`,
      { method: 'POST' },
    );
    mcpInputState.value = {
      ...mcpInputState.value,
      [request.requestId]: { ...request, status: result.status },
    };
    if (result.intentResponse) replaceMcpInputPromptWithAnswer(request, result.answer, {}, null, result.intentResponse);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '取消失败');
  }
}

function getMessageEvaluation(message) {
  if (!Array.isArray(message.parts)) return {};
  const donePart = [...message.parts]
    .reverse()
    .find((part) => part.type === 'data-done');
  return {
    qaRecordId: donePart?.data?.observability?.qaRecordId,
    feedbackRating: donePart?.data?.evaluation?.feedbackRating ?? null,
    feedbackComment: donePart?.data?.evaluation?.feedbackComment ?? null,
    reviewStatus: donePart?.data?.evaluation?.reviewStatus,
    pending: false,
  };
}

function hasCompletedAnswer(message) {
  return (
    message.role === 'assistant' &&
    Array.isArray(message.parts) &&
    message.parts.some((part) => part?.type === 'data-done')
  );
}

async function ensureActiveConversation(title = '新的知识问答') {
  if (activeConversation.value) return;

  await createConversation(title, {
    silent: true,
  });
}

async function ensureWritableConversation(title) {
  const conversation = activeConversation.value;
  if (!conversation) return null;
  try {
    await fetchJson(`/api/chat/sessions/${encodeURIComponent(conversation.id)}`);
    return conversation;
  } catch (err) {
    if (!isMissingChatSessionError(err)) throw err;

    conversations.value = conversations.value.filter(
      (item) => item.id !== conversation.id,
    );
    messages.value = [];
    messagesSessionId.value = '';
    await createConversation(title, {
      silent: true,
    });
    return activeConversation.value;
  }
}

function isMissingChatSessionError(error) {
  const message = error instanceof Error ? error.message : '';
  return /Chat session .+ not found|"statusCode":404/.test(message);
}

async function loadSessions() {
  const user = getCurrentUserContext();
  const payload = await fetchJson(
    `/api/chat/sessions?page=1&pageSize=50&userId=${encodeURIComponent(user.id)}`,
  );
  const activeSessionId = activeConversation.value?.id;
  const sessions = Array.isArray(payload.items) ? payload.items : [];
  conversations.value = sessions.map((session) => {
    return toConversation(session, String(session.id) === String(activeSessionId));
  });

  return conversations.value;
}

async function refreshChatLists() {
  await loadSessions();
}

async function refreshSidebarSessions() {
  try {
    await refreshChatLists();
    ElMessage.success('会话列表已刷新');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '会话列表刷新失败');
  }
}

async function initializeChatPage() {
  isConversationHistoryLoading.value = true;
  await loadSessions();

  if (!activeConversation.value && conversations.value.length) {
    await openConversation(conversations.value[0], { resumeOnLoad: true });
  } else {
    isConversationHistoryLoading.value = false;
  }
}

async function createChatSession(title) {
  const user = getCurrentUserContext();
  return fetchJson('/api/chat/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, userId: user.id }),
  });
}

const historyRequest = useLatestRequest();
const cursors = ref({});
const loadingEarlier = ref(false);
const hasEarlier = computed(() => Boolean(cursors.value[activeConversation.value?.id]));
function setCursor(id, rows) {
  cursors.value[id] = rows.length === 30 && rows[0]?.sequenceNo > 1 ? rows[0].sequenceNo : null;
}
async function loadEarlier() {
  const id = String(activeConversation.value?.id);
  if (loadingEarlier.value || !hasEarlier.value || isConversationHistoryLoading.value) return;
  const signal = historyRequest();
  loadingEarlier.value = true;
  try {
    const rows = await requestJson(`/api/chat/sessions/${id}/messages?limit=30&beforeSequence=${cursors.value[id]}`, { signal });
    if (signal.aborted || String(activeConversation.value?.id) !== id) return;
    const el = messageList.value;
    const height = el.scrollHeight;
    followAnswer.value = false;
    const combined = [...rows.map(toUiMessage), ...visibleMessages.value];
    if (messagesSessionId.value === id) messages.value = combined;
    else sessionMessageCache.value[id] = combined;
    setCursor(id, rows);
    await nextTick();
    if (!signal.aborted) el.scrollTop += el.scrollHeight - height;
  } catch (err) {
    if (!signal.aborted) ElMessage.error(err.message);
  } finally {
    if (!signal.aborted) loadingEarlier.value = false;
  }
}

async function openConversation(conversation, { resumeOnLoad = false } = {}) {
  const revision = ++conversationOpenRevision;
  const signal = historyRequest();
  loadingEarlier.value = false;
  followAnswer.value = true;
  isConversationHistoryLoading.value = true;
  clearContextCompressionStatus();
  const existing = conversations.value.find(
    (item) => item.id === conversation.id,
  );
  conversations.value.forEach((item) => {
    item.active = item.id === conversation.id;
  });

  if (!existing) {
    conversations.value.unshift({ ...conversation, active: true });
  }

  const sessionId = String(conversation.id);
  // 切回正在回答的会话时直接使用仍在增长的 useChat 消息，不能用数据库里
  // 尚未完成的快照覆盖它。
  if (sessionId === messagesSessionId.value) {
    mobileSidebarOpen.value = false;
    isConversationHistoryLoading.value = false;
    await nextTick();
    scrollToBottom();
    return;
  }

  let loadedMessages = [];
  try {
    const persistedMessages = await requestJson(
      `/api/chat/sessions/${conversation.id}/messages?limit=30`, { signal },
    );
    if (revision !== conversationOpenRevision) return;
    setCursor(sessionId, persistedMessages);
    loadedMessages = persistedMessages.map(toUiMessage);
    await restoreMcpInputRequests(conversation.id, signal);
    if (revision !== conversationOpenRevision) return;

    if (isAnswering.value) {
      sessionMessageCache.value = {
        ...sessionMessageCache.value,
        [sessionId]: loadedMessages,
      };
    } else {
      // messages 的同步 watcher 会立即执行，必须先解除上一轮的打字动画绑定。
      stopAnswerDeliveryRecovery();
      clearError();
      stopTypewriter();
      activeAnswerUserMessageId = null;
      activeTypewriterSessionId = '';
      activeTypewriterMessageId = '';
      typewriterContent.value = {};
      messagesSessionId.value = sessionId;
      messages.value = loadedMessages;
    }
    mobileSidebarOpen.value = false;
    isConversationHistoryLoading.value = false;
    await nextTick();
    scrollToBottom();
  } catch (err) {
    if (signal.aborted) return;
    if (revision === conversationOpenRevision && isMissingChatSessionError(err)) {
      conversations.value = conversations.value.filter(
        (item) => item.id !== String(conversation.id),
      );
      messages.value = [];
      messagesSessionId.value = '';
      const replacement = conversations.value[0];
      if (replacement) {
        await openConversation(replacement);
      } else {
        isConversationHistoryLoading.value = false;
      }
      return;
    }
    if (revision === conversationOpenRevision) {
      isConversationHistoryLoading.value = false;
    }
    throw err;
  }

  // 手动切换只读历史。初始化时只恢复末尾尚无回答的用户消息。
  const last = loadedMessages.at(-1);
  if (
    resumeOnLoad && revision === conversationOpenRevision &&
    last?.role === 'user' && last.pending && !isAnswering.value &&
    !hasPendingMcpInputRequest(last.id)
  ) {
    await resumePendingQuestion(last, sessionId);
  }
}

async function restoreMcpInputRequests(sessionId, signal) {
  const requests = await fetchJson(
    `/api/chat/mcp-input-requests?sessionId=${encodeURIComponent(sessionId)}`, { signal },
  ).catch(() => []);
  if (signal?.aborted) return;
  for (const request of requests) {
    registerMcpInputRequest(request);
    if (request.sourceMessageId) {
      mcpAnswerUserMessageIds.set(
        request.sourceMessageId,
        request.sourceMessageId,
      );
    }
    bindMcpInputRequest(request);
  }
}

async function resumePendingQuestion(pendingQuestion, sessionId) {
  if (recoveringPendingQuestion.value || !pendingQuestion?.pendingQuestionId) {
    return;
  }
  recoveringPendingQuestion.value = true;
  // sendMessage 会追加一条新的前端临时消息；移除历史 pending 展示，
  // 保持界面中只显示一条用户问题，持久化仍使用原 pendingQuestionId。
  messages.value = messages.value.filter(
    (message) => message.id !== pendingQuestion.id,
  );
  const restoredScope = ['knowledge', 'code', 'auto'].includes(
    pendingQuestion.knowledgeScope,
  )
    ? pendingQuestion.knowledgeScope
    : 'knowledge';
  knowledgeScope.value = restoredScope;
  queueAutoAdvance.value = true;
  try {
    await runQuestionQueue({
      text: pendingQuestion.content,
      knowledgeScope: restoredScope,
      pendingQuestionId: pendingQuestion.pendingQuestionId,
      fromQueue: false,
    }, { waitForInitialization: false });
  } catch {
    // runQuestionQueue 已负责展示错误并暂停队列，这里仅避免恢复流程阻断页面加载。
  } finally {
    recoveringPendingQuestion.value = false;
    const runId = activeQuestionRunId;
    // 处理刷新与旧请求完成之间的竞态：如果旧请求刚好已完成，重新拉取
    // 持久化消息，确保页面不会停留在只有用户问题的旧快照上。
    try {
      const latestMessages = await fetchJson(
        `/api/chat/sessions/${sessionId}/messages?limit=30`,
      );
      if (messagesSessionId.value === sessionId && runId === activeQuestionRunId) {
        setCursor(sessionId, latestMessages);
        messages.value = latestMessages.map(toUiMessage);
        await nextTick();
        scrollToBottom();
      }
    } catch {
      // 恢复失败时保留当前流式消息，避免二次网络错误覆盖用户可见内容。
    }
  }
}

async function deleteConversation(conversation) {
  try {
    await ElMessageBox.confirm(
      `确定删除会话「${conversation.title}」吗？删除后将不会在会话列表中展示。`,
      '删除会话',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    );
  } catch {
    return;
  }

  try {
    const wasActive = activeConversation.value?.id === conversation.id;
    await fetchJson(`/api/chat/sessions/${conversation.id}`, {
      method: 'DELETE',
    });
    conversations.value = conversations.value.filter(
      (item) => item.id !== conversation.id,
    );

    if (wasActive) {
      clearContextCompressionStatus();
      messages.value = [];
      clearError();

      if (conversations.value.length) {
        await openConversation(conversations.value[0]);
      } else {
        isConversationHistoryLoading.value = false;
      }
    }

    ElMessage.success('会话已删除');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '删除会话失败');
  }
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    throw new Error((await response.text()) || '请求失败');
  }
  return response.json();
}

function toConversation(session, active = false) {
  return {
    id: String(session.id),
    title: session.title || '新的知识问答',
    active,
  };
}

function toUiMessage(message) {
  const parts = [{ type: 'text', text: message.content }];

  if (message.role === 'assistant') {
    for (const card of message.metadata?.apps ?? []) {
      parts.push({ type: 'data-mcp-app', data: card });
    }
    parts.push({
      type: 'data-done',
      id: 'done',
      data: {
        observability: {
          traceId: message.metadata?.langfuseTraceId,
          qaRecordId: message.metadata?.qaRecordId,
        },
        evaluation: {
          feedbackRating: message.metadata?.feedbackRating ?? null,
          feedbackComment: message.metadata?.feedbackComment ?? null,
          reviewStatus: message.metadata?.reviewStatus,
        },
        multiIntent: message.metadata?.multiIntent ?? null,
        code: message.metadata?.code ?? null,
        retrieval: { agent: message.retrieval?.agent ?? null },
        durationMs: message.metadata?.durationMs ?? undefined,
      },
    });
  }

  return {
    id: message.id,
    role: message.role,
    parts,
    historical: true,
    createdAt: message.createdAt,
    content: message.content,
    pending: message.metadata?.pending === true,
    pendingQuestionId:
      message.metadata?.pending === true ? message.id : undefined,
    knowledgeScope:
      typeof message.metadata?.knowledgeScope === 'string'
        ? message.metadata.knowledgeScope
        : undefined,
  };
}

function getMessageCreatedAt(message, index) {
  return (
    message.createdAt ??
    message.metadata?.createdAt ??
    messageTimeCache.value[getMessageTimeKey(message, index)]
  );
}

function getMessageTimeKey(message, index) {
  return message.id || `${message.role}-${index}`;
}

function getConversationTitleKey(id) {
  return String(id);
}

function updateConversationTitleOverflow(id, element) {
  if (!element) return;
  const key = getConversationTitleKey(id);
  const isOverflowing = element.scrollWidth > element.clientWidth + 1;
  const wasOverflowing = overflowingConversationTitleIds.value.has(key);
  if (isOverflowing === wasOverflowing) return;

  const nextIds = new Set(overflowingConversationTitleIds.value);
  if (isOverflowing) nextIds.add(key);
  else nextIds.delete(key);
  overflowingConversationTitleIds.value = nextIds;
}

function setConversationTitleElement(id, element) {
  const key = getConversationTitleKey(id);
  const previousElement = conversationTitleElements.get(key);
  if (previousElement && previousElement !== element) {
    conversationTitleResizeObserver?.unobserve(previousElement);
  }

  if (!element) {
    conversationTitleElements.delete(key);
    return;
  }

  conversationTitleElements.set(key, element);
  conversationTitleElementIds.set(element, key);
  conversationTitleResizeObserver?.observe(element);
  updateConversationTitleOverflow(key, element);
}

function refreshConversationTitleOverflow() {
  const currentIds = new Set(
    conversations.value.map((item) => getConversationTitleKey(item.id)),
  );
  for (const [key, element] of conversationTitleElements) {
    if (!currentIds.has(key)) {
      conversationTitleResizeObserver?.unobserve(element);
      conversationTitleElements.delete(key);
      continue;
    }
    updateConversationTitleOverflow(key, element);
  }
}

function isConversationTitleOverflowing(id) {
  return overflowingConversationTitleIds.value.has(getConversationTitleKey(id));
}

function rememberMessageTimes(messageList) {
  let changed = false;
  const nextCache = { ...messageTimeCache.value };

  messageList.forEach((message, index) => {
    const key = getMessageTimeKey(message, index);
    if (
      !key ||
      nextCache[key] ||
      message.createdAt ||
      message.metadata?.createdAt
    )
      return;
    nextCache[key] = new Date().toISOString();
    changed = true;
  });

  if (changed) {
    messageTimeCache.value = nextCache;
  }
}

function parseDisplayDate(value) {
  if (!value) return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }

  const text = String(value).trim();
  if (!text) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text)
    ? text.replace(' ', 'T')
    : text;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatMessageTime(value) {
  const date = parseDisplayDate(value);
  if (!date) return '';
  const parts = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
}

watch(
  messages,
  async (messageList) => {
    rememberMessageTimes(messageList);

    await nextTick();
    scrollToBottom();
  },
  { deep: true },
);

watch(
  messages,
  (messageList) => syncCurrentAnswerTypewriter(messageList),
  { deep: true, flush: 'sync' },
);

watch(
  () => conversations.value.map((item) => `${item.id}:${item.title}`).join('\u0000'),
  async () => {
    await nextTick();
    refreshConversationTitleOverflow();
  },
);

onMounted(() => {
  fetchJson('/api/skills').then((rows) => { skills.value = Array.isArray(rows) ? rows.filter((item) => item.status === 'published') : []; }).catch(() => { skills.value = []; });
  if (typeof ResizeObserver !== 'undefined') {
    conversationTitleResizeObserver = new ResizeObserver((entries) => {
      entries.forEach((entry) => {
        const id = conversationTitleElementIds.get(entry.target);
        if (id !== undefined) updateConversationTitleOverflow(id, entry.target);
      });
    });
    conversationTitleElements.forEach((element) => {
      conversationTitleResizeObserver.observe(element);
    });
  }
  chatInitializationPromise = initializeChatPage().catch((err) => {
    ElMessage.error(err instanceof Error ? err.message : '问答页面初始化失败');
  });
});

onBeforeUnmount(() => {
  if (scrollFrame != null) cancelAnimationFrame(scrollFrame);
  stopTypewriter();
  stopMcpInputRecovery();
  stopAnswerDeliveryRecovery();
  conversationTitleResizeObserver?.disconnect();
  conversationTitleResizeObserver = null;
  conversationTitleElements.clear();
});
</script>

<template>
  <el-container class="app-shell">
    <AppHeader active="ai" />

    <el-container class="workspace">
      <button
        v-if="mobileSidebarOpen"
        type="button"
        class="mobile-sidebar-backdrop"
        aria-label="关闭会话列表"
        @click="mobileSidebarOpen = false"
      />
      <el-aside
        class="codex-sidebar"
        :class="{ 'mobile-open': mobileSidebarOpen }"
        width="292px"
      >
        <div class="sidebar-top">
          <div class="sidebar-brand">
            <strong>智能AI问答</strong>
          </div>
          <el-popover
            v-model:visible="sidebarSettingsVisible"
            placement="bottom-end"
            trigger="click"
            :width="236"
            popper-class="sidebar-settings-popper"
          >
            <template #reference>
              <el-button
                text
                circle
                class="icon-button compact"
                title="侧栏设置"
                aria-label="侧栏设置"
              >
                <el-icon :size="18"><Operation /></el-icon>
              </el-button>
            </template>

            <div class="sidebar-settings">
              <strong>快捷操作</strong>
              <el-button
                class="sidebar-refresh-button"
                text
                @click="refreshSidebarSessions"
              >
                <el-icon><Refresh /></el-icon>
                刷新会话列表
              </el-button>
              <el-button class="sidebar-refresh-button" text @click="openModelConfig">
                <el-icon><Setting /></el-icon>
                模型配置
              </el-button>
            </div>
          </el-popover>
        </div>

        <el-button class="new-chat" @click="() => createConversation()">
          <el-icon><Plus /></el-icon>
          <span>新建会话</span>
        </el-button>

        <div class="sidebar-section-head">
          <span>会话列表</span>
        </div>

        <el-scrollbar class="conversation-list">
          <div v-if="!conversations.length" class="conversation-empty">
            <MessagesSquare :size="28" :stroke-width="1.5" aria-hidden="true" />
            暂无会话
          </div>
          <div
            v-for="item in conversations"
            :key="item.id"
            role="button"
            tabindex="0"
            class="conversation-item"
            :class="{ active: item.active }"
            @click="openConversation(item)"
            @keydown.enter.prevent="openConversation(item)"
            @keydown.space.prevent="openConversation(item)"
          >
            <div class="conversation-main">
              <el-tooltip
                :content="item.title"
                :disabled="!isConversationTitleOverflowing(item.id)"
                placement="right"
                :show-after="0"
                :hide-after="0"
              >
                <strong :ref="(element) => setConversationTitleElement(item.id, element)">{{ item.title }}</strong>
              </el-tooltip>
            </div>
            <div class="conversation-meta">
              <button
                type="button"
                class="conversation-delete"
                aria-label="删除会话"
                title="删除会话"
                @click.stop="deleteConversation(item)"
              >
                <el-icon :size="15"><Delete /></el-icon>
              </button>
            </div>
          </div>
        </el-scrollbar>
      </el-aside>

      <el-main class="chat-panel" :class="{ 'is-new-chat': isNewChat }">
        <div class="chat-header">
          <div class="chat-header-title">
            <el-button
              text
              circle
              class="mobile-sidebar-toggle"
              title="打开会话列表"
              aria-label="打开会话列表"
              @click="mobileSidebarOpen = true"
            >
              <el-icon><Menu /></el-icon>
            </el-button>
            <div class="chat-title-copy">
              <h2>{{ activeTitle }}</h2>
            </div>
          </div>
        </div>

        <div ref="messageList" class="messages" @scroll.passive="onMessageScroll">
          <button v-if="displayMessages.length && hasEarlier" class="chat-jump" :disabled="loadingEarlier" @click="loadEarlier">
            {{ loadingEarlier ? '加载中…' : '加载更早的消息' }}
          </button>
          <div
            v-for="(message, index) in displayMessages"
            :key="message.id || `${message.role}-${index}`"
            class="message-row"
            :style="message.historical ? { contentVisibility: 'auto', containIntrinsicSize: 'auto 140px' } : undefined"
            :class="[message.role, { 'is-completed': message.isCompleted }]"
          >
            <el-avatar
              v-if="message.role === 'assistant'"
              class="assistant-avatar"
              :src="assistantAvatarUrl"
              fit="cover"
              alt="AI 助手"
            >
              <!-- 远程头像加载失败时保留文字兜底，确保消息仍有明确身份标识。 -->
              AI
            </el-avatar>

            <div class="message-stack">
              <div class="bubble" :class="{ 'is-typing': message.isTyping }">
                <template v-if="message.content || !message.mcpInputRequests.length">
                  <AnswerText
                    :text="message.content || (message.isLiveAnswer && !message.hasAnswerText ? waitingAnswerMessage : '')"
                    :progress="message.progress"
                  />
                </template>

                <McpAppCard
                  v-for="card in message.apps"
                  :key="card.ticket"
                  :card="card"
                  :lazy="message.historical"
                  @compose="insertCardText"
                />
                <McpInputRequestCard
                  v-for="request in message.mcpInputRequests"
                  :key="request.requestId"
                  :request="request"
                  @update-field="(name, value) => updateMcpInputValue(request.requestId, name, value)"
                  @confirm="confirmMcpInput(request)"
                  @cancel="cancelMcpInput(request)"
                />

                <section v-if="message.code" class="code-analysis-card">
                  <div class="code-analysis-heading">
                    <span><Code2 :size="17" /> 代码证据列表</span>
                    <small>
                      只读静态分析
                      <template v-if="message.code.sourceRevision"> · 版本 {{ message.code.sourceRevision }}</template>
                    </small>
                  </div>
                  <div class="code-evidence-list">
                    <button
                      v-for="(citation, citationIndex) in message.code.citations"
                      :key="citation.id"
                      type="button"
                      class="code-evidence-item"
                      @click="openCodeCitation(citation)"
                    >
                      <strong>[C{{ citationIndex + 1 }}] {{ citation.qualifiedName }}</strong>
                      <span>{{ citation.relativePath }}:{{ citation.startLine }}-{{ citation.endLine }}</span>
                    </button>
                  </div>
                  <details
                    v-if="message.code.diagnostics"
                    class="code-retrieval-diagnostics"
                  >
                    <summary>查看检索诊断</summary>
                    <p>
                      已扫描 {{ message.code.diagnostics.scannedSymbols }} 个代码符号，
                      命中 {{ message.code.diagnostics.matchedSymbols }} 个，
                      返回 {{ message.code.diagnostics.returnedSymbols }} 条证据。
                    </p>
                    <p v-if="message.code.diagnostics.terms?.length">
                      <strong>检索词：</strong>{{ message.code.diagnostics.terms.join('、') }}
                    </p>
                    <p v-if="message.code.diagnostics.matchedPaths?.length">
                      <strong>命中文件：</strong>{{ message.code.diagnostics.matchedPaths.join('；') }}
                    </p>
                  </details>
                </section>
              </div>
              <IntentTaskDetails v-if="message.role === 'assistant'" :summary="message.multiIntent" :events="message.intentEvents" />
              <div v-if="message.mcpCalls.length" class="mcp-call-list">
                <McpCallDetails
                  v-for="call in message.mcpCalls"
                  :key="call.id"
                  :call="call"
                />
              </div>
              <div
                v-if="
                  message.role === 'assistant' &&
                  message.isLiveAnswer &&
                  !message.hasAnswerText &&
                  contextCompressionMessage
                "
                class="context-compression-status"
                role="status"
                aria-live="polite"
              >
                <span class="context-compression-icon" aria-hidden="true">
                  <LoaderCircle
                    :size="15"
                    :stroke-width="1.9"
                    class="context-compression-spinner"
                  />
                </span>
                <span class="context-compression-copy">
                  <strong>{{ contextCompressionMessage || '正在压缩上下文' }}</strong>
                  <small>正在整理历史对话，保留关键信息后继续回答</small>
                </span>
                <span class="context-compression-dots" aria-hidden="true">
                  <i></i>
                  <i></i>
                  <i></i>
                </span>
              </div>
              <div
                v-if="
                  message.role === 'assistant' &&
                  message.isLiveAnswer &&
                  !message.hasAnswerText &&
                  !message.mcpInputRequests.length
                "
                class="processing-elapsed-status"
                role="status"
                aria-live="polite"
              >
                <LoaderCircle
                  :size="15"
                  :stroke-width="1.9"
                  class="processing-elapsed-spinner"
                  aria-hidden="true"
                />
                <span>
                  {{ processingStageMessage }} · 已处理 {{ waitingSeconds }}s
                </span>
              </div>
              <div
                v-if="
                  message.role === 'assistant' &&
                  message.isCompleted &&
                  message.evaluation?.qaRecordId
                "
                class="answer-feedback"
                aria-label="回答反馈"
              >
                <el-button
                  text
                  circle
                  size="small"
                  class="feedback-positive"
                  :class="{ active: message.evaluation.feedbackRating === 1 }"
                  :disabled="message.evaluation.pending"
                  :title="
                    message.evaluation.feedbackRating === 1
                      ? '取消点赞'
                      : '回答有帮助'
                  "
                  :aria-label="
                    message.evaluation.feedbackRating === 1
                      ? '取消点赞'
                      : '回答有帮助'
                  "
                  :aria-pressed="message.evaluation.feedbackRating === 1"
                  @click="submitFeedback(message, 1)"
                >
                  <ThumbsUp
                    :key="message.feedbackAnimation?.key || 'feedback-thumb'"
                    class="feedback-thumb"
                    :class="{
                      'is-like-pop':
                        message.feedbackAnimation?.type === 'liked',
                      'is-unlike-settle':
                        message.feedbackAnimation?.type === 'unliked',
                    }"
                    :size="16"
                    :stroke-width="1.9"
                  />
                  <span
                    v-if="message.feedbackAnimation"
                    :key="message.feedbackAnimation.key"
                    class="feedback-star-effect"
                    :class="`is-${message.feedbackAnimation.type}`"
                    aria-hidden="true"
                  >
                    <Star
                      v-for="(particle, particleIndex) in likeStarParticles"
                      :key="particleIndex"
                      class="feedback-star"
                      :size="particle.size"
                      :stroke-width="1.7"
                      :style="{
                        '--star-x': `${particle.x}px`,
                        '--star-y': `${particle.y}px`,
                        '--star-delay': `${particle.delay}ms`,
                        '--star-rotate': `${particle.rotate}deg`,
                      }"
                    />
                  </span>
                </el-button>
                <el-button
                  text
                  circle
                  size="small"
                  class="feedback-negative"
                  :class="{ active: message.evaluation.feedbackRating === -1 }"
                  :disabled="message.evaluation.pending"
                  :title="
                    message.evaluation.feedbackRating === -1
                      ? '取消点踩'
                      : '回答需要改进'
                  "
                  :aria-label="
                    message.evaluation.feedbackRating === -1
                      ? '取消点踩'
                      : '回答需要改进'
                  "
                  :aria-pressed="message.evaluation.feedbackRating === -1"
                  @click="submitFeedback(message, -1)"
                >
                  <ThumbsDown :size="16" :stroke-width="1.9" />
                </el-button>
              </div>
              <div class="message-turn-meta">
                <time>{{ message.time }}</time>
              </div>
            </div>

            <el-avatar v-if="message.role === 'user'" class="avatar user">
              <el-icon><User /></el-icon>
            </el-avatar>
          </div>
        </div>

        <div class="composer-region">
          <div v-if="isNewChat" class="chat-welcome">
            <svg width="68" height="60" viewBox="0 0 68 60" aria-hidden="true">
              <defs>
                <linearGradient id="welcome-blue" x1="0" y1="0" x2="1" y2="1">
                  <stop stop-color="#579eff" />
                  <stop offset="1" stop-color="#2259dd" />
                </linearGradient>
              </defs>
              <rect x="8" y="10" width="42" height="34" rx="11" fill="#96dfec" transform="rotate(-14 29 27)" />
              <path fill="url(#welcome-blue)" d="M26 16h21q11 0 11 11v11q0 11-11 11H34l-11 7v-7q-8-2-8-11V27q0-11 11-11Z" />
              <path fill="white" d="M36 21Q38 31 48 33Q38 35 36 45Q34 35 24 33Q34 31 36 21Z" />
              <path fill="#4388f8" d="M57 0Q58 8 66 9Q58 10 57 18Q56 10 48 9Q56 8 57 0Z" />
            </svg>
            <h2>今天想了解什么？</h2>
          </div>
          <button v-if="displayMessages.length && !followAnswer" class="chat-jump jump-latest" @click="jumpToLatest">↓ 回到最新消息</button>
          <el-alert
            v-if="errorMessage"
            class="stream-error"
            type="error"
            :title="errorMessage"
            show-icon
            :closable="false"
          />

          <section
            v-if="questionQueue.length"
            class="question-queue"
            aria-label="待回答问题队列"
          >
            <div class="question-queue-head">
              <div class="question-queue-title">
                <span>待回答问题</span>
                <el-tag size="small" type="info">{{ questionQueue.length }}</el-tag>
              </div>
              <span>
                {{
                  queueRunnerActive || isAnswering
                    ? '当前回答完成后，将按顺序自动处理'
                    : '队列已暂停，发送问题后继续处理'
                }}
              </span>
            </div>
            <div class="question-queue-list">
              <div
                v-for="(item, index) in questionQueue"
                :key="item.id"
                class="question-queue-item"
              >
                <span class="question-queue-index">{{ index + 1 }}</span>
                <template v-if="editingQueueId === item.id">
                  <el-input
                    v-model="editingQueueText"
                    class="question-queue-edit-input"
                    size="small"
                    maxlength="2000"
                    show-word-limit
                    autofocus
                    @keydown.enter.stop.prevent="confirmEditQueuedQuestion(index)"
                    @keydown.esc.stop.prevent="cancelEditQueuedQuestion"
                  />
                </template>
                <el-tooltip
                  v-else
                  class="question-queue-tooltip"
                  :content="item.text"
                  placement="top"
                  :disabled="item.text.length <= 24"
                  :show-after="250"
                >
                  <span class="question-queue-text">{{ item.text }}</span>
                </el-tooltip>
                <el-tag size="small" effect="plain">
                  {{ item.knowledgeScope === 'code' ? '代码库' : '文档' }}
                </el-tag>
                <div class="question-queue-actions">
                  <template v-if="editingQueueId === item.id">
                    <el-button
                      text
                      circle
                      size="small"
                      class="question-queue-confirm"
                      title="确认调整并立即回答"
                      aria-label="确认调整并立即回答"
                      @click="confirmEditQueuedQuestion(index)"
                    >
                      <el-icon><Check /></el-icon>
                    </el-button>
                    <el-button
                      text
                      circle
                      size="small"
                      title="取消调整"
                      aria-label="取消调整"
                      @click="cancelEditQueuedQuestion"
                    >
                      <el-icon><Close /></el-icon>
                    </el-button>
                  </template>
                  <el-button
                    v-else
                    text
                    circle
                    size="small"
                    class="question-queue-adjust"
                    title="调整方向"
                    aria-label="调整方向"
                    @click="startEditQueuedQuestion(item)"
                  >
                    <el-icon><EditPen /></el-icon>
                  </el-button>
                  <el-button
                    v-if="editingQueueId !== item.id"
                    text
                    circle
                    size="small"
                    :disabled="index === 0"
                    title="上移"
                    aria-label="上移问题"
                    @click="moveQueuedQuestion(index, -1)"
                  >
                    <el-icon><ArrowUp /></el-icon>
                  </el-button>
                  <el-button
                    v-if="editingQueueId !== item.id"
                    text
                    circle
                    size="small"
                    :disabled="index === questionQueue.length - 1"
                    title="下移"
                    aria-label="下移问题"
                    @click="moveQueuedQuestion(index, 1)"
                  >
                    <el-icon><ArrowDown /></el-icon>
                  </el-button>
                  <el-button
                    v-if="editingQueueId !== item.id"
                    text
                    circle
                    size="small"
                    class="question-queue-remove"
                    title="删除"
                    aria-label="删除待回答问题"
                    @click="removeQueuedQuestion(index)"
                  >
                    <el-icon><Delete /></el-icon>
                  </el-button>
                </div>
              </div>
            </div>
          </section>

          <div class="composer">
            <el-input
              ref="composerInput"
              v-model="draft"
              class="composer-input"
              type="textarea"
              :maxlength="2000"
              :autosize="{ minRows: 1, maxRows: 3 }"
              resize="none"
              :placeholder="
                isAnswering
                  ? '继续输入问题，回车加入待回答队列'
                  : '请输入问题，Shift + Enter 换行'
              "
              @keydown.enter.exact.prevent="sendQuestion"
            />
            <div class="composer-footer">
              <div class="composer-context-controls">
                <div class="knowledge-scope-control">
                  <span class="knowledge-scope-label">知识范围</span>
                  <el-radio-group
                    v-model="knowledgeScope"
                    class="knowledge-scope-switch"
                    size="small"
                    aria-label="选择问答查询来源"
                  >
                    <el-radio-button value="knowledge">文档</el-radio-button>
                    <el-radio-button value="code">代码</el-radio-button>
                  </el-radio-group>
                  <el-tooltip placement="top" :show-after="250">
                    <template #content>
                      <strong>文档</strong>：查询制度、流程、产品说明等已上传资料。<br />
                      <strong>代码</strong>：只读分析已导入项目；不可用时回退已同步索引。
                    </template>
                    <el-icon class="knowledge-scope-help"><QuestionFilled /></el-icon>
                  </el-tooltip>
                </div>
                <div v-if="knowledgeScope === 'knowledge'" class="skill-context-control">
                  <span class="skill-context-label">Skill</span>
                  <el-select v-model="selectedSkillId" clearable size="small" placeholder="不使用 Skill" class="skill-selector" aria-label="选择问答 Skill">
                    <el-option v-for="skill in skills" :key="skill.id" :label="skill.name" :value="skill.id" />
                  </el-select>
                </div>
              </div>
              <span class="composer-length">{{ draft.length }} / 2000</span>
              <div class="composer-actions">
                <el-button class="attach" aria-label="上传附件">
                  <el-icon><Paperclip /></el-icon>
                </el-button>
                <el-button
                  v-if="isAnswering"
                  type="primary"
                  class="stop-answer"
                  :loading="stoppingAnswer"
                  @click.stop="stopAnswer"
                >
                  <el-icon><Close /></el-icon>
                  <span>{{ stoppingAnswer ? '停止中' : '停止' }}</span>
                </el-button>
                <el-button
                  v-else
                  type="primary"
                  class="send"
                  @click="sendQuestion"
                >
                  <el-icon><Promotion /></el-icon>
                  <span>发送</span>
                </el-button>
              </div>
            </div>
          </div>
          <div v-if="isNewChat" class="chat-examples" :class="{ 'has-draft': draft }">
            <button
              v-for="item in suggestions"
              :key="item.label"
              type="button"
              :title="item.text"
              @click="useSuggestion(item.text)"
            >
              <component :is="item.icon" :size="16" aria-hidden="true" />
              {{ item.label }}
            </button>
          </div>
        </div>
      </el-main>
    </el-container>

    <el-drawer
      v-model="codeDrawerVisible"
      size="52%"
      direction="rtl"
      class="citation-drawer code-drawer"
    >
      <template #header>
        <div class="viewer-title">
          <strong>{{ activeCodeCitation?.qualifiedName || '代码证据' }}</strong>
          <span>{{ activeCodeCitation?.relativePath }}:{{ activeCodeCitation?.startLine }}-{{ activeCodeCitation?.endLine }}</span>
        </div>
      </template>
      <div v-if="activeCodeCitation" class="code-viewer-shell">
        <div class="code-viewer-meta">
          <el-tag size="small">{{ activeCodeCitation.language }}</el-tag>
          <el-tag size="small" type="info">{{ activeCodeCitation.symbolKind }}</el-tag>
          <span>{{ activeCodeCitation.signature }}</span>
        </div>
        <pre class="code-source"><code>{{ activeCodeCitation.content }}</code></pre>
      </div>
      <el-empty v-else description="请选择一条代码证据" />
    </el-drawer>

    <el-dialog v-model="modelConfigVisible" class="model-config-dialog" width="min(94vw, 920px)" destroy-on-close>
      <template #header>
        <div class="model-config-heading">
          <span class="model-config-heading-icon"><el-icon><Setting /></el-icon></span>
          <div>
            <strong>模型配置</strong>
            <span>集中管理问答、检索、内容处理和代码分析所使用的模型</span>
          </div>
        </div>
      </template>

      <section class="model-config-overview">
        <div>
          <strong>{{ enabledModelCount }} / {{ modelConfigs.length }}</strong>
          <span>已启用能力</span>
        </div>
        <p><el-icon><Check /></el-icon> API Key 仅在后端加密保存，页面不会回显密钥明文。</p>
      </section>

      <el-alert v-if="modelConfigLoadError" class="model-config-error" type="error" :closable="false" show-icon :title="modelConfigLoadError" />
      <div v-loading="modelConfigLoading" class="model-config-list">
        <article v-for="item in modelConfigs" :key="item.purpose" class="qa-model-card" :class="{ 'is-enabled': item.enabled }">
          <header class="qa-model-title">
            <div class="qa-model-title-copy">
              <span class="qa-model-purpose">{{ modelPurposeMeta[item.purpose]?.group || '模型能力' }}</span>
              <strong>{{ modelPurposeLabels[item.purpose] || item.purpose }}</strong>
              <p>{{ modelPurposeMeta[item.purpose]?.description }}</p>
            </div>
            <div class="qa-model-state">
              <el-tag size="small" :type="item.enabled ? 'success' : 'info'" effect="plain">{{ item.enabled ? '已启用' : '未启用' }}</el-tag>
              <el-switch v-model="item.enabled" :aria-label="`${modelPurposeLabels[item.purpose]}启用状态`" />
            </div>
          </header>

          <el-alert v-if="item.purpose === 'rerank'" class="rerank-config-alert" type="info" :closable="false" show-icon title="推荐使用阿里云百炼 qwen3-rerank；调用失败时系统会自动使用 RRF 排序。" />

          <el-form label-position="top" class="qa-model-form">
            <el-form-item label="服务商协议">
              <el-select v-model="item.provider" placeholder="请选择服务商协议">
                <el-option label="OpenAI 兼容协议" value="openai-compatible" />
                <el-option label="OpenAI" value="openai" />
              </el-select>
            </el-form-item>
            <el-form-item label="Base URL">
              <el-input v-model="item.baseUrl" :placeholder="modelBaseUrlPlaceholder(item)" />
            </el-form-item>
            <el-form-item label="模型名称">
              <el-input v-model="item.model" :placeholder="modelNamePlaceholder(item)" />
            </el-form-item>
            <el-form-item label="API Key">
              <el-input v-model="item.apiKey" type="password" show-password :placeholder="item.apiKeyConfigured ? '已配置，留空表示继续使用' : '请输入 API Key'" />
            </el-form-item>
          </el-form>

          <footer class="qa-model-footer">
            <div class="qa-model-saved-state">
              <span :class="{ configured: item.apiKeyConfigured }"></span>
              {{ item.apiKeyConfigured ? '密钥已配置' : '密钥未配置' }} · {{ formatModelUpdatedAt(item.updatedAt) }}
            </div>
            <el-button type="primary" :loading="modelConfigSavingPurpose === item.purpose" :disabled="Boolean(modelConfigSavingPurpose && modelConfigSavingPurpose !== item.purpose)" @click="saveModelConfig(item)">保存配置</el-button>
          </footer>
        </article>
      </div>
    </el-dialog>

  </el-container>
</template>

<style scoped>
.messages { overflow-anchor: none; }
.composer-region { position: relative; }
.chat-jump { display: block; margin: 8px auto; border-radius: 18px; border: 1px solid var(--el-border-color); padding: 6px 14px; color: var(--el-color-primary); background: white; cursor: pointer; }
.jump-latest { position: absolute; z-index: 3; bottom: 100%; left: 50%; transform: translateX(-50%); box-shadow: 0 3px 12px #1e3a5f14; }
.model-config-entry { margin: 12px 16px 16px; padding: 12px 14px; border: 1px solid rgba(148,163,184,.22); border-radius: 12px; background: rgba(255,255,255,.06); color: #d8e5f6; display: grid; grid-template-columns: auto 1fr; gap: 2px 8px; text-align: left; cursor: pointer; }
.model-config-entry:hover { background: rgba(59,130,246,.18); }
.model-config-entry small { grid-column: 2; color: #91a4bf; font-size: 11px; }
:deep(.model-config-dialog) { overflow:hidden; border:1px solid #dfe7f1; box-shadow:0 24px 72px rgba(31, 50, 81, .2); }
:deep(.model-config-dialog .el-dialog__header) { margin-right:0; padding:20px 24px 17px; border-bottom:1px solid #e8edf4; }
:deep(.model-config-dialog .el-dialog__body) { max-height:min(72vh, 760px); overflow:auto; padding:18px 24px 24px; background:#f7f9fc; }
.model-config-heading { display:flex; align-items:center; gap:12px; }
.model-config-heading-icon { display:grid; place-items:center; width:36px; height:36px; color:#2478ff; background:#eaf3ff; border:1px solid #d6e7ff; border-radius:8px; }
.model-config-heading > div { display:grid; gap:3px; }
.model-config-heading strong { color:#1d2939; font-size:17px; }
.model-config-heading > div > span { color:#7a8799; font-size:12px; }
.model-config-overview { display:flex; align-items:center; justify-content:space-between; gap:20px; margin-bottom:14px; padding:12px 14px; color:#667085; background:#fff; border:1px solid #e5eaf2; border-radius:8px; }
.model-config-overview > div { display:flex; align-items:baseline; gap:8px; white-space:nowrap; }
.model-config-overview strong { color:#1769d2; font-size:20px; font-variant-numeric:tabular-nums; }
.model-config-overview span,.model-config-overview p { font-size:12px; }
.model-config-overview p { display:flex; align-items:center; gap:6px; margin:0; }
.model-config-overview p .el-icon { color:#2e9b67; }
.model-config-error { margin-bottom:12px; }
.model-config-list { min-height:120px; }
.qa-model-card { margin-bottom:12px; padding:17px 18px 15px; border:1px solid #e2e8f0; border-left:3px solid #cbd5e1; border-radius:8px; background:#fff; box-shadow:0 4px 14px rgba(31,49,79,.045); transition:border-color .18s ease, box-shadow .18s ease; }
.qa-model-card:last-child { margin-bottom:0; }
.qa-model-card.is-enabled { border-left-color:#409eff; }
.qa-model-card:hover { border-color:#cfdaea; border-left-color:#409eff; box-shadow:0 8px 22px rgba(31,49,79,.075); }
.qa-model-title { display:flex; align-items:flex-start; justify-content:space-between; gap:18px; margin-bottom:14px; }
.qa-model-title-copy { min-width:0; }
.qa-model-title-copy strong { display:block; margin-top:3px; color:#253247; font-size:15px; }
.qa-model-title-copy p { margin:5px 0 0; color:#7a8799; font-size:12px; line-height:1.55; }
.qa-model-purpose { color:#4d86d8; font-size:10px; font-weight:700; letter-spacing:.08em; }
.qa-model-state { display:flex; flex:0 0 auto; align-items:center; gap:10px; }
.rerank-config-alert { margin-bottom:14px; }
.qa-model-form { display:grid; grid-template-columns:1fr 1.45fr 1fr 1.25fr; gap:0 12px; }
.qa-model-form :deep(.el-form-item) { margin-bottom:14px; }
.qa-model-form :deep(.el-form-item__label) { padding-bottom:6px; color:#5b6678; font-size:12px; font-weight:600; }
.qa-model-form :deep(.el-select) { width:100%; }
.qa-model-footer { display:flex; align-items:center; justify-content:space-between; gap:16px; padding-top:13px; border-top:1px solid #edf1f6; }
.qa-model-saved-state { display:flex; align-items:center; color:#8a96a8; font-size:11px; }
.qa-model-saved-state > span { width:7px; height:7px; margin-right:7px; background:#c0c8d4; border-radius:50%; }
.qa-model-saved-state > span.configured { background:#35a66f; box-shadow:0 0 0 3px rgba(53,166,111,.12); }
@media (max-width: 760px) {
  :deep(.model-config-dialog .el-dialog__header) { padding:16px 18px 14px; }
  :deep(.model-config-dialog .el-dialog__body) { padding:14px; }
  .model-config-overview { align-items:flex-start; flex-direction:column; gap:6px; }
  .qa-model-form { grid-template-columns:1fr; }
  .qa-model-title { align-items:flex-start; }
  .qa-model-state .el-tag { display:none; }
  .qa-model-footer { align-items:stretch; flex-direction:column; }
  .qa-model-footer .el-button { width:100%; }
}
</style>
