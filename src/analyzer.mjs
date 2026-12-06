/**
 * AI 工具 / AI 科普 / AI 资讯赛道专属本地规则引擎（0 Token 实时分析）
 */

const SENSITIVE_WORDS = [
  { word: '加微信', level: 'high', reason: '站外导流高危词，极易直接限流或下架' },
  { word: '加V', level: 'high', reason: '站外导流变体词，易触发风控' },
  { word: '私信领', level: 'medium', reason: '诱导私信引流词，建议改为“评论区置顶查看名称”' },
  { word: '白嫖', level: 'medium', reason: '低质/薅羊毛特征词，建议改为“免费开源/零成本体验”' },
  { word: '全网第一', level: 'high', reason: '广告法极限词，建议改为“实测目前最好用之一”' },
  { word: '最强', level: 'low', reason: '绝对化表述，建议加限定条件（如“我实测过最顺手的”）' },
  { word: '永久免费', level: 'medium', reason: '承诺型绝对词，易被误判虚假宣传，建议改为“目前免费/开源免费”' },
  { word: '彻底取代', level: 'low', reason: '过度焦虑/夸大词，易引战但也易被判标题党，建议配合实测数据' },
  { word: '暴富', level: 'high', reason: '金融/网赚违禁词，极易限流' },
  { word: '躺赚', level: 'high', reason: '网赚违禁词，极易限流' },
  { word: '破解版', level: 'high', reason: '版权违规高危词' },
  { word: '翻墙', level: 'high', reason: '违规词，绝对禁止出现' },
  { word: '梯子', level: 'high', reason: '违规词，绝对禁止出现' },
];

const LEAD_PATTERNS = [/求链接/, /求名字/, /叫什么/, /怎么装/, /怎么下/, /收费吗/, /免费吗/, /教程/, /求分享/, /在哪用/, /发我/, /私信/];
const QUESTION_PATTERNS = [/能不能/, /对比/, /区别/, /差在哪/, /怎么/, /为什么/, /支持.*吗/, /行不行/, /卡不卡/, /配置/, /\?|？/];
const DEBATE_PATTERNS = [/标题党/, /吹牛/, /智商税/, /没用/, /翻车/, /报错/, /不如/, /垃圾/, /假的/, /骗人/, /割韭菜/];

export function classifyComment(content = '') {
  const text = String(content).trim();
  if (!text) return 'normal';
  if (DEBATE_PATTERNS.some((re) => re.test(text))) return 'debate';
  if (LEAD_PATTERNS.some((re) => re.test(text))) return 'lead';
  if (QUESTION_PATTERNS.some((re) => re.test(text))) return 'question';
  return 'normal';
}

export function buildSmartReplyDraft(comment = {}) {
  const bucket = comment.bucket || classifyComment(comment.content || '');
  const text = String(comment.content || '').trim();
  if (bucket === 'lead') {
    return '工具名和实操步骤我整理在置顶评论里啦！先点赞收藏防丢，部署中卡在哪一步直接评论区喊我，我下期出保姆级演示～';
  }
  if (bucket === 'question') {
    const snippet = text.slice(0, 14).replace(/[？?！!。]+$/, '');
    return `问到点子上了！关于「${snippet}」我马上拿真实场景补一期 45 秒对比实测，关注不迷路，明后天发出来！`;
  }
  if (bucket === 'debate') {
    return '你提的这个边界场景很客观，实测确实在复杂任务下会有波动。你平时最常用哪款工具替代？评论区交流下，我下期拉出来同台盲测！';
  }
  return '感谢支持！AI 工具和资讯我会持续做真机实测避坑，有想看的模型或工具直接评论区点单～';
}

export function analyzeRetentionCurve(curve = []) {
  if (!Array.isArray(curve) || curve.length < 3) return null;
  let maxDrop = { sec: 0, fromLabel: '', toLabel: '', drop: 0, rateAfter: 0 };
  let midMaxDrop = { sec: 0, fromLabel: '', toLabel: '', drop: 0, rateAfter: 0 };

  for (let i = 1; i < curve.length; i++) {
    const prev = curve[i - 1];
    const curr = curve[i];
    const drop = Number((Number(prev.rate || 0) - Number(curr.rate || 0)).toFixed(1));
    if (drop > maxDrop.drop) {
      maxDrop = {
        sec: Number(curr.sec ?? i),
        fromLabel: prev.label || `${i - 1}s`,
        toLabel: curr.label || `${i}s`,
        drop,
        rateAfter: Number(curr.rate || 0),
      };
    }
    if (Number(curr.sec ?? i) >= 5 && drop > midMaxDrop.drop) {
      midMaxDrop = {
        sec: Number(curr.sec ?? i),
        fromLabel: prev.label || `${i - 1}s`,
        toLabel: curr.label || `${i}s`,
        drop,
        rateAfter: Number(curr.rate || 0),
      };
    }
  }

  const p5 = curve.find((p) => Number(p.sec) === 5) || curve[Math.min(5, curve.length - 1)];
  const last = curve[curve.length - 1];
  const vsSimilarAt5s = p5 && p5.similar_rate !== null && p5.similar_rate !== undefined
    ? Number((Number(p5.rate || 0) - Number(p5.similar_rate || 0)).toFixed(1))
    : null;
  const vsSimilarEnd = last && last.similar_rate !== null && last.similar_rate !== undefined
    ? Number((Number(last.rate || 0) - Number(last.similar_rate || 0)).toFixed(1))
    : null;

  return {
    points: curve.length,
    maxDrop,
    midMaxDrop: midMaxDrop.drop > 0 ? midMaxDrop : null,
    rateAt5s: p5 ? Number(p5.rate || 0) : null,
    similarAt5s: p5?.similar_rate ?? null,
    vsSimilarAt5s,
    endRate: Number(last.rate || 0),
    vsSimilarEnd,
  };
}

export function diagnoseWork(work) {
  const plays = Math.max(Number(work.play_count || 0), 1);
  const diggRate = (Number(work.digg_count || 0) / plays) * 100;
  const collectRate = (Number(work.collect_count || 0) / plays) * 100;
  const commentRate = (Number(work.comment_count || 0) / plays) * 100;
  const shareRate = (Number(work.share_count || 0) / plays) * 100;
  const collectToDigg = Number(work.digg_count || 0) > 0
    ? Number(work.collect_count || 0) / Number(work.digg_count || 0)
    : 0;
  const fiveSec = Number(work.five_sec_rate || 0);
  const finish = Number(work.finish_rate || 0);
  const retentionSummary = analyzeRetentionCurve(work.retention_curve || []);

  const flags = [];
  let grade = 'B';
  let score = 70;

  if (fiveSec > 0 && fiveSec < 45) {
    flags.push({ type: 'warning', label: '前3秒钩子偏弱', detail: `5秒完播 ${fiveSec.toFixed(1)}% < 45%，需把结果画面或痛点对比前置到第1秒` });
    score -= 12;
  } else if (fiveSec >= 60) {
    flags.push({ type: 'good', label: '开头留存优秀', detail: `5秒完播 ${fiveSec.toFixed(1)}%，开头切入精准` });
    score += 10;
  }

  if (finish > 0 && finish < 20) {
    flags.push({ type: 'warning', label: '中段掉粉明显', detail: `整体完播 ${finish.toFixed(1)}% < 20%，建议删减录屏等待时间并每5秒换景/加字幕重点` });
    score -= 10;
  } else if (finish >= 30) {
    flags.push({ type: 'good', label: '完播率达标', detail: `整体完播 ${finish.toFixed(1)}%，节奏控制稳健` });
    score += 8;
  }

  if (collectRate >= 3.0) {
    flags.push({ type: 'good', label: '高收藏干货型', detail: `收藏率 ${collectRate.toFixed(2)}%（AI赛道优质线 3%），适合延展系列教程` });
    score += 10;
  } else if (collectRate < 1.0 && plays > 500) {
    flags.push({ type: 'info', label: '实用收藏动力不足', detail: `收藏率 ${collectRate.toFixed(2)}%，AI工具/科普建议给“对比表/步骤清单”提升收藏` });
    score -= 5;
  }

  if (commentRate >= 0.4) {
    flags.push({ type: 'good', label: '评论互动活跃', detail: `评论率 ${commentRate.toFixed(2)}%，建议置顶引导提问撬动二次推流` });
    score += 6;
  }

  if (retentionSummary?.maxDrop?.drop >= 15) {
    const d = retentionSummary.maxDrop;
    flags.push({
      type: 'warning',
      label: `秒级最大流失拐点（${d.fromLabel}→${d.toLabel}）`,
      detail: `单秒流失 ${d.drop}%（留存降至 ${d.rateAfter}%）${retentionSummary.vsSimilarAt5s !== null ? `；5秒留存对比同类 ${retentionSummary.vsSimilarAt5s >= 0 ? '+' : ''}${retentionSummary.vsSimilarAt5s}%` : ''}`,
    });
  } else if (retentionSummary?.vsSimilarAt5s !== null && retentionSummary?.vsSimilarAt5s >= 3) {
    flags.push({
      type: 'good',
      label: '前5秒跑赢同类均值',
      detail: `5秒留存 ${retentionSummary.rateAt5s}%，高出同类作者均值 +${retentionSummary.vsSimilarAt5s}%`,
    });
  }

  const searchSource = (work.traffic_source || []).find((s) => s.key === 'search' || String(s.name || '').includes('搜索'));
  const topSearchKw = (work.search_keywords?.show_from || []).slice(0, 2).map((k) => k.keyword);
  if (searchSource && Number(searchSource.ratio) >= 12) {
    flags.push({
      type: 'good',
      label: `搜索流量占比高（${searchSource.ratio}%）`,
      detail: topSearchKw.length > 0
        ? `核心看前搜词：「${topSearchKw.join('」「')}」，适合沿该关键词做系列追更吃长尾`
        : '具备明显搜索长尾流量，建议在标题与置顶评论保留核心搜索词',
    });
    score += 5;
  }

  score = Math.max(20, Math.min(99, Math.round(score)));
  if (score >= 85) grade = 'S';
  else if (score >= 75) grade = 'A';
  else if (score >= 60) grade = 'B';
  else grade = 'C';

  return {
    score,
    grade,
    metrics: {
      diggRate: Number(diggRate.toFixed(2)),
      collectRate: Number(collectRate.toFixed(2)),
      commentRate: Number(commentRate.toFixed(2)),
      shareRate: Number(shareRate.toFixed(2)),
      collectToDigg: Number(collectToDigg.toFixed(2)),
    },
    retentionSummary,
    flags,
  };
}

export function runPrepublishCheck({ title = '', hook = '', script = '', hashtags = '' }) {
  const fullText = `${title}\n${hook}\n${script}\n${hashtags}`;
  const issues = [];
  let score = 100;

  for (const rule of SENSITIVE_WORDS) {
    if (fullText.includes(rule.word)) {
      const penalty = rule.level === 'high' ? 25 : rule.level === 'medium' ? 12 : 5;
      score -= penalty;
      issues.push({
        level: rule.level,
        category: '违禁/限流词',
        message: `命中「${rule.word}」：${rule.reason}`,
      });
    }
  }

  const trimmedTitle = title.trim();
  if (!trimmedTitle) {
    score -= 20;
    issues.push({ level: 'high', category: '标题缺失', message: '请填写视频标题' });
  } else if (trimmedTitle.length > 55) {
    score -= 8;
    issues.push({ level: 'medium', category: '标题过长', message: `当前 ${trimmedTitle.length} 字，抖音信息流前 22 字最关键，建议精简` });
  } else if (trimmedTitle.length < 10) {
    score -= 8;
    issues.push({ level: 'low', category: '标题信息量偏少', message: '建议加入具体数字、对比对象或痛点结果（如“3分钟/实测对比”）' });
  }

  const hasNumberOrContrast = /\d|对比|实测|免费|开源|一图|分钟|秒|别再|突发/.test(`${title} ${hook}`);
  if (!hasNumberOrContrast) {
    score -= 10;
    issues.push({ level: 'low', category: '钩子强度', message: 'AI赛道高点击标题通常包含数字、实测对比或明确结果收益' });
  }

  const tagMatches = hashtags.match(/#[^\s#]+/g) || [];
  if (tagMatches.length < 2) {
    score -= 6;
    issues.push({ level: 'low', category: '话题标签', message: '建议配 3-5 个标签（1个泛流量词如 #人工智能 + 2个精准词如 #AI工具 #效率神器）' });
  } else if (tagMatches.length > 6) {
    score -= 5;
    issues.push({ level: 'low', category: '话题过多', message: `当前 ${tagMatches.length} 个标签，建议收敛到 3-5 个避免人群标签混乱` });
  }

  score = Math.max(0, Math.min(100, score));
  return {
    score,
    passed: score >= 70 && !issues.some((i) => i.level === 'high'),
    issues,
    summary: issues.length === 0
      ? '全部通过：无高危限流词，标题与标签结构符合 AI 赛道推荐特征。'
      : `发现 ${issues.length} 项待优化点（高危 ${issues.filter((i) => i.level === 'high').length} 项）。`,
  };
}

/**
 * 提取抖音分享口令/短链/页面 URL
 */
export function extractDouyinUrl(input = '') {
  const m = String(input).match(/https?:\/\/[^\s"'<>，。！？）】]+/i);
  return m ? m[0].trim() : '';
}

/**
 * 对他人单条公开视频做 0-Token 结构化初拆（基于公开赞评藏转 + 标题句式 + 热评痛点）
 */
export function analyzeExternalVideo(video = {}) {
  const digg = Math.max(Number(video.digg_count || 0), 1);
  const collect = Number(video.collect_count || 0);
  const comment = Number(video.comment_count || 0);
  const share = Number(video.share_count || 0);

  const collectToDigg = Number((collect / digg).toFixed(2));
  const shareToDigg = Number((share / digg).toFixed(2));
  const commentToDigg = Number((comment / digg).toFixed(2));

  let engagementTag = '常规互动结构';
  if (collectToDigg >= 1.0) {
    engagementTag = `超高收藏干货爆款（藏赞比 ${collectToDigg}）`;
  } else if (shareToDigg >= 0.25) {
    engagementTag = `强社交传播/资讯爆款（转赞比 ${shareToDigg}）`;
  } else if (commentToDigg >= 0.12) {
    engagementTag = `高争议/强讨论驱动（评赞比 ${commentToDigg}）`;
  }

  const title = String(video.title || '');
  const hookPatterns = [];
  if (/\d+\s*(秒|分钟|小时|块|万|倍|个|款)/.test(title)) hookPatterns.push('具体数字结果锚点');
  if (/别再|千万别|淘汰|省掉|救星/.test(title)) hookPatterns.push('痛点止损/反差开场');
  if (/突发|刚刚|连夜|开源|刷榜/.test(title)) hookPatterns.push('时效资讯紧迫感');
  if (/一图|看懂|到底|为什么|差在哪/.test(title)) hookPatterns.push('认知缺口/降维科普');

  const hookBreakdown = hookPatterns.length > 0
    ? `命中句式：【${hookPatterns.join(' + ')}】——前3秒直接给明确收益或认知冲击。`
    : '平铺直叙型标题，主要依靠画面演示或账号既有权重带动完播。';

  const topComments = Array.isArray(video.top_comments) ? video.top_comments : [];
  const questionComment = topComments.find((c) => classifyComment(c.text || '') !== 'normal');
  const myAdaptationPlan = questionComment
    ? `【评论区捡漏】该视频高赞评论都在问「${String(questionComment.text).slice(0, 34)}」，可直接针对这一未满足痛点做一期实测解答视频截流。`
    : collectToDigg >= 1.0
      ? '【干货升级法】该作品靠高收藏出圈，我方可保留其痛点切入，升级为“3款横向对比 + 本地免费平替清单”。'
      : '【视角重构法】提炼其核心选题，改用“第1秒直接展示最终生成效果 + 避坑实测”重拍。';

  return {
    auto_metrics: {
      collectToDigg,
      shareToDigg,
      commentToDigg,
      engagementTag,
    },
    hook_breakdown: video.hook_breakdown || hookBreakdown,
    structure_breakdown: video.structure_breakdown || `时长 ${video.duration_sec || '-'}s｜互动比：藏/赞 ${collectToDigg} · 转/赞 ${shareToDigg} · 评/赞 ${commentToDigg}`,
    my_adaptation_plan: video.my_adaptation_plan || myAdaptationPlan,
  };
}
