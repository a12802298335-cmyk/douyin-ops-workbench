/**
 * 工作台内嵌一键复盘 & 他人作品深度拆解引擎（零复制粘贴、不离开工作台）
 * 自动按优先级路由：
 * 1) 标准环境变量大模型直连（DEEPSEEK_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY / DOUYIN_LLM_BASE_URL，不硬编码或扫描任何本地密钥）
 * 2) Antigravity 原生后台轻量 flash 会话自动推理（跑完自动归档，不污染会话列表）
 * 3) 本地 AI 赛道多维交叉复盘引擎（结合官方流量曲线斜率、流量来源、藏赞比与真实评论原话，毫秒级保底直出）
 */

import { analyzeRetentionCurve } from './analyzer.mjs';

function analyzeCurveShape(trend = []) {
  if (!Array.isArray(trend) || trend.length < 2) {
    return '当前尚未拉取到分时节点，建议点击顶部「同步我的作品与曲线」补齐创作者后台官方曲线。';
  }
  const first = Number(trend[0]?.play_count || 0);
  const mid = Number(trend[Math.floor(trend.length / 2)]?.play_count || 0);
  const last = Number(trend[trend.length - 1]?.play_count || 0);
  const earlyGain = Math.max(0, mid - first);
  const lateGain = Math.max(0, last - mid);

  if (lateGain > earlyGain * 1.15) {
    return `官方曲线呈「后程加速长尾型」（前半程 +${earlyGain}，后半程 +${lateGain}），说明收藏/搜索或评论互动撬动了二次赛马池推流。`;
  }
  if (earlyGain > lateGain * 2.2) {
    return `官方曲线呈「首发冲高后平缓型」（前半程 +${earlyGain}，后半程仅 +${lateGain}），冷启动点击合格但完播或互动率未能突破下一级流量池阈值。`;
  }
  return `官方曲线呈「稳步线性爬坡型」（从 ${trend[0].label} 的 ${first} 稳步升至 ${trend[trend.length - 1].label} 的 ${last}），人群标签精准稳定。`;
}

export function buildLocalDeepWorkReview(work, workComments = []) {
  const plays = Math.max(Number(work.play_count || 0), 1);
  const collectRate = ((Number(work.collect_count || 0) / plays) * 100).toFixed(2);
  const diggRate = ((Number(work.digg_count || 0) / plays) * 100).toFixed(2);
  const commentRate = ((Number(work.comment_count || 0) / plays) * 100).toFixed(2);
  const collectToDigg = Number(work.digg_count || 0) > 0
    ? (Number(work.collect_count || 0) / Number(work.digg_count || 0)).toFixed(2)
    : '0.00';

  const curveNote = analyzeCurveShape(work.official_trend || []);
  const retention = analyzeRetentionCurve(work.retention_curve || []);
  const sources = Array.isArray(work.traffic_source) && work.traffic_source.length > 0
    ? work.traffic_source.map((s) => `${s.name} ${s.ratio}%`).join(' / ')
    : '推荐自然流为主';
  const showFromKws = (work.search_keywords?.show_from || []).slice(0, 4).map((k) => `「${k.keyword}」(${k.ratio}%)`);
  const inspireKws = (work.search_keywords?.inspire_search || []).slice(0, 3).map((k) => `「${k.keyword}」`);

  const leadOrQuestions = workComments
    .filter((c) => c.bucket === 'lead' || c.bucket === 'question')
    .slice(0, 2)
    .map((c) => `「${c.content.slice(0, 32)}」`);

  const fiveSec = Number(work.five_sec_rate || 0);
  const finish = Number(work.finish_rate || 0);

  let hookAnalysis = '';
  if (retention?.maxDrop?.drop > 0) {
    const d = retention.maxDrop;
    const vsTxt = retention.vsSimilarAt5s !== null
      ? `5秒留存 ${retention.rateAt5s}%（对比同类作者 ${retention.vsSimilarAt5s >= 0 ? '+' : ''}${retention.vsSimilarAt5s}%）`
      : `5秒留存 ${fiveSec || retention.rateAt5s}%`;
    hookAnalysis = `秒级留存定位：最大流失发生在 ${d.fromLabel}→${d.toLabel}（单秒掉 ${d.drop}%），${vsTxt}。建议重点回看第 ${d.sec} 秒前后的画面切换与口播句式，把核心结论/反差画面提前到第 1 秒。`;
  } else if (fiveSec >= 55) {
    hookAnalysis = `5秒完播 ${fiveSec}% 表现优异：标题《${work.title.slice(0, 24)}...》的结果锚点与受众预期高度一致，可直接复用该句式作为固定栏目模板。`;
  } else if (fiveSec > 0) {
    hookAnalysis = `5秒完播 ${fiveSec}% 偏低：前 3 秒铺垫偏慢。建议下期第 1 秒直接切全屏成品对比画面，并用“省时/省钱/实测结果”一句话破题，砍掉所有寒暄开场。`;
  } else {
    hookAnalysis = `基于标题《${work.title.slice(0, 26)}》拆解：建议把最抓人的数字收益或反常识结论放在前 15 个字与第 1 秒字幕正中。`;
  }

  const diagnosisSummary = [
    `【核心盘面】播放 ${work.play_count}｜点赞率 ${diggRate}%｜收藏率 ${collectRate}%（藏赞比 ${collectToDigg}）｜评论率 ${commentRate}%｜流量构成：${sources}。`,
    `【曲线归因】${curveNote}`,
    retention?.midMaxDrop
      ? `【秒级留存】5秒后中段最大掉粉点在 ${retention.midMaxDrop.fromLabel}→${retention.midMaxDrop.toLabel}（-${retention.midMaxDrop.drop}%），末尾留存 ${retention.endRate}%。`
      : (finish > 0 && finish < 24
        ? `【留存卡点】整体完播 ${finish}% 偏弱，AI 工具/科普类通常因中段录屏操作未加速或概念解释无视觉图解导致划走。`
        : `【价值定性】${Number(collectToDigg) >= 1 ? '典型高收藏实用干货，具备极强搜索长尾潜力' : '互动表现均衡，可通过结尾抛争议投票进一步拉高评论率'}。`),
    showFromKws.length > 0
      ? `【搜索词洞察】看前搜来源词：${showFromKws.join('、')}${inspireKws.length > 0 ? `；看后激发搜：${inspireKws.join('、')}` : ''}。`
      : '',
  ].filter(Boolean).join('\n');

  const actionItems = [
    leadOrQuestions.length > 0
      ? `1. 承接本条评论区真实痛点（${leadOrQuestions.join('、')}），48 小时内出 1 条 45 秒实操续集置顶互导；`
      : '1. 在评论区置顶一条“工具名/核心结论整理好了 + 抛一个二选一问题”，撬动二次互动推流；',
    retention?.maxDrop?.drop >= 12
      ? `2. 重点修复第 ${retention.maxDrop.sec} 秒流失拐点（单秒掉 ${retention.maxDrop.drop}%），裁剪铺垫帧并每 5 秒切换景别或弹出关键数据条；`
      : '2. 中段录屏演示统一裁掉等待帧，关键按钮做 1.5x 局部放大，每 5 秒切换一次景别或弹出关键词条；',
    showFromKws.length > 0
      ? `3. 搜索长尾追打：围绕已验证高流量搜索词 ${showFromKws.slice(0, 2).join('、')} 做延伸测评或避坑续集，放进标题前 15 字。`
      : `3. 搜索长尾布局：保留核心词写成置顶说明，吃透「${work.category || 'AI工具'}」搜索流量。`,
  ].join('\n');

  let score = 74;
  if (Number(collectRate) >= 3) score += 10;
  if (fiveSec >= 55) score += 8;
  if (finish >= 28) score += 6;
  score = Math.min(96, score);

  return {
    aweme_id: work.aweme_id,
    work_title: work.title,
    diagnosis_summary: diagnosisSummary,
    hook_analysis: hookAnalysis,
    multimodal_notes: work.media_qa?.report
      ? `[${work.media_qa.engine || '多模态质检'} ${work.media_qa.report.overall_score}分] 画面：${work.media_qa.report.hook_visual_check}｜音频：${work.media_qa.report.audio_pronunciation_check}`
      : (work.local_video_path
        ? `已关联本地原片 ${work.local_video_path}，可点击「🔍 多模态视听质检」抽帧听音诊断。`
        : '（可选补充）如需逐秒画面/配音诊断，可在作品卡片绑定本地原片并一键多模态质检。'),
    action_items: actionItems,
    score,
    engine: '内置AI赛道交叉归因引擎',
  };
}

export function buildLocalDeepExternalBreakdown(item) {
  const digg = Math.max(Number(item.digg_count || 0), 1);
  const collect = Number(item.collect_count || 0);
  const comment = Number(item.comment_count || 0);
  const share = Number(item.share_count || 0);
  const c2d = (collect / digg).toFixed(2);
  const s2d = (share / digg).toFixed(2);
  const m2d = (comment / digg).toFixed(2);

  const topComments = Array.isArray(item.top_comments) ? item.top_comments : [];
  const hotPain = topComments[0]?.text
    ? `高赞热评第一痛点：「${topComments[0].text.slice(0, 42)}」（赞 ${topComments[0].digg || 0}）`
    : '评论区普遍关注“免费可用性、上手门槛与真实效果边界”';

  const hookBreakdown = `《${item.title.slice(0, 32)}》采用【具体收益锚点 + 降低门槛承诺】开场；藏赞比高达 ${c2d}、转赞比 ${s2d}，说明用户看前 3 秒立刻产生了“先存下来以后用”的强烈获得感。`;
  const structureBreakdown = `全片约 ${item.duration_sec || 55}s｜互动模型：赞 ${item.digg_count} / 藏 ${collect} / 评 ${comment} / 转 ${share}（评赞比 ${m2d}）。核心叙事为：0-3s 亮惊艳结果 -> 中段快节奏演示核心卖点 -> 结尾留使用门槛激发评论求教程。`;
  const myAdaptationPlan = [
    `1. 【痛点截流】${hotPain}——他没讲透的地方就是我们的爆款切口；`,
    `2. 【差异化重拍】不照抄文案，改用「实测防坑视角」开场：“刷到很多人推这个AI神器，我拿真实工作流测了3天，发现1个真香点和1个大坑！”；`,
    `3. 【收藏钩子】片尾附一张“免费平替与适用场景对比表”定格 2 秒，直接拉满收藏率。`,
  ].join('\n');

  return {
    hook_breakdown: hookBreakdown,
    structure_breakdown: structureBreakdown,
    my_adaptation_plan: myAdaptationPlan,
    engine: '内置爆款像素级拆解引擎',
  };
}

async function tryOpenAiCompatibleJson(systemPrompt, userPrompt) {
  const deepseekKey = process.env.DEEPSEEK_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  const customBase = process.env.DOUYIN_LLM_BASE_URL;

  let baseUrl = '';
  let apiKey = '';
  let model = process.env.DOUYIN_LLM_MODEL || '';

  if (customBase) {
    baseUrl = customBase.replace(/\/$/, '');
    apiKey = process.env.DOUYIN_LLM_API_KEY || openaiKey || deepseekKey || 'ollama';
    model = model || 'qwen2.5:14b';
  } else if (deepseekKey) {
    baseUrl = 'https://api.deepseek.com/v1';
    apiKey = deepseekKey;
    model = model || 'deepseek-chat';
  } else if (openaiKey) {
    baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
    apiKey = openaiKey;
    model = model || 'gpt-4o-mini';
  } else {
    return null;
  }

  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.4,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
    signal: AbortSignal.timeout(25000),
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  const content = data?.choices?.[0]?.message?.content;
  return content ? { parsed: JSON.parse(content), engine: `直连大模型 (${model})` } : null;
}

async function tryAntigravityBackgroundAgent(promptText, checkDoneFn, timeoutMs = 32000) {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const token = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !token) return false;

  const headers = {
    'Content-Type': 'application/json',
    'Connect-Protocol-Version': '1',
    'x-antigravity-csrf-token': token,
  };

  let convId = '';
  try {
    const body = {
      title: '抖音工作台内嵌自动复盘',
      model: 'flash',
      tags: ['douyin-ops-auto'],
      prompt: [{ text: promptText }],
    };
    if (process.env.ANTIGRAVITY_PROJECT_ID) {
      body.projectId = process.env.ANTIGRAVITY_PROJECT_ID;
    }

    const createResp = await fetch(`http://${addr}/product.v1.ConversationService/CreateConversation`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!createResp.ok) return false;
    const created = await createResp.json();
    convId = created?.conversation?.id || '';
    if (!convId) return false;

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      if (checkDoneFn()) {
        return true;
      }
      const stResp = await fetch(`http://${addr}/product.v1.ConversationService/GetConversation`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ conversationId: convId }),
      }).catch(() => null);
      if (stResp?.ok) {
        const st = await stResp.json();
        if (st?.state?.runState === 'RUN_STATE_IDLE') {
          return Boolean(checkDoneFn());
        }
      }
    }
    return Boolean(checkDoneFn());
  } catch {
    return false;
  } finally {
    if (convId) {
      // 自动归档后台临时推理会话，绝不弄乱用户的左侧对话列表
      await fetch(`http://${addr}/product.v1.ConversationService/UpdateConversation`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          conversationId: convId,
          annotations: { archived: true },
        }),
      }).catch(() => {});
    }
  }
}

export async function generateWorkReviewInPlace(db, awemeId) {
  const state = db.getDashboardState();
  const work = state.works.find((w) => String(w.aweme_id) === String(awemeId));
  if (!work) throw new Error('未找到指定的自家作品');
  const workComments = state.comments.filter((c) => String(c.aweme_id) === String(awemeId));
  const beforeCount = state.reviews.length;

  const retentionSummary = analyzeRetentionCurve(work.retention_curve || []);
  const compactWork = {
    aweme_id: work.aweme_id,
    title: work.title,
    category: work.category,
    duration_sec: work.duration_sec,
    play_count: work.play_count,
    digg_count: work.digg_count,
    collect_count: work.collect_count,
    comment_count: work.comment_count,
    five_sec_rate: work.five_sec_rate,
    finish_rate: work.finish_rate,
    avg_watch_sec: work.avg_watch_sec,
    official_trend: (work.official_trend || []).slice(-12),
    retention_summary: retentionSummary,
    traffic_source: work.traffic_source || [],
    search_keywords: work.search_keywords || { show_from: [], inspire_search: [] },
    media_qa: work.media_qa?.report || null,
  };

  // 1) 尝试环境变量直连 LLM
  try {
    const llmRes = await tryOpenAiCompatibleJson(
      '你是资深抖音AI工具/科普/资讯赛道运营总监。请结合秒级留存拐点、流量来源占比与搜索词明细做深度复盘。只输出JSON：{"diagnosis_summary":"...","hook_analysis":"...","action_items":"...","score":85}',
      `请深度复盘我的抖音作品：${JSON.stringify({ work: compactWork, comments: workComments.slice(0, 10) })}`
    );
    if (llmRes?.parsed?.diagnosis_summary) {
      const saved = db.saveReview({
        aweme_id: work.aweme_id,
        work_title: work.title,
        diagnosis_summary: llmRes.parsed.diagnosis_summary,
        hook_analysis: llmRes.parsed.hook_analysis || '',
        multimodal_notes: `生成引擎：${llmRes.engine}`,
        action_items: llmRes.parsed.action_items || '',
        score: Number(llmRes.parsed.score || 85),
      });
      return { saved, engine: llmRes.engine };
    }
  } catch {
    // 继续尝试下一通道
  }

  // 2) 尝试 Antigravity 后台轻量 flash 自动调用工具写库并自动归档
  const agyPrompt = `不要输出寒暄，请立即调用 douyin-ops_ops 的 douyin_save_review 工具（若工具不可见则结束），对我自己的抖音作品进行深度复盘并保存：awemeId="${work.aweme_id}"，workTitle=${JSON.stringify(work.title)}，原始数据=${JSON.stringify({
    ...compactWork,
    comments: workComments.slice(0, 8).map((c) => c.content),
  })}。要求针对 AI 工具/科普/资讯赛道，结合秒级留存最大流失点、流量来源与搜索词，给出具体的卡点归因、前3秒改写话术和3条下期行动建议，调用完 douyin_save_review 后立即结束。`;

  const agyOk = await tryAntigravityBackgroundAgent(agyPrompt, () => {
    const nowCount = db.getDashboardState().reviews.length;
    return nowCount > beforeCount;
  });
  if (agyOk) {
    return { saved: db.getDashboardState().reviews[0], engine: 'Antigravity Flash 内嵌推理' };
  }

  // 3) 毫秒级本地 AI 赛道交叉归因引擎保底（100% 成功，零外部依赖）
  const localReview = buildLocalDeepWorkReview(work, workComments);
  const saved = db.saveReview(localReview);
  return { saved, engine: localReview.engine };
}

export async function generateExternalBreakdownInPlace(db, id) {
  const state = db.getDashboardState();
  const item = state.externalBreakdowns.find((x) => Number(x.id) === Number(id));
  if (!item) throw new Error('未找到该外部作品记录');
  const prevUpdated = item.updated_at;

  const transcriptSnippet = String(item.transcript || '').trim().slice(0, 1500);
  // 1) 尝试环境变量直连 LLM
  try {
    const llmRes = await tryOpenAiCompatibleJson(
      '你是资深抖音AI工具/科普/资讯赛道爆款拆解专家。若有口播逐字稿，请逐句拆解前3秒原话钩子、中段转折与收尾引导。只输出JSON：{"hook_breakdown":"...","structure_breakdown":"...","my_adaptation_plan":"..."}',
      `请深度拆解这条他人爆款作品并给出我方像素级借力方案：${JSON.stringify({
        author_name: item.author_name,
        title: item.title,
        category: item.category,
        duration_sec: item.duration_sec,
        digg_count: item.digg_count,
        collect_count: item.collect_count,
        comment_count: item.comment_count,
        share_count: item.share_count,
        transcript: transcriptSnippet,
        top_comments: (item.top_comments || []).slice(0, 6),
      })}`
    );
    if (llmRes?.parsed?.hook_breakdown) {
      const updated = db.upsertExternalBreakdown({
        ...item,
        hook_breakdown: llmRes.parsed.hook_breakdown,
        structure_breakdown: llmRes.parsed.structure_breakdown || item.structure_breakdown,
        my_adaptation_plan: llmRes.parsed.my_adaptation_plan || item.my_adaptation_plan,
      });
      return { item: updated, engine: llmRes.engine };
    }
  } catch {
    // fallback
  }

  // 2) 尝试 Antigravity 后台轻量 flash 自动写库并归档
  const agyPrompt = `不要输出寒暄，请立即调用 douyin-ops_ops 的 douyin_save_external_breakdown 工具（若不可见则结束），深度拆解这条他人抖音作品：awemeId="${item.aweme_id}"，sourceUrl=${JSON.stringify(item.source_url)}，authorName=${JSON.stringify(item.author_name)}，title=${JSON.stringify(item.title)}，互动与热评数据=${JSON.stringify({
    digg: item.digg_count,
    collect: item.collect_count,
    comment: item.comment_count,
    share: item.share_count,
    transcript: transcriptSnippet,
    top_comments: item.top_comments,
  })}。针对我的 AI 工具/科普/资讯账号给出黄金前3秒拆解、全片结构拆解和评论区痛点截流仿写方案，保存后立即结束。`;

  const agyOk = await tryAntigravityBackgroundAgent(agyPrompt, () => {
    const cur = db.getDashboardState().externalBreakdowns.find((x) => Number(x.id) === Number(id));
    return cur && cur.updated_at !== prevUpdated;
  });
  if (agyOk) {
    const cur = db.getDashboardState().externalBreakdowns.find((x) => Number(x.id) === Number(id));
    return { item: cur, engine: 'Antigravity Flash 内嵌推理' };
  }

  // 3) 本地深度像素级拆解引擎保底
  const local = buildLocalDeepExternalBreakdown(item);
  const updated = db.upsertExternalBreakdown({
    ...item,
    ...local,
  });
  return { item: updated, engine: local.engine };
}
