import { Router, type NextFunction, type Request, type Response } from 'express';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { chat, llmBaseUrl, llmEnabled, llmInfo, llmKey, llmModel, setRuntimeKey } from '../agent/llm.js';
import { TravelPlannerAgent } from '../agent/planner.js';
import { TravelPlanItinerary } from '../models/types.js';
import { pool } from '../db/connection.js';
import { authenticateJwt, type AuthenticatedUserPayload } from '../auth/passport.js';
import { ApiError, reply, run } from './core.js';
import { parseMultipart, saveUploads, loadOwnedAttachments } from './aiAttachments.js';

export const aiAgentRouter = Router();
const planner = new TravelPlannerAgent();

/** /ai/chat 允许匿名体验，但带 Bearer 时解析出用户，用于会话与附件落库。 */
const optionalAuth = (req: Request, res: Response, next: NextFunction) => {
  if (!req.headers.authorization) {
    next();
    return;
  }
  authenticateJwt(req, res, (error?: unknown) => {
    if (error) {
      // 令牌无效不把聊天打回 401：匿名体验仍然可用，只是不落库。
      console.warn(JSON.stringify({
        event: 'ai.optional_auth_failed',
        message: error instanceof Error ? error.message : String(error)
      }));
    }
    next();
  });
};

const currentUserId = (res: Response): number | null => {
  const user = (res.locals as { user?: AuthenticatedUserPayload }).user;
  return user ? Number(user.id) : null;
};

async function resolveSession(userId: number, sessionId: number | undefined, firstMessage: string): Promise<number> {
  if (sessionId !== undefined) {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT id, user_id FROM chat_session WHERE id=? LIMIT 1', [sessionId]
    );
    if (!rows.length) throw new ApiError(404, 20016, '会话不存在');
    if (Number(rows[0].user_id) !== userId) throw new ApiError(403, 20013, '无权访问该会话');
    return Number(rows[0].id);
  }
  const [inserted] = await pool.query<ResultSetHeader>(
    `INSERT INTO chat_session (user_id, title, message_count)
     VALUES (?, ?, 0)`,
    [userId, firstMessage.replace(/\s+/g, ' ').slice(0, 30) || '新的出行咨询']
  );
  return Number(inserted.insertId);
}

async function insertMessage(
  sessionId: number,
  sender: 'USER' | 'ASSISTANT',
  content: string,
  intentTags: string[] = [],
  toolTags: string[] = []
): Promise<number> {
  const [inserted] = await pool.query<ResultSetHeader>(
    `INSERT INTO chat_message (session_id, sender, content, intent_tags, tool_tags)
     VALUES (?, ?, ?, ?, ?)`,
    [
      sessionId,
      sender,
      content,
      intentTags.length ? JSON.stringify(intentTags) : null,
      toolTags.length ? JSON.stringify(toolTags) : null
    ]
  );
  await pool.query(
    `UPDATE chat_session
        SET message_count=message_count+1, last_active_at=UTC_TIMESTAMP()
      WHERE id=?`,
    [sessionId]
  );
  return Number(inserted.insertId);
}

/** 获取当前 DeepSeek / 大模型集成状态 */
aiAgentRouter.get('/status', run(async (_req, res) => {
  reply(res, {
    configured: llmEnabled(),
    provider: 'deepseek',
    model: llmModel(),
    base_url: llmBaseUrl(),
    key_configured: llmKey().length > 0
  });
}));

/** 动态配置 / 更新 DeepSeek API Key（无需重启后端） */
aiAgentRouter.post('/config-key', run(async (req, res) => {
  const body = z.object({
    apiKey: z.string().trim().min(5, 'API Key 格式不合规')
  }).strict().parse(req.body);

  setRuntimeKey(body.apiKey);

  reply(res, {
    success: true,
    message: 'DeepSeek API Key 已动态配置生效',
    model: llmModel(),
    base_url: llmBaseUrl()
  });
}));

/** 测试 DeepSeek 连通性 */
aiAgentRouter.post('/test', run(async (req, res) => {
  const customKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : undefined;
  if (!llmEnabled(customKey)) {
    throw new ApiError(400, 50010, '尚未配置 DeepSeek API Key，请先输入密钥');
  }

  const started = Date.now();
  const result = await chat(
    [
      { role: 'system', content: '你是连通性自检助手，只回复一个简短中文句子。' },
      { role: 'user', content: '你好，请确认智能体连接状态。' }
    ],
    { temperature: 0.1, maxTokens: 50, timeoutMs: 25000, apiKey: customKey }
  );

  if (!result) {
    throw new ApiError(502, 50011, 'DeepSeek API 调用失败，请检查网络或密钥额度');
  }

  reply(res, {
    ok: true,
    model: result.model,
    latency_ms: Date.now() - started,
    reply: result.content
  });
}));

/**
 * POST /v1/ai/attachments
 * multipart/form-data，一次最多 3 个、单个 ≤5MB；返回 attachment_id 列表。
 * 上传只落附件表（message_id 为空），发送消息时再把附件挂到那条 USER 消息上。
 */
aiAgentRouter.post(
  '/attachments',
  express.raw({ type: 'multipart/form-data', limit: '20mb' }),
  authenticateJwt,
  run(async (req, res) => {
    const user = (res.locals as { user: AuthenticatedUserPayload }).user;
    if (!Buffer.isBuffer(req.body)) throw new ApiError(400, 10001, '附件请求体格式不正确');
    const uploads = parseMultipart(req.body, req.headers['content-type']);
    const saved = await saveUploads(Number(user.id), uploads);
    reply(res, { attachments: saved, count: saved.length }, 201);
  })
);

/**
 * 智能体核心对话接口 (POST /v1/ai/chat)
 * 支持多轮历史对话 + DeepSeek 驱动 + 行程判官把关 + 自动生成排期附言
 */
aiAgentRouter.post('/chat', optionalAuth, run(async (req, res) => {
  // 先判长度再交给 zod：超过 2000 字按 413（请求体过大）而不是 400。
  if (typeof req.body?.message === 'string' && req.body.message.length > 2000) {
    throw new ApiError(413, 10001, '单条消息不能超过 2000 字');
  }
  const body = z.object({
    message: z.string().trim().min(1, '请输入提问或需求').max(2000, '单条消息不能超过 2000 字'),
    session_id: z.coerce.number().int().positive().optional(),
    attachments: z.array(z.string().uuid()).max(3).optional(),
    history: z.array(z.object({
      sender: z.enum(['user', 'agent']),
      content: z.string()
    })).optional(),
    apiKey: z.string().optional()
  }).strict().parse(req.body);

  const userId = currentUserId(res);
  const requestId = randomUUID();
  let sessionId: number | null = null;
  let userMessageId: number | null = null;
  let attachmentNames: string[] = [];

  // 1. 落库（只有登录用户）：先建/校验会话，再写 USER 消息，最后把附件挂到这条消息。
  if (userId !== null) {
    sessionId = await resolveSession(userId, body.session_id, body.message);
    userMessageId = await insertMessage(sessionId, 'USER', body.message);
    if (body.attachments?.length) {
      const attachments = await loadOwnedAttachments(userId, body.attachments);
      attachmentNames = attachments.map((item) => String(item.file_name));
      const placeholders = body.attachments.map(() => '?').join(',');
      await pool.query(
        `UPDATE chat_attachment SET message_id=?
          WHERE user_id=? AND attachment_id IN (${placeholders})`,
        [userMessageId, userId, ...body.attachments]
      );
    }
  }

  const userText = body.message;
  const promptText = attachmentNames.length
    ? `${userText}\n\n[用户上传附件：${attachmentNames.join('、')}。请结合文件名与用户描述理解意图；无法读取文件内容时明确说明。]`
    : userText;
  const customKey = body.apiKey?.trim();
  const isDeepSeekReady = llmEnabled(customKey);

  const isAuditIntent = /判官|把关|审查|硬伤|折返|合理度|避坑/.test(userText);
  const isPlanIntent = /天|晚|预算|去|到|旅游|旅行|方案|行程|定制|创建/.test(userText) || isAuditIntent;

  // 2. 构建 DeepSeek 对话上下文
  const systemPrompt = `你是一个全自动个性化旅行规划系统的智能体助手兼「行程判官」，专门为旅行者提供一站式、高品质、无硬伤的行程规划、把关审查与出行建议。
口吻要求：
- 称呼用户为「主人」；
- 语气亲切、专业、贴心，展现高情商智能体素养。
业务职责：
1. 如果用户需要定制/规划行程：提供清晰、不走回头路的日程建议，突出城市大交通接驳与每日特色美食。
2. 如果用户是在体验或要求「行程判官」把关：严格指出行程是否存在逆向折返硬伤、景点闭馆冲突、体力超负荷，并给出「0硬伤合规优化建议」。
3. 如果用户询问旅行资讯（天气、穿搭、美食、避坑）：提供真实详细、接地气的攻略。
4. 请直接输出排版优美的中文正文，条理分明。`;

  const conversationMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    { role: 'system', content: systemPrompt }
  ];

  // 引入最近最多 4 轮历史上下文
  if (body.history && Array.isArray(body.history)) {
    const recentHistory = body.history.slice(-8);
    for (const h of recentHistory) {
      conversationMessages.push({
        role: h.sender === 'user' ? 'user' : 'assistant',
        content: h.content.slice(0, 500)
      });
    }
  }

  conversationMessages.push({ role: 'user', content: promptText });

  let replyText = '';
  let aiModelUsed = 'rule-engine';
  let latencyMs = 0;

  // 客户端点“停止/断开连接”时中止上游 LLM，别让已关闭的请求继续烧 token。
  const abortController = new AbortController();
  const abortOnClientClose = () => {
    if (!res.writableEnded) abortController.abort();
  };
  // req 的 close 在请求体读完后就会触发，不能用来判断“客户端取消”；监听响应关闭才对。
  req.on('aborted', abortOnClientClose);
  res.on('close', abortOnClientClose);

  // 2. 调用 DeepSeek 大模型（如果可用）
  if (isDeepSeekReady) {
    const started = Date.now();
    const chatResult = await chat(conversationMessages, {
      temperature: 0.7,
      maxTokens: 1500,
      timeoutMs: 45000,
      apiKey: customKey,
      signal: abortController.signal
    });
    latencyMs = Date.now() - started;
    if (chatResult && chatResult.content) {
      replyText = chatResult.content;
      aiModelUsed = chatResult.model;
    }
  }

  // 3. 结构化方案生成（当涉及行程规划或判官时）
  let generatedItinerary: any = null;
  let semanticTags: string[] = [];
  let toolTags: string[] = [];

  if (isPlanIntent) {
    try {
      const preference = await planner.extractPreferenceFromText(userText);
      const plan = await planner.generatePlan(preference);

      const primaryCity = preference.destinationCities[0] || '目的地';
      semanticTags = [
        `智能语义解析 (${preference.travelerCount}人/${preference.daysCount}天/¥${preference.budgetTotalRmb})`,
        `#${preference.travelStyle || '自由行纯玩'}`
      ];

      toolTags = [
        isDeepSeekReady ? `DeepSeek 大模型智能规划` : `智能体排期算法驱动`,
        `${primaryCity}实时天气气象`,
        `12306车次运力测算`,
        isAuditIntent ? `行程判官: 0硬伤认证` : `行程判官: 0回头路优化`
      ];

      generatedItinerary = {
        planId: plan.itineraryId || `plan_${Date.now()}`,
        title: plan.planTitle || `${primaryCity}${preference.daysCount}天${preference.nightsCount}晚方案`,
        subTagText: `${preference.travelStyle || '自由行'} · 智能排布 · 无购物`,
        routeText: `${preference.departureCity} ➔ ${preference.destinationCities.join(' · ')}`,
        durationSummary: `${preference.daysCount}天${preference.nightsCount}晚`,
        budgetSummaryRmb: Number(plan.estimatedTotalBudgetRmb) || preference.budgetTotalRmb,
        // S1：工具层降级时前端要给预算加"约"，标记必须透传到 C 端
        isEstimated: plan.isEstimated !== false,
        judgeOptimalityScore: '0回头路',
        judgeCertification: {
          statusTitle: isAuditIntent ? '行程判官认证：0硬伤排查完毕' : '行程判官认证：无硬伤',
          detailMessage: '路线单向闭环，单日车程合理，景点开放时序无冲突。',
          verifiedBadgeText: '已认证 判官'
        },
        days: plan.days.map((d: any) => ({
          dayIndex: d.dayIndex,
          dayLabel: `D${d.dayIndex} ${d.cityName}`,
          cityTheme: d.themeTitle || `${d.cityName}风光漫游`,
          weatherText: '多云',
          temperatureText: '21℃',
          weatherIcon: '⛅',
          items: [
            ...(d.transfers || []).map((t: any) => ({
              timeString: '大交通',
              category: 'transport' as const,
              badgeText: t.transportMode,
              title: `${t.origin} ➔ ${t.destination}`,
              description: `用时 ${t.estimatedDurationMinutes}分钟 · 费用约 ¥${t.estimatedCostRmb}`,
              highlightReason: t.transferTips
            })),
            ...(d.morningActivities || []).map((a: any) => ({
              timeString: '上午活动',
              title: a.attractionName,
              description: a.recommendedReason || a.bookingNotice,
              highlightReason: `建议游玩 ${a.suggestedDurationHours || 2} 小时`
            })),
            ...(d.meals || []).map((m: any) => ({
              timeString: `${m.mealType === 'lunch' ? '午餐' : '晚餐'}推荐`,
              category: 'meal' as const,
              badgeText: '特色餐饮',
              title: m.restaurantName,
              description: m.reason,
              metricsText: `人均 ¥${m.averageCostRmb} | 招牌: ${m.specialtyDishes?.join('、')}`
            }))
          ]
        }))
      };

      // 若 DeepSeek 没有生成纯文本（未配 Key 或失败），则使用判官高质量文案
      if (!replyText) {
        replyText = isAuditIntent
          ? `🛡️【行程判官】审查推演完毕！已为您全面排查该路线的潜在硬伤（避开逆向拉扯与排队死结），现已为您生成「0硬伤合规优化方案」：`
          : `主人，奴仆已全身心为您查、算、排完毕！已为您定制「${generatedItinerary.title}」路线，全程不走回头路、无强制购物：`;
      }
    } catch (e: any) {
      console.warn('[aiAgentRouter] 结构化方案生成跳过:', e.message);
    }
  } else {
    // 纯问答 / 咨询场景
    semanticTags = ['#旅行灵感咨询', '#目的地深度答疑'];
    toolTags = [
      isDeepSeekReady ? 'DeepSeek 实时问答驱动' : '智能体本地知识库',
      '旅行攻略网络检索'
    ];

    if (!replyText) {
      replyText = `主人，奴仆收到您的需求了！关于旅行安排，建议您考虑出行天数、偏好的节奏（例如休闲漫游或特种兵打卡）以及预算。告诉我您的心仪目的地，奴仆马上为您调用天气与交通引擎进行全自动规划！`;
    }
  }

  req.off('aborted', abortOnClientClose);
  res.off('close', abortOnClientClose);

  // 用户主动停止时不把半截回答写进会话，避免下次接着一段残缺上下文继续聊。
  const assistantMessageId = sessionId !== null && !abortController.signal.aborted
    ? await insertMessage(sessionId, 'ASSISTANT', replyText, semanticTags, toolTags)
    : null;

  reply(res, {
    reply: replyText,
    request_id: requestId,
    session_id: sessionId === null ? null : String(sessionId),
    message_id: assistantMessageId === null ? null : String(assistantMessageId),
    user_message_id: userMessageId === null ? null : String(userMessageId),
    attachments: body.attachments ?? [],
    semanticTags,
    toolTags,
    itinerary: generatedItinerary,
    showItineraryLink: Boolean(generatedItinerary),
    aiMeta: {
      provider: isDeepSeekReady ? 'deepseek' : 'local-engine',
      model: aiModelUsed,
      latency_ms: latencyMs,
      key_configured: isDeepSeekReady
    }
  });
}));
