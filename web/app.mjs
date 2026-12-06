import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';

const state = {
  tab: 'my_works',
  data: null,
  selectedWorkId: '',
  chartMode: 'retention',
  showArchivedWorks: false,
  commentBucket: 'all',
  loadingMsg: '',
  toast: '',
  precheckResult: null,
  generatedPlan: null,
  pendingAudioTasks: {},
  topicForm: {
    id: null,
    source: '工作台新建',
    title: '',
    category: 'AI工具',
    status: 'idea',
    target_duration_sec: 60,
    hook_draft: '',
    script_outline: '',
    hashtags: '#AI工具 #效率神器 #人工智能',
    video_path: '',
    schedule_time: '',
  },
  hostMode: 'web',
  canSendMessage: false,
};

async function copyTextSafe(text) {
  const str = String(text || '');
  if (!str) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function buildTopicHandoffPrompt(t) {
  return [
    `请基于以下抖音「${t.category || 'AI工具'}」赛道视频方案，制作一条 9:16 竖屏高清成片（含口播配音、重点大字字幕与分镜画面）：`,
    '',
    `- **视频标题**：${t.title || ''}`,
    `- **细分方向**：${t.category || 'AI工具'}`,
    `- **话题标签**：${t.hashtags || '#AI工具 #AI科普 #人工智能'}`,
    ...(t.export_dir ? [`- **本地工程包目录**：${t.export_dir}（内含 口播全稿.md / 配音纯文本.txt / storyboard.json）`] : []),
    ...(t.hook_draft ? ['', '## 前 3 秒黄金钩子', t.hook_draft] : []),
    ...(t.script_outline ? ['', '## 口播稿与分镜大纲', t.script_outline] : []),
    '',
    t.export_dir
      ? '请直接读取上述工程目录中的 `storyboard.json` 与 `配音纯文本.txt` 开始制作成片，并将最终成片输出在同一目录下。'
      : '请基于上述方向先补全分镜与配音稿，然后直接制作 9:16 竖屏成片。',
  ].join('\n');
}

let mcpApp = null;

function showToast(msg) {
  state.toast = msg;
  render();
  setTimeout(() => {
    if (state.toast === msg) {
      state.toast = '';
      render();
    }
  }, 4200);
}

async function rpc(action, params = {}) {
  if (state.hostMode === 'mcp-app' && mcpApp) {
    const res = await mcpApp.callServerTool({
      name: 'app_dispatch',
      arguments: { action, params },
    });
    if (res?.isError) {
      throw new Error(res?.content?.[0]?.text || '调用失败');
    }
    return res?.structuredContent;
  }
  const resp = await fetch('/api/rpc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, params }),
  });
  const json = await resp.json();
  if (!json.ok) throw new Error(json.error || '请求失败');
  return json.data;
}

async function runAction(label, action, params = {}) {
  state.loadingMsg = label;
  render();
  try {
    const res = await rpc(action, params);
    if (res?.state) {
      state.data = res.state;
      ensureSelectedWork();
    } else if (action === 'get_state' && res?.works) {
      state.data = res;
      ensureSelectedWork();
    }
    if (res?.result?.message) {
      showToast(res.result.message);
    } else if (res?.auth?.message) {
      showToast(res.auth.message);
    } else if (action === 'comment_to_topic' || action === 'external_to_topic' || action === 'review_to_topic') {
      showToast('已成功加入「选题与体检」池');
    } else if (action === 'toggle_demo_data') {
      showToast(params.mode === 'clear' ? '已清空示例数据' : '已重新载入 AI 赛道示例数据');
    }
    return res;
  } catch (err) {
    showToast(`操作失败：${err.message || err}`);
    return null;
  } finally {
    state.loadingMsg = '';
    render();
  }
}

function ensureSelectedWork() {
  const works = state.data?.works || [];
  if (!works.length) {
    state.selectedWorkId = '';
    return;
  }
  const visible = state.showArchivedWorks ? works : works.slice(0, 3);
  if (!visible.some((w) => w.aweme_id === state.selectedWorkId)) {
    state.selectedWorkId = visible[0].aweme_id;
  }
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtNum(n) {
  const v = Number(n || 0);
  if (v >= 10000) return `${(v / 10000).toFixed(1)}w`;
  return String(v);
}

function fmtDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${m}-${day} ${h}:${min}`;
}

function renderOfficialTrendSvg(work) {
  const trend = Array.isArray(work?.official_trend) ? work.official_trend : [];
  if (trend.length < 2) {
    return `<div class="empty-box">该作品暂未同步到抖音后台分时播放曲线（点击顶部「同步我的作品」将直接从抖音创作者中心拉取官方曲线）。</div>`;
  }
  const W = 540;
  const H = 180;
  const pad = { t: 22, r: 36, b: 30, l: 48 };
  const maxPlay = Math.max(...trend.map((s) => Number(s.play_count || 0)), 100);

  const pts = trend.map((s, idx) => {
    const x = pad.l + ((W - pad.l - pad.r) * (idx / (trend.length - 1)));
    const y = H - pad.b - ((H - pad.t - pad.b) * (Number(s.play_count || 0) / maxPlay));
    return { x, y, s };
  });

  const polyline = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const area = `${pad.l},${H - pad.b} ${polyline} ${pts[pts.length - 1].x.toFixed(1)},${H - pad.b}`;

  return `
    <svg viewBox="0 0 ${W} ${H}" class="curve-svg">
      <defs>
        <linearGradient id="dyGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#fe2c55" stop-opacity="0.28" />
          <stop offset="100%" stop-color="#fe2c55" stop-opacity="0.02" />
        </linearGradient>
      </defs>
      <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${H - pad.b}" stroke="currentColor" stroke-opacity="0.18"/>
      <line x1="${pad.l}" y1="${H - pad.b}" x2="${W - pad.r}" y2="${H - pad.b}" stroke="currentColor" stroke-opacity="0.18"/>
      <polygon points="${area}" fill="url(#dyGrad)" />
      <polyline points="${polyline}" fill="none" stroke="#fe2c55" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
      ${pts.map((p) => `
        <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.5" fill="#25f4ee" stroke="#fe2c55" stroke-width="1.5" />
        <text x="${p.x.toFixed(1)}" y="${(p.y - 8).toFixed(1)}" text-anchor="middle" font-size="10" fill="currentColor">${fmtNum(p.s.play_count)}</text>
        <text x="${p.x.toFixed(1)}" y="${H - 9}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.72">${esc(p.s.label)}</text>
      `).join('')}
      <text x="6" y="${pad.t + 5}" font-size="10" fill="currentColor" opacity="0.65">${fmtNum(maxPlay)}</text>
      <text x="6" y="${H - pad.b}" font-size="10" fill="currentColor" opacity="0.65">0</text>
    </svg>
  `;
}

function renderRetentionSvg(work) {
  const curve = Array.isArray(work?.retention_curve) ? work.retention_curve : [];
  if (curve.length < 2) {
    return `<div class="empty-box">该作品暂未同步到抖音官方秒级留存曲线（点击顶部「同步我的作品」自动抓取近 3 条作品的流量分析秒级留存数据）。</div>`;
  }
  const W = 540;
  const H = 192;
  const pad = { t: 24, r: 24, b: 28, l: 42 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const pts = curve.map((p, idx) => {
    const x = pad.l + (plotW * (idx / (curve.length - 1)));
    const rate = Math.max(0, Math.min(100, Number(p.rate || 0)));
    const y = H - pad.b - (plotH * (rate / 100));
    const hasSim = p.similar_rate !== null && p.similar_rate !== undefined && !Number.isNaN(Number(p.similar_rate));
    const simY = hasSim ? (H - pad.b - (plotH * (Math.max(0, Math.min(100, Number(p.similar_rate))) / 100))) : null;
    return { x, y, simY, p, idx };
  });

  const curLine = pts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
  const curArea = `${pad.l},${H - pad.b} ${curLine} ${pts[pts.length - 1].x.toFixed(1)},${H - pad.b}`;
  const simPts = pts.filter((pt) => pt.simY !== null);
  const simLine = simPts.length >= 2 ? simPts.map((pt) => `${pt.x.toFixed(1)},${pt.simY.toFixed(1)}`).join(' ') : '';

  const rs = work.diagnosis?.retentionSummary;
  const dropPt = rs?.maxDrop?.drop >= 5
    ? pts.find((pt) => Number(pt.p.sec) === Number(rs.maxDrop.sec)) || null
    : null;

  // 均匀取最多 6 个 X 轴刻度
  const tickCount = Math.min(6, pts.length);
  const tickIdxSet = new Set();
  for (let i = 0; i < tickCount; i++) {
    tickIdxSet.add(Math.round((i * (pts.length - 1)) / Math.max(1, tickCount - 1)));
  }

  return `
    <div class="curve-legend">
      <span><i class="dot-cur"></i>本作品留存</span>
      ${simLine ? '<span><i class="dot-sim"></i>同类作者均值</span>' : ''}
      ${rs?.rateAt5s !== null && rs?.rateAt5s !== undefined ? `
        <span class="pill">5s留存 <strong>${rs.rateAt5s}%</strong>${rs.vsSimilarAt5s !== null ? ` (<b class="${rs.vsSimilarAt5s >= 0 ? 'diff-up' : 'diff-down'}">${rs.vsSimilarAt5s >= 0 ? '+' : ''}${rs.vsSimilarAt5s}%</b> vs 同类)` : ''}</span>
      ` : ''}
    </div>
    <svg viewBox="0 0 ${W} ${H}" class="curve-svg">
      <defs>
        <linearGradient id="retGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#fe2c55" stop-opacity="0.26" />
          <stop offset="100%" stop-color="#fe2c55" stop-opacity="0.02" />
        </linearGradient>
      </defs>
      ${[0, 25, 50, 75, 100].map((v) => {
        const gy = H - pad.b - (plotH * (v / 100));
        return `
          <line x1="${pad.l}" y1="${gy.toFixed(1)}" x2="${W - pad.r}" y2="${gy.toFixed(1)}" stroke="currentColor" stroke-opacity="${v === 0 ? '0.2' : '0.08'}" />
          <text x="6" y="${(gy + 3).toFixed(1)}" font-size="10" fill="currentColor" opacity="0.62">${v}%</text>
        `;
      }).join('')}
      <polygon points="${curArea}" fill="url(#retGrad)" />
      ${simLine ? `<polyline points="${simLine}" fill="none" stroke="#25f4ee" stroke-width="2" stroke-dasharray="5,4" opacity="0.85" />` : ''}
      <polyline points="${curLine}" fill="none" stroke="#fe2c55" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
      ${dropPt ? `
        <circle cx="${dropPt.x.toFixed(1)}" cy="${dropPt.y.toFixed(1)}" r="5" fill="#f59e0b" stroke="#fff" stroke-width="1.5" />
        <text x="${Math.min(W - 95, Math.max(pad.l + 4, dropPt.x + 8)).toFixed(1)}" y="${Math.max(pad.t + 10, dropPt.y - 6).toFixed(1)}" font-size="10" font-weight="700" fill="#f59e0b">最大流失 ${esc(rs.maxDrop.toLabel)} (-${rs.maxDrop.drop}%)</text>
      ` : ''}
      ${Array.from(tickIdxSet).map((i) => {
        const pt = pts[i];
        return `<text x="${pt.x.toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.72">${esc(pt.p.label)}</text>`;
      }).join('')}
    </svg>
  `;
}

function renderTrafficAndSearchPanel(work) {
  const sources = Array.isArray(work?.traffic_source) ? work.traffic_source : [];
  const showFrom = Array.isArray(work?.search_keywords?.show_from) ? work.search_keywords.show_from : [];
  const inspire = Array.isArray(work?.search_keywords?.inspire_search) ? work.search_keywords.inspire_search : [];
  const palette = ['#fe2c55', '#25f4ee', '#f59e0b', '#22c55e', '#a855f7', '#64748b'];

  return `
    ${sources.length > 0 ? `
      <div class="source-section">
        <div class="section-mini-title">抖音官方流量来源占比（对比历史均值）</div>
        <div class="source-stack">
          ${sources.map((s, idx) => `<div class="source-seg" style="width:${Math.max(2, Number(s.ratio || 0))}%;background:${palette[idx % palette.length]};" title="${esc(s.name)} ${s.ratio}%"></div>`).join('')}
        </div>
        <div class="source-bar">
          ${sources.map((s, idx) => `
            <span class="pill">
              <i class="src-dot" style="background:${palette[idx % palette.length]};"></i>
              <strong>${esc(s.name)}</strong> ${s.ratio}%
              ${s.diff !== null && s.diff !== undefined ? `<em class="${s.diff >= 0 ? 'diff-up' : 'diff-down'}">${s.diff >= 0 ? '+' : ''}${s.diff}%</em>` : ''}
            </span>
          `).join('')}
        </div>
      </div>
    ` : ''}
    ${(showFrom.length > 0 || inspire.length > 0) ? `
      <div class="kw-section">
        ${showFrom.length > 0 ? `
          <div class="kw-row">
            <span class="muted">看前搜来源词：</span>
            ${showFrom.map((k) => `<span class="kw-pill">${esc(k.keyword)} <strong>${k.ratio}%</strong></span>`).join('')}
          </div>
        ` : ''}
        ${inspire.length > 0 ? `
          <div class="kw-row">
            <span class="muted">看后激发搜：</span>
            ${inspire.map((k) => `<span class="kw-pill kw-inspire">🔍 ${esc(k.keyword)} <strong>${k.ratio}%</strong></span>`).join('')}
          </div>
        ` : ''}
      </div>
    ` : `<div class="muted" style="font-size:11px;margin-bottom:8px;">搜索词明细：该作品暂无搜索流量词（产生搜索曝光后同步自动展示）。</div>`}
  `;
}

function renderMediaQaBox(work, localVideos = []) {
  const qa = work?.media_qa?.report ? work.media_qa : null;
  const specs = qa?.techSpecs;
  return `
    <div class="media-qa-box">
      <div class="qa-head">
        <span class="section-mini-title" style="margin:0;">🎬 本地原片关联 & 多模态视听质检</span>
        ${qa ? `<span class="score-badge badge-hot">综合 ${qa.report.overall_score} · 画面 ${qa.report.visual_score} · 配音 ${qa.report.audio_score}</span>` : ''}
      </div>
      <div class="qa-bind-row">
        <select id="qa-video-select">
          <option value="">选择本地视频目录下的成片 (${localVideos.length})</option>
          ${localVideos.map((v) => `<option value="${esc(v.path)}" ${work.local_video_path === v.path ? 'selected' : ''}>${esc(v.name)} (${v.sizeMb}MB)</option>`).join('')}
        </select>
        <button type="button" class="btn btn-xs" id="btn-bind-video" data-aweme-id="${esc(work.aweme_id)}">绑定原片</button>
        <button type="button" class="btn btn-xs btn-accent" id="btn-run-qa" data-aweme-id="${esc(work.aweme_id)}">🔍 多模态视听质检</button>
      </div>
      ${work.local_video_path ? `<div class="muted" style="font-size:11px;margin-top:4px;word-break:break-all;">已绑定：${esc(work.local_video_path)}</div>` : ''}
      ${qa ? `
        <div class="qa-specs">
          <span class="pill">${specs?.width || 0}×${specs?.height || 0} ${specs?.isVertical ? '竖屏✓' : '非竖屏⚠'}</span>
          <span class="pill">${specs?.fps || 0} fps</span>
          <span class="pill">${specs?.durationSec || 0}s</span>
          ${specs?.meanVolumeDb !== null && specs?.meanVolumeDb !== undefined ? `<span class="pill">响度 ${specs.meanVolumeDb} dB</span>` : ''}
          <span class="pill">${esc(qa.engine || '多模态质检')}</span>
        </div>
        <div class="review-block"><span>前3秒画面与安全区：</span>${esc(qa.report.hook_visual_check)}</div>
        <div class="review-block"><span>配音与英文/数字发音：</span>${esc(qa.report.audio_pronunciation_check)}</div>
        ${qa.report.dropoff_frame_diagnosis ? `<div class="review-block"><span>关键帧/流失点诊断：</span>${esc(qa.report.dropoff_frame_diagnosis)}</div>` : ''}
        ${qa.report.fix_actions ? `<div class="review-block highlight-mm"><span>剪辑返工清单：</span>\n${esc(qa.report.fix_actions)}</div>` : ''}
      ` : ''}
    </div>
  `;
}

function renderMyWorks() {
  const d = state.data;
  const allWorks = d.works || [];
  const visibleWorks = state.showArchivedWorks ? allWorks : allWorks.slice(0, 3);
  const archivedCount = Math.max(0, allWorks.length - 3);
  const selected = visibleWorks.find((w) => w.aweme_id === state.selectedWorkId) || visibleWorks[0];

  return `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">近 3 条聚焦作品</div>
        <div class="kpi-value">${d.summary.recentCount} <span class="kpi-mini">${archivedCount > 0 ? `（已隐藏早期 ${archivedCount} 条）` : ''}</span></div>
        <div class="kpi-sub">仅统计我自己的账号作品</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">近 3 条播放量</div>
        <div class="kpi-value">${fmtNum(d.summary.recentPlays)}</div>
        <div class="kpi-sub">近 3 条净涨粉 +${fmtNum(d.summary.recentFollowers)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">近 3 条收藏 / 平均完播</div>
        <div class="kpi-value">${fmtNum(d.summary.recentCollects)} <span class="kpi-mini">/ ${d.summary.recentAvgFinish}%</span></div>
        <div class="kpi-sub">AI 工具/科普核心含金量指标</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">外部拆解库 / 评论待办</div>
        <div class="kpi-value">${d.summary.externalBreakdownCount} <span class="kpi-mini">条拆解</span></div>
        <div class="kpi-sub">询单 ${d.summary.leadComments} · 提问选题 ${d.summary.questionComments}</div>
      </div>
    </div>

    <div class="two-col">
      <div class="panel">
        <div class="panel-head">
          <h3>我的作品表现（默认仅展示最近 3 条）</h3>
          ${archivedCount > 0 ? `
            <button class="btn btn-xs" id="btn-toggle-archive">
              ${state.showArchivedWorks ? `收起早期作品（隐藏 ${archivedCount} 条）` : `展开早期历史作品（+${archivedCount} 条）`}
            </button>
          ` : '<span class="muted">最新排序</span>'}
        </div>
        ${visibleWorks.length === 0 ? '<div class="empty-box">暂无自家作品数据，请点击顶部「扫码登录」后「同步我的作品」。</div>' : `
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>评级</th>
                  <th>我的作品标题</th>
                  <th>播放</th>
                  <th>收藏率</th>
                  <th>5s/总完播</th>
                </tr>
              </thead>
              <tbody>
                ${visibleWorks.map((w, idx) => `
                  <tr class="${w.aweme_id === state.selectedWorkId ? 'row-active' : ''}" data-select-work="${esc(w.aweme_id)}">
                    <td><span class="grade grade-${esc(w.diagnosis.grade)}">${esc(w.diagnosis.grade)}</span></td>
                    <td>
                      <div class="work-title">${idx >= 3 ? '<span class="pill">早期</span>' : ''}${esc(w.title)}</div>
                      <div class="work-meta">${esc(w.category)} · ${fmtDate(w.publish_time)} ${w.is_demo ? '<span class="pill-demo">示例</span>' : ''}</div>
                    </td>
                    <td>${fmtNum(w.play_count)}</td>
                    <td><strong>${w.diagnosis.metrics.collectRate}%</strong></td>
                    <td>${w.five_sec_rate || '-'}% / ${w.finish_rate || '-'}%</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>

      <div class="panel">
        <div class="panel-head">
          <h3>官方留存 / 流量分析 & 工作台原地复盘</h3>
          ${selected ? `<button class="btn btn-sm btn-primary" data-inline-review="${esc(selected.aweme_id)}">⚡ 工作台内一键复盘</button>` : ''}
        </div>
        ${selected ? (() => {
          const latestReview = (d.reviews || []).find((r) => String(r.aweme_id) === String(selected.aweme_id));
          const hasRet = Array.isArray(selected.retention_curve) && selected.retention_curve.length >= 2;
          const activeMode = state.chartMode === 'retention' && !hasRet && (selected.official_trend?.length >= 2) ? 'trend' : state.chartMode;
          return `
          <div class="selected-title">${esc(selected.title)}</div>
          <div class="chart-switch">
            <button class="chip ${activeMode === 'retention' ? 'chip-active' : ''}" data-chart-mode="retention">📉 秒级留存曲线${hasRet ? ` (${selected.retention_curve.length}s)` : ''}</button>
            <button class="chip ${activeMode === 'trend' ? 'chip-active' : ''}" data-chart-mode="trend">📈 分时播放趋势</button>
          </div>
          ${activeMode === 'retention' ? renderRetentionSvg(selected) : renderOfficialTrendSvg(selected)}
          ${renderTrafficAndSearchPanel(selected)}
          ${renderMediaQaBox(selected, d.localVideos || [])}
          <div class="diag-list">
            ${selected.diagnosis.flags.map((f) => `
              <div class="diag-item diag-${esc(f.type)}">
                <strong>${esc(f.label)}</strong>：${esc(f.detail)}
              </div>
            `).join('') || '<div class="muted">同步完播与互动数据后自动生成基础指标诊断。</div>'}
          </div>
          ${latestReview ? `
            <div class="review-card boom-card" style="margin-top:12px;">
              <div class="review-head">
                <strong>工作台深度复盘报告（原地直出）</strong>
                <div class="btn-group">
                  <span class="score-badge badge-hot">${latestReview.score || 85} 分</span>
                  <button class="btn btn-xs" data-review-topic="${latestReview.id}">+ 转入选题池</button>
                </div>
              </div>
              <div class="review-block"><span>盘面与曲线归因：</span>\n${esc(latestReview.diagnosis_summary)}</div>
              ${latestReview.hook_analysis ? `<div class="review-block"><span>黄金前3秒诊断：</span>\n${esc(latestReview.hook_analysis)}</div>` : ''}
              ${latestReview.action_items ? `<div class="review-block highlight-mm"><span>下期可执行动作：</span>\n${esc(latestReview.action_items)}</div>` : ''}
            </div>
          ` : `<div class="empty-box" style="margin-top:10px;padding:12px;">点击右上角「⚡ 工作台内一键复盘」，无需复制粘贴即可在此直接生成完整复盘方案。</div>`}
          `;
        })() : '<div class="empty-box">请先选择一条作品</div>'}
      </div>
    </div>
  `;
}

function renderMyReviews() {
  const reviews = state.data.reviews || [];
  const works = (state.data.works || []).slice(0, 10);
  return `
    <div class="two-col">
      <div class="panel">
        <div class="panel-head">
          <h3>我的作品复盘归档（仅自家账号）</h3>
          <span class="muted">他人作品拆解请前往「他人作品拆解」标签页</span>
        </div>
        ${reviews.length === 0 ? '<div class="empty-box">暂无自家复盘记录。</div>' : `
          <div class="card-stack">
            ${reviews.map((r) => `
              <div class="review-card">
                <div class="review-head">
                  <strong>${esc(r.work_title)}</strong>
                  <div class="btn-group">
                    <span class="score-badge">${r.score || 80} 分</span>
                    <button class="btn btn-xs" data-review-topic="${r.id}">+ 转入选题池</button>
                    <button class="btn btn-xs btn-danger" data-del-review="${r.id}">删除</button>
                  </div>
                </div>
                <div class="review-block"><span>核心诊断：</span>${esc(r.diagnosis_summary)}</div>
                ${r.hook_analysis ? `<div class="review-block"><span>前3秒钩子：</span>${esc(r.hook_analysis)}</div>` : ''}
                ${r.multimodal_notes ? `<div class="review-block highlight-mm"><span>多模态看片：</span>${esc(r.multimodal_notes)}</div>` : ''}
                ${r.action_items ? `<div class="review-block"><span>下期动作：</span>${esc(r.action_items)}</div>` : ''}
                <div class="muted" style="margin-top:6px;">${fmtDate(r.created_at)}</div>
              </div>
            `).join('')}
          </div>
        `}
      </div>

      <div class="panel">
        <div class="panel-head"><h3>新增我的作品复盘笔记</h3></div>
        <form id="review-form" class="form-stack">
          <label>关联我的作品
            <select name="aweme_id">
              <option value="">不绑定特定作品</option>
              ${works.map((w) => `<option value="${esc(w.aweme_id)}">${esc(w.title.slice(0, 36))}</option>`).join('')}
            </select>
          </label>
          <label>复盘标题 <input name="work_title" required placeholder="例如：本地AI做PPT实测视频复盘" /></label>
          <label>核心数据与流量曲线诊断 <textarea name="diagnosis_summary" rows="3" required placeholder="官方流量来源、完播、收藏率卡点分析..."></textarea></label>
          <label>多模态看片/听音观察 <textarea name="multimodal_notes" rows="2" placeholder="画面构图、前3秒视觉冲击、字幕/配音节奏..."></textarea></label>
          <label>下期改进动作 <textarea name="action_items" rows="2" placeholder="下一条视频要改的具体动作..."></textarea></label>
          <button type="submit" class="btn btn-primary">保存到我的复盘台</button>
        </form>
      </div>
    </div>
  `;
}

function renderExternalBreakdowns() {
  const extList = state.data.externalBreakdowns || [];
  const benches = state.data.benchmarks || [];
  const benchVideos = state.data.benchmarkVideos || [];

  return `
    <div class="panel" style="margin-bottom:14px;">
      <div class="panel-head">
        <h3>粘贴他人作品链接 / 抖音分享口令 → 一键拆解复盘（与我的作品完全隔离）</h3>
        <span class="muted">支持 v.douyin.com 短链口令或 www.douyin.com/video/...</span>
      </div>
      <form id="ext-parse-form" class="ext-form">
        <input name="input" required placeholder="直接粘贴抖音复制出来的整段分享口令或视频链接，例如：7.43 复制打开抖音... https://v.douyin.com/xxxx/" />
        <select name="category">
          <option value="AI工具">AI工具</option>
          <option value="AI科普">AI科普</option>
          <option value="AI资讯">AI资讯</option>
        </select>
        <button type="submit" class="btn btn-primary">抓取并拆解他人作品</button>
      </form>
    </div>

    <div class="two-col">
      <div class="panel">
        <div class="panel-head">
          <h3>他人爆款单品拆解库 (${extList.length})</h3>
          <span class="muted">提炼钩子句式、藏赞比与评论区未满足痛点</span>
        </div>
        <div class="card-stack">
          ${extList.map((item) => `
            <div class="review-card boom-card">
              <div class="review-head">
                <div class="ext-author-meta">
                  <span class="pill">${esc(item.category)}</span>
                  <strong>@${esc(item.author_name || '外部创作者')}</strong>
                  <span class="muted">粉丝 ${fmtNum(item.author_followers)}</span>
                  ${item.is_demo ? '<span class="pill-demo">示例</span>' : ''}
                </div>
              </div>
              <div class="selected-title" style="margin:4px 0;">《${esc(item.title)}》</div>
              <div class="ext-actions">
                <button class="btn btn-xs" data-extract-transcript="${item.id}">${item.transcript ? '🎙️ 重提逐字稿' : '🎙️ 提取口播稿'}</button>
                <button class="btn btn-xs btn-primary" data-inline-ext="${item.id}">⚡ 原地深度拆解</button>
                <button class="btn btn-xs" data-ext-topic="${item.id}">+ 转入选题池</button>
                <button class="btn btn-xs btn-danger" data-del-ext="${item.id}">删除</button>
              </div>
              <div class="muted">
                赞 <strong>${fmtNum(item.digg_count)}</strong> · 藏 <strong>${fmtNum(item.collect_count)}</strong> · 评 <strong>${fmtNum(item.comment_count)}</strong> · 转 <strong>${fmtNum(item.share_count)}</strong>
                ${item.auto_metrics?.engagementTag ? ` · <span class="badge-niche">${esc(item.auto_metrics.engagementTag)}</span>` : ''}
              </div>
              ${state.pendingAudioTasks[item.id] ? `
                <div class="media-qa-box" style="margin-top:8px;">
                  <div class="qa-head" style="margin-bottom:4px;">
                    <strong>🎙️ 全片音频已就绪（${state.pendingAudioTasks[item.id].segmentCount || 1} 段 · ${(state.pendingAudioTasks[item.id].audioBytes / 1024).toFixed(1)} KB）· 免 API Key 完整听音</strong>
                    <div class="btn-group">
                      ${state.canSendMessage ? `<button type="button" class="btn btn-xs btn-primary" data-send-audio-agent="${item.id}">🤖 交给当前 AI 完整听音转写</button>` : ''}
                      <button type="button" class="btn btn-xs" data-copy-audio-prompt="${item.id}">📋 复制完整听音指令</button>
                    </div>
                  </div>
                  <div class="muted">首段音频：${esc(state.pendingAudioTasks[item.id].audioPath)}（点击按钮后，当前对话 AI 会逐段听写并拼接完整逐字稿写回此卡片）</div>
                </div>
              ` : ''}
              ${item.transcript ? `
                <details class="transcript-box" open>
                  <summary>
                    <span>🎙️ 口播逐字稿（${item.transcript.length} 字 · ${esc(item.transcript_source || '自动提取')}）</span>
                    <button type="button" class="btn btn-xs" data-copy-transcript="${item.id}">📋 复制逐字稿</button>
                  </summary>
                  <pre class="transcript-body">${esc(item.transcript)}</pre>
                </details>
              ` : ''}
              ${item.hook_breakdown ? `<div class="review-block" style="margin-top:6px;"><span>黄金前3秒拆解：</span>${esc(item.hook_breakdown)}</div>` : ''}
              ${item.structure_breakdown ? `<div class="review-block"><span>全片结构拆解：</span>${esc(item.structure_breakdown)}</div>` : ''}
              ${item.my_adaptation_plan ? `<div class="review-block highlight-mm"><span>我方像素级借力方案：</span>${esc(item.my_adaptation_plan)}</div>` : ''}
              ${(item.top_comments || []).length > 0 ? `
                <div class="reply-draft">
                  <strong>他评论区的高赞痛点（可截流选题）：</strong>
                  ${item.top_comments.slice(0, 3).map((c) => `<div>· @${esc(c.user)}（赞${c.digg}）：${esc(c.text)}</div>`).join('')}
                </div>
              ` : ''}
            </div>
          `).join('') || '<div class="empty-box">还没有拆解过别人的作品，把任意抖音视频链接贴到上方即可一键拆解</div>'}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <h3>长期对标账号雷达（主页爆款监控）</h3>
        </div>
        <form id="bench-form" class="inline-form">
          <input name="nickname" placeholder="对标昵称" required />
          <input name="profile_url" placeholder="主页 https://www.douyin.com/user/..." required />
          <select name="niche_tag">
            <option value="AI工具">AI工具</option>
            <option value="AI科普">AI科普</option>
            <option value="AI资讯">AI资讯</option>
          </select>
          <button type="submit" class="btn btn-sm">添加</button>
        </form>
        <div class="card-stack" style="margin-top:10px;">
          ${benches.map((b) => `
            <div class="bench-card">
              <div class="review-head">
                <div>
                  <strong>${esc(b.nickname)}</strong>
                  <span class="pill">${esc(b.niche_tag)}</span>
                  ${b.is_demo ? '<span class="pill-demo">示例</span>' : ''}
                </div>
                <div class="btn-group">
                  <button class="btn btn-xs btn-accent" data-scan-bench="${b.id}" data-url="${esc(b.profile_url)}">低频巡检</button>
                  <button class="btn btn-xs btn-danger" data-del-bench="${b.id}">删除</button>
                </div>
              </div>
              <div class="muted">粉丝 ${fmtNum(b.follower_count)} · 中位赞 ${fmtNum(b.median_digg)}</div>
            </div>
          `).join('')}
          ${benchVideos.slice(0, 5).map((v) => `
            <div class="review-card">
              <div class="review-head">
                <strong>${esc(v.title)}</strong>
                <span class="score-badge ${Number(v.boom_ratio) >= 3 ? 'badge-hot' : ''}">${v.boom_ratio}x 爆款</span>
              </div>
              <div class="muted">赞 ${fmtNum(v.digg_count)} · 藏 ${fmtNum(v.collect_count)} · 评 ${fmtNum(v.comment_count)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;
}

function renderComments() {
  const all = state.data.comments || [];
  const filtered = state.commentBucket === 'all'
    ? all
    : all.filter((c) => c.bucket === state.commentBucket);

  const bucketLabels = {
    all: `全部 (${all.length})`,
    lead: `高意向询单 (${all.filter((c) => c.bucket === 'lead').length})`,
    question: `高频提问→选题 (${all.filter((c) => c.bucket === 'question').length})`,
    debate: `争议/神评 (${all.filter((c) => c.bucket === 'debate').length})`,
    normal: `普通 (${all.filter((c) => c.bucket === 'normal').length})`,
  };

  return `
    <div class="panel">
      <div class="panel-head">
        <h3>我的评论区矿山（AI 赛道 4 桶自动分流）</h3>
        <div class="filter-bar">
          ${Object.entries(bucketLabels).map(([k, label]) => `
            <button class="chip ${state.commentBucket === k ? 'chip-active' : ''}" data-bucket="${k}">${label}</button>
          `).join('')}
        </div>
      </div>
      ${filtered.length === 0 ? '<div class="empty-box">该分类暂无评论</div>' : `
        <div class="card-stack">
          ${filtered.map((c) => `
            <div class="comment-card ${c.pinned ? 'boom-card' : ''}">
              <div class="comment-top">
                <div class="ext-author-meta">
                  <span class="bucket-tag bucket-${esc(c.bucket)}">${esc(c.bucket)}</span>
                  <strong>@${esc(c.author_name)}</strong>
                  <span class="muted">赞 ${c.digg_count} · ${fmtDate(c.create_time)}</span>
                  ${c.pinned ? '<span class="score-badge badge-hot">📌 已置顶</span>' : ''}
                  ${c.replied ? '<span class="pill" style="color:var(--ok);">✓ 已回复</span>' : ''}
                </div>
                <div class="btn-group">
                  <button class="btn btn-xs" data-to-topic="${esc(c.comment_id)}">+ 转为下期选题</button>
                </div>
              </div>
              <div class="comment-body">${esc(c.content)}</div>
              ${c.work_title ? `<div class="muted" style="margin-top:4px;">来源我的作品：${esc(c.work_title)}</div>` : ''}
              <div class="comment-reply-box">
                <textarea class="reply-textarea" rows="2" data-reply-input="${esc(c.comment_id)}" placeholder="先点击「✨ AI拟稿」或手工输入回复内容，审核无误后再点击发送...">${esc(c.reply_draft || '')}</textarea>
                <div class="ext-actions" style="margin:6px 0 0 0;">
                  <button type="button" class="btn btn-xs" data-gen-draft="${esc(c.comment_id)}">✨ AI拟稿</button>
                  <button type="button" class="btn btn-xs" data-save-draft="${esc(c.comment_id)}">💾 保存草稿</button>
                  <button type="button" class="btn btn-xs btn-primary" data-send-reply="${esc(c.comment_id)}">${c.replied ? '📤 再次回复' : '📤 审核后发送'}</button>
                  <button type="button" class="btn btn-xs btn-accent" data-pin-comment="${esc(c.comment_id)}">${c.pinned ? '📌 已置顶' : '📌 置顶评论'}</button>
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      `}
    </div>
  `;
}

function renderTopics() {
  const topics = state.data.topics || [];
  const localVideos = state.data.localVideos || [];
  const check = state.precheckResult;
  const tf = state.topicForm;
  return `
    <div class="two-col">
      <div class="panel">
        <div class="panel-head">
          <h3>${tf.id ? `✏️ 编辑已有选题 (#${tf.id})` : 'AI 赛道自动填表 · 发前体检 · 半自动发稿'}</h3>
          ${tf.id ? '<button type="button" id="btn-cancel-edit-topic" class="btn btn-xs">✕ 取消编辑 / 切换新建</button>' : ''}
        </div>
        ${tf.id ? `<div class="diag-item diag-info" style="margin-bottom:10px;">正在修改队列中的选题，可自由改标题、钩子、分镜或绑定成片，改完点击下方 <strong>「💾 保存修改」</strong> 即可原地更新。</div>` : ''}
        <form id="topic-form" class="form-stack">
          <div class="media-qa-box" style="margin-bottom:2px;">
            <div class="qa-head" style="margin-bottom:6px;">
              <span class="section-mini-title" style="margin:0;">🎬 第 1 步：选择本地成片 → 一键自动填满标题/钩子/话题</span>
            </div>
            <div class="qa-bind-row">
              <select id="video-picker">
                <option value="">-- 选择本地视频目录下的成片（共 ${localVideos.length} 个，可用 DOUYIN_VIDEO_DIR 指定目录）--</option>
                ${localVideos.map((v) => `<option value="${esc(v.path)}" ${tf.video_path === v.path ? 'selected' : ''}>[${esc(v.folder)}] ${esc(v.name)} (${v.sizeMB ?? v.sizeMb ?? 0} MB)</option>`).join('')}
              </select>
              <button type="button" id="btn-autofill-video" class="btn btn-xs btn-primary">✨ 读片自动填表</button>
            </div>
            <div class="row-2" style="margin-top:8px;">
              <label>视频路径（选片自动带入，也可手贴）
                <input name="video_path" id="video-path-input" value="${esc(tf.video_path)}" placeholder="./videos/my_project/final.mp4" />
              </label>
              <label>定时发布时间（可选，留空即时）
                <input name="schedule_time" value="${esc(tf.schedule_time)}" placeholder="2026-12-06 18:30" />
              </label>
            </div>
          </div>
          <label>
            <span class="label-with-btn">
              <span>视频标题（抖音限 30 字，没成片也可输入一句想法点右侧扩写）</span>
              <button type="button" id="btn-autofill-idea" class="btn btn-xs">✨ 一句话AI扩写</button>
            </span>
            <input name="title" required value="${esc(tf.title)}" placeholder="选上方成片点「✨ 读片自动填表」，或敲几个字点「✨ 一句话AI扩写」" />
          </label>
          <div class="row-2">
            <label>细分方向
              <select name="category">
                ${['AI工具', 'AI科普', 'AI资讯'].map((c) => `<option value="${c}" ${tf.category === c ? 'selected' : ''}>${c}</option>`).join('')}
              </select>
            </label>
            <label>状态
              <select name="status">
                ${[['idea', '灵感选题'], ['scripting', '写稿中'], ['ready', '待发稿/存草稿'], ['published', '已发布']].map(([v, l]) => `<option value="${v}" ${tf.status === v ? 'selected' : ''}>${l}</option>`).join('')}
              </select>
            </label>
          </div>
          <div class="row-2">
            <label>目标视频时长（快捷档位）
              <select id="duration-preset-select">
                ${[
                  [30, '30 秒（短平快爆点）'],
                  [45, '45 秒（紧凑干货）'],
                  [60, '60 秒（标准口播）'],
                  [90, '90 秒（深度实测）'],
                  [120, '120 秒（2 分钟教程）'],
                  [180, '180 秒（3 分钟长科普）'],
                  [300, '300 秒（5 分钟深度长片）'],
                ].map(([sec, label]) => `<option value="${sec}" ${Number(tf.target_duration_sec || 60) === sec ? 'selected' : ''}>${label}</option>`).join('')}
                <option value="custom" ${![30, 45, 60, 90, 120, 180, 300].includes(Number(tf.target_duration_sec || 60)) ? 'selected' : ''}>自定义秒数（右侧精确输入）</option>
              </select>
            </label>
            <label>自定义目标时长（秒，15–600 可任意填）
              <input name="target_duration_sec" id="target-duration-input" type="number" min="15" max="600" step="5" value="${Number(tf.target_duration_sec || 60)}" placeholder="例如：75" />
            </label>
          </div>
          <label>前 3 秒黄金钩子 / 作品简介 <textarea name="hook_draft" rows="2" placeholder="自动填表生成，上传时自动填入抖音简介栏...">${esc(tf.hook_draft)}</textarea></label>
          <label>分镜大纲 <textarea name="script_outline" rows="2" placeholder="自动填表生成，也可点击右侧队列「📝 生成口播全稿」导出工程包">${esc(tf.script_outline)}</textarea></label>
          <label>话题标签 <input name="hashtags" value="${esc(tf.hashtags)}" /></label>
          <div class="btn-group">
            <button type="button" id="btn-precheck" class="btn">仅做违禁词体检</button>
            <button type="submit" class="btn">${tf.id ? '💾 保存修改' : '保存入选题池'}</button>
            <button type="button" id="btn-gen-plan-from-form" class="btn btn-primary">🎬 按当前方向生成视频方案</button>
            <button type="button" id="btn-pub-review" class="btn">📤 上传填表确认</button>
            <button type="button" id="btn-pub-draft" class="btn btn-accent">💾 存草稿箱</button>
          </div>
        </form>
        ${check ? `
          <div class="precheck-box ${check.passed ? 'precheck-ok' : 'precheck-warn'}">
            <div><strong>体检得分：${check.score} 分</strong> · ${esc(check.summary)}</div>
            ${check.issues.map((i) => `<div class="issue-row">[${esc(i.level)}] ${esc(i.category)}：${esc(i.message)}</div>`).join('')}
          </div>
        ` : ''}
        ${state.generatedPlan ? `
          <div class="media-qa-box" style="margin-top:12px;">
            <div class="qa-head">
              <strong>📋 已生成视频方案（可直接复制新开话题做视频）</strong>
              <button type="button" id="btn-copy-generated-plan" class="btn btn-xs btn-primary">📋 一键复制方案（新开话题）</button>
            </div>
            <div class="muted" style="margin-bottom:6px;">
              引擎：${esc(state.generatedPlan.engine || 'AI编导')} · 目标 ${state.generatedPlan.targetDurationSec || 60} 秒 · ${state.generatedPlan.sceneCount || 0} 个分镜 / ${state.generatedPlan.charCount || 0} 字 · 已导出至：${esc(state.generatedPlan.exportDir || '')}
            </div>
            <textarea id="generated-plan-text" rows="8" readonly style="width:100%;font-family:monospace;font-size:12px;line-height:1.5;">${esc(state.generatedPlan.handoffPrompt || '')}</textarea>
          </div>
        ` : ''}
      </div>

      <div class="panel">
        <div class="panel-head"><h3>我的选题与发稿队列 (${topics.length})</h3></div>
        <div class="card-stack">
          ${topics.map((t) => `
            <div class="review-card">
              <div class="ext-author-meta">
                <span class="pill">${esc(t.category)}</span>
                <span class="pill-status">${esc(t.status)}</span>
                ${t.publish_status ? `<span class="badge-niche">${esc(t.publish_status)}</span>` : ''}
              </div>
              <div class="selected-title" style="margin:4px 0;">${esc(t.title)}</div>
              <div class="ext-actions">
                <button class="btn btn-xs" data-edit-topic="${t.id}">✏️ 编辑</button>
                <button class="btn btn-xs" data-gen-script="${t.id}">📝 生成方案</button>
                <button class="btn btn-xs btn-primary" data-copy-topic-plan="${t.id}">📋 复制方案</button>
                ${t.video_path ? `<button class="btn btn-xs" data-topic-pub="${t.id}" data-mode="review">📤 填表确认</button><button class="btn btn-xs btn-accent" data-topic-pub="${t.id}" data-mode="draft">💾 存草稿</button>` : ''}
                <button class="btn btn-xs btn-danger" data-del-topic="${t.id}">删除</button>
              </div>
              ${t.hook_draft ? `<div class="review-block"><span>前3秒钩子：</span>${esc(t.hook_draft)}</div>` : ''}
              ${t.script_outline ? `<div class="review-block"><span>口播稿/大纲：</span>${esc(t.script_outline)}</div>` : ''}
              ${t.export_dir ? `<div class="review-block highlight-mm"><span>🎬 已导出视频工程包：</span>${esc(t.export_dir)}（含 口播全稿.md / 配音纯文本.txt / storyboard.json）</div>` : ''}
              ${t.video_path ? `<div class="muted" style="margin-top:4px;">绑定成片：${esc(t.video_path)}${t.schedule_time ? ` · 定时 ${esc(t.schedule_time)}` : ''}</div>` : ''}
              <div class="muted" style="margin-top:4px;">来源：${esc(t.source)} · 体检 ${t.precheck_score || '-'} 分 · ${esc(t.hashtags)}</div>
            </div>
          `).join('') || '<div class="empty-box">选题池为空，可从「他人作品拆解」或「评论区矿山」一键转入</div>'}
        </div>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById('app');
  if (!state.data) {
    root.innerHTML = `<div class="loading-screen">正在连接抖音运营工作台...</div>`;
    return;
  }
  const auth = state.data.auth || {};
  const tabs = [
    ['my_works', '我的作品（近3条）'],
    ['my_reviews', '我的复盘台'],
    ['external', '他人作品拆解'],
    ['comments', '评论区矿山'],
    ['topics', '选题与发稿'],
  ];

  let bodyHtml = '';
  if (state.tab === 'my_works') bodyHtml = renderMyWorks();
  else if (state.tab === 'my_reviews') bodyHtml = renderMyReviews();
  else if (state.tab === 'external') bodyHtml = renderExternalBreakdowns();
  else if (state.tab === 'comments') bodyHtml = renderComments();
  else bodyHtml = renderTopics();

  root.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div class="brand">
          <div class="brand-dot"></div>
          <div>
            <div class="brand-title">抖音运营工作台 <span class="badge-niche">AI工具 · 科普 · 资讯</span></div>
            <div class="brand-sub">
              <span class="status-dot ${auth.loggedIn ? 'dot-on' : 'dot-off'}"></span>
              ${auth.loggedIn ? `已连接创作者中心${auth.nickname ? `（${esc(auth.nickname)}）` : ''}` : '未连接抖音（可先体验示例或扫码登录）'}
              · 模式：${state.hostMode === 'mcp-app' ? '原生侧栏工作台' : '浏览器工作台'}
            </div>
          </div>
        </div>
        <div class="toolbar">
          <button class="btn btn-sm" id="btn-login">扫码登录</button>
          <button class="btn btn-sm btn-primary" id="btn-sync-works">同步我的作品与曲线</button>
          <button class="btn btn-sm" id="btn-sync-comments">同步评论</button>
          <button class="btn btn-sm" id="btn-toggle-demo">${state.data.hasDemoData ? '清空示例' : '载入示例'}</button>
        </div>
      </header>

      ${state.loadingMsg ? `<div class="banner-loading">${esc(state.loadingMsg)}</div>` : ''}
      ${state.toast ? `<div class="banner-toast">${esc(state.toast)}</div>` : ''}

      <nav class="tabs">
        ${tabs.map(([id, label]) => `
          <button class="tab-btn ${state.tab === id ? 'tab-active' : ''}" data-tab="${id}">${label}</button>
        `).join('')}
      </nav>

      <main class="content">${bodyHtml}</main>
    </div>
  `;

  bindEvents();
}

function bindEvents() {
  document.querySelectorAll('[data-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      state.tab = el.dataset.tab;
      render();
    });
  });

  document.getElementById('btn-login')?.addEventListener('click', () => {
    runAction('正在打开独立 Chrome 窗口，请在弹出的创作者中心扫码登录...', 'open_login');
  });
  document.getElementById('btn-sync-works')?.addEventListener('click', () => {
    runAction('正在从抖音创作者中心同步我的作品及官方分时流量曲线...', 'sync_works');
  });
  document.getElementById('btn-sync-comments')?.addEventListener('click', () => {
    runAction('正在同步近期评论并执行 AI 赛道 4 桶分流...', 'sync_comments');
  });
  document.getElementById('btn-toggle-demo')?.addEventListener('click', () => {
    const mode = state.data.hasDemoData ? 'clear' : 'seed';
    runAction('正在更新示例数据...', 'toggle_demo_data', { mode });
  });

  document.getElementById('btn-toggle-archive')?.addEventListener('click', () => {
    state.showArchivedWorks = !state.showArchivedWorks;
    ensureSelectedWork();
    render();
  });

  document.querySelectorAll('[data-select-work]').forEach((el) => {
    el.addEventListener('click', () => {
      state.selectedWorkId = el.dataset.selectWork;
      render();
    });
  });

  document.querySelectorAll('[data-chart-mode]').forEach((el) => {
    el.addEventListener('click', () => {
      state.chartMode = el.dataset.chartMode;
      render();
    });
  });

  document.getElementById('btn-bind-video')?.addEventListener('click', (e) => {
    const awemeId = e.currentTarget.dataset.awemeId;
    const videoPath = document.getElementById('qa-video-select')?.value || '';
    runAction('正在更新本地原片绑定...', 'bind_work_video', { aweme_id: awemeId, video_path: videoPath });
  });

  document.getElementById('btn-run-qa')?.addEventListener('click', (e) => {
    const awemeId = e.currentTarget.dataset.awemeId;
    const selectedPath = document.getElementById('qa-video-select')?.value || '';
    const work = (state.data.works || []).find((w) => String(w.aweme_id) === String(awemeId));
    const videoPath = selectedPath || work?.local_video_path || '';
    if (!videoPath) {
      showToast('请先在下拉框选择一个本地 .mp4 原片再执行视听质检。');
      return;
    }
    runAction('正在执行 FFprobe 响度体检 + FFmpeg 关键帧抽图 + 原生多模态看片听音质检...', 'run_media_qa', {
      aweme_id: awemeId,
      video_path: videoPath,
    });
  });

  document.querySelectorAll('[data-inline-review]').forEach((el) => {
    el.addEventListener('click', () => {
      runAction('正在工作台内直接执行深度复盘（无需复制粘贴，完成后原地展示）...', 'generate_work_review', {
        aweme_id: el.dataset.inlineReview,
      });
    });
  });

  document.querySelectorAll('[data-review-topic]').forEach((el) => {
    el.addEventListener('click', () => {
      const r = (state.data.reviews || []).find((x) => String(x.id) === String(el.dataset.reviewTopic));
      if (!r) return;
      const baseTitle = String(r.work_title || '').replace(/^【复盘迭代】/, '').slice(0, 24);
      state.topicForm = {
        id: null,
        source: '自家作品复盘',
        title: baseTitle ? `${baseTitle}（下期迭代）` : '',
        category: r.category || 'AI工具',
        status: 'idea',
        hook_draft: String(r.hook_analysis || ''),
        script_outline: String(r.action_items || r.diagnosis_summary || ''),
        hashtags: '#AI工具 #AI科普 #人工智能',
        video_path: '',
        schedule_time: '',
      };
      state.precheckResult = null;
      state.tab = 'topics';
      showToast('已从复盘带入下期选题草稿，可自由修改标题/钩子/大纲后点击「保存入选题池」。');
    });
  });

  document.querySelectorAll('[data-del-review]').forEach((el) => {
    el.addEventListener('click', () => {
      runAction('正在删除复盘记录...', 'delete_review', { id: Number(el.dataset.delReview) });
    });
  });

  document.getElementById('ext-parse-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    runAction('正在抓取该外部作品（如弹出验证码窗口，请在 60 秒内手动滑完，通过后将自动继续）...', 'parse_external_video', {
      input: fd.get('input'),
      category: fd.get('category'),
    });
  });

  document.querySelectorAll('[data-extract-transcript]').forEach((el) => {
    el.addEventListener('click', async () => {
      const id = Number(el.dataset.extractTranscript);
      const res = await runAction('正在提取口播逐字稿（优先抖音官方字幕轨 → FFmpeg 流式抽音）...', 'extract_external_transcript', { id });
      if (res?.result?.needsAgentAudioTranscribe && res.result.agentPrompt) {
        state.pendingAudioTasks[id] = {
          audioPath: res.result.audioPath,
          audioBytes: res.result.audioBytes || 0,
          segmentCount: res.result.segmentCount || 1,
          agentPrompt: res.result.agentPrompt,
        };
        render();
        if (state.canSendMessage && mcpApp) {
          try {
            await mcpApp.sendMessage({ role: 'user', content: [{ type: 'text', text: res.result.agentPrompt }] });
            showToast('✅ 已自动把音频交给当前对话 AI 免费听写，请看主对话区，完成后刷新卡片即可看到逐字稿！');
          } catch {
            showToast('音频已抽取完成，请点卡片下方「🤖 交给当前 AI 听音转写」或「📋 复制听音指令」。');
          }
        }
      } else if (res?.result?.ok) {
        delete state.pendingAudioTasks[id];
        render();
      }
    });
  });

  document.querySelectorAll('[data-send-audio-agent]').forEach((el) => {
    el.addEventListener('click', async () => {
      const id = Number(el.dataset.sendAudioAgent);
      const task = state.pendingAudioTasks[id];
      if (!task?.agentPrompt || !mcpApp) return;
      try {
        await mcpApp.sendMessage({ role: 'user', content: [{ type: 'text', text: task.agentPrompt }] });
        showToast('✅ 已发送给当前对话 AI 听音转写，请查看主对话区！');
      } catch {
        const ok = await copyTextSafe(task.agentPrompt);
        showToast(ok ? '已复制听音指令，直接粘贴到对话区发送即可免费听写！' : '发送失败，请点「📋 复制听音指令」。');
      }
    });
  });

  document.querySelectorAll('[data-copy-audio-prompt]').forEach((el) => {
    el.addEventListener('click', async () => {
      const id = Number(el.dataset.copyAudioPrompt);
      const task = state.pendingAudioTasks[id];
      if (!task?.agentPrompt) return;
      const ok = await copyTextSafe(task.agentPrompt);
      showToast(ok ? '✅ 已复制免 Key 听音指令，粘贴到任意 AI 对话窗口发送即可！' : '复制失败，请稍后重试。');
    });
  });

  document.querySelectorAll('[data-copy-transcript]').forEach((el) => {
    el.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const item = (state.data.externalBreakdowns || []).find((x) => String(x.id) === String(el.dataset.copyTranscript));
      if (!item?.transcript) return;
      try {
        await navigator.clipboard.writeText(item.transcript);
        showToast('已复制完整口播逐字稿到剪贴板！');
      } catch {
        showToast('当前环境限制剪贴板写入，请直接展开选中复制。');
      }
    });
  });

  document.querySelectorAll('[data-inline-ext]').forEach((el) => {
    el.addEventListener('click', () => {
      runAction('正在工作台内执行深度像素级拆解（完成后原地刷新卡片）...', 'generate_external_breakdown', {
        id: Number(el.dataset.inlineExt),
      });
    });
  });

  document.querySelectorAll('[data-ext-topic]').forEach((el) => {
    el.addEventListener('click', () => {
      const item = (state.data.externalBreakdowns || []).find((x) => String(x.id) === String(el.dataset.extTopic));
      if (item) {
        runAction('正在根据该外部爆款生成我方选题...', 'external_to_topic', item);
      }
    });
  });

  document.querySelectorAll('[data-del-ext]').forEach((el) => {
    el.addEventListener('click', () => {
      runAction('正在删除外部拆解记录...', 'delete_external_breakdown', { id: Number(el.dataset.delExt) });
    });
  });

  document.querySelectorAll('[data-bucket]').forEach((el) => {
    el.addEventListener('click', () => {
      state.commentBucket = el.dataset.bucket;
      render();
    });
  });

  document.querySelectorAll('[data-to-topic]').forEach((el) => {
    el.addEventListener('click', () => {
      const c = (state.data.comments || []).find((x) => x.comment_id === el.dataset.toTopic);
      if (c) runAction('正在转为选题...', 'comment_to_topic', { content: c.content });
    });
  });

  document.querySelectorAll('[data-gen-draft]').forEach((el) => {
    el.addEventListener('click', () => {
      runAction('正在按 AI 赛道策略生成回复草稿...', 'generate_comment_draft', { comment_id: el.dataset.genDraft });
    });
  });

  document.querySelectorAll('[data-save-draft]').forEach((el) => {
    el.addEventListener('click', () => {
      const cid = el.dataset.saveDraft;
      const ta = document.querySelector(`[data-reply-input="${CSS.escape(cid)}"]`);
      runAction('正在保存审核草稿...', 'save_comment_draft', { comment_id: cid, reply_draft: ta?.value || '' });
    });
  });

  document.querySelectorAll('[data-send-reply]').forEach((el) => {
    el.addEventListener('click', () => {
      const cid = el.dataset.sendReply;
      const ta = document.querySelector(`[data-reply-input="${CSS.escape(cid)}"]`);
      const text = (ta?.value || '').trim();
      if (!text) {
        showToast('请先生成或填写回复内容，审核无误后再发送。');
        return;
      }
      runAction('正在通过抖音创作者中心单条发送已审核回复...', 'send_comment_reply', {
        comment_id: cid,
        reply_text: text,
      });
    });
  });

  document.querySelectorAll('[data-pin-comment]').forEach((el) => {
    el.addEventListener('click', () => {
      runAction('正在通过抖音创作者中心置顶该条评论...', 'pin_comment', { comment_id: el.dataset.pinComment });
    });
  });

  document.getElementById('review-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    runAction('正在保存自家复盘...', 'save_review', {
      aweme_id: fd.get('aweme_id'),
      work_title: fd.get('work_title'),
      diagnosis_summary: fd.get('diagnosis_summary'),
      multimodal_notes: fd.get('multimodal_notes'),
      action_items: fd.get('action_items'),
      score: 84,
    });
  });

  document.getElementById('bench-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    runAction('正在添加对标账号...', 'add_benchmark', {
      nickname: fd.get('nickname'),
      profile_url: fd.get('profile_url'),
      niche_tag: fd.get('niche_tag'),
    });
  });

  document.querySelectorAll('[data-scan-bench]').forEach((el) => {
    el.addEventListener('click', () => {
      runAction('正在低频巡检该对标账号（如弹出验证码窗口，请在 60 秒内手动滑完，通过后将自动继续）...', 'scan_benchmark', {
        benchmark_id: Number(el.dataset.scanBench),
        profile_url: el.dataset.url,
      });
    });
  });

  document.querySelectorAll('[data-del-bench]').forEach((el) => {
    el.addEventListener('click', () => {
      runAction('正在删除对标账号...', 'delete_benchmark', { id: Number(el.dataset.delBench) });
    });
  });

  document.getElementById('btn-precheck')?.addEventListener('click', async () => {
    const form = document.getElementById('topic-form');
    const fd = new FormData(form);
    const res = await runAction('正在执行发前体检...', 'run_precheck', {
      title: fd.get('title'),
      hook: fd.get('hook_draft'),
      script: fd.get('script_outline'),
      hashtags: fd.get('hashtags'),
    });
    if (res?.precheck) {
      state.precheckResult = res.precheck;
      render();
    }
  });

  const syncTopicFormFromDom = () => {
    const form = document.getElementById('topic-form');
    if (!form) return;
    const fd = new FormData(form);
    state.topicForm = {
      ...state.topicForm,
      title: String(fd.get('title') || ''),
      category: String(fd.get('category') || 'AI工具'),
      status: String(fd.get('status') || 'idea'),
      target_duration_sec: Math.max(15, Math.min(600, Math.round(Number(fd.get('target_duration_sec') || state.topicForm.target_duration_sec || 60)))),
      hook_draft: String(fd.get('hook_draft') || ''),
      script_outline: String(fd.get('script_outline') || ''),
      hashtags: String(fd.get('hashtags') || '#AI工具 #效率神器 #人工智能'),
      video_path: String(fd.get('video_path') || ''),
      schedule_time: String(fd.get('schedule_time') || ''),
    };
  };

  document.getElementById('duration-preset-select')?.addEventListener('change', (e) => {
    const val = e.target.value;
    const inp = document.getElementById('target-duration-input');
    if (val !== 'custom' && inp) {
      inp.value = val;
      state.topicForm.target_duration_sec = Number(val);
    } else if (val === 'custom' && inp) {
      inp.focus();
      inp.select();
    }
  });

  document.getElementById('target-duration-input')?.addEventListener('input', (e) => {
    const num = Math.round(Number(e.target.value || 0));
    const sel = document.getElementById('duration-preset-select');
    if (num >= 15 && num <= 600) {
      state.topicForm.target_duration_sec = num;
      if (sel) {
        sel.value = [30, 45, 60, 90, 120, 180, 300].includes(num) ? String(num) : 'custom';
      }
    }
  });

  const resetTopicForm = () => {
    state.topicForm = {
      id: null,
      source: '工作台新建',
      title: '',
      category: 'AI工具',
      status: 'idea',
      hook_draft: '',
      script_outline: '',
      hashtags: '#AI工具 #效率神器 #人工智能',
      video_path: '',
      schedule_time: '',
    };
    state.precheckResult = null;
    render();
  };

  document.getElementById('btn-cancel-edit-topic')?.addEventListener('click', () => {
    resetTopicForm();
    showToast('已退出编辑模式，切换为新建选题。');
  });

  document.querySelectorAll('[data-edit-topic]').forEach((el) => {
    el.addEventListener('click', () => {
      const t = (state.data.topics || []).find((x) => String(x.id) === String(el.dataset.editTopic));
      if (!t) return;
      state.topicForm = {
        id: t.id,
        source: t.source || '工作台新建',
        title: t.title || '',
        category: t.category || 'AI工具',
        status: t.status || 'idea',
        hook_draft: t.hook_draft || '',
        script_outline: t.script_outline || '',
        hashtags: t.hashtags || '#AI工具 #效率神器 #人工智能',
        video_path: t.video_path || '',
        schedule_time: t.schedule_time || '',
      };
      state.precheckResult = null;
      showToast(`已载入选题《${(t.title || '').slice(0, 18)}》到左侧，可自由修改后点击「💾 保存修改」。`);
      document.getElementById('topic-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  document.getElementById('topic-form')?.addEventListener('input', syncTopicFormFromDom);
  document.getElementById('topic-form')?.addEventListener('change', syncTopicFormFromDom);

  document.getElementById('video-picker')?.addEventListener('change', (e) => {
    const inp = document.getElementById('video-path-input');
    if (inp && e.target.value) {
      inp.value = e.target.value;
      state.topicForm.video_path = e.target.value;
    }
  });

  const triggerAutofill = async (mode) => {
    syncTopicFormFromDom();
    const vPath = String(state.topicForm.video_path || document.getElementById('video-picker')?.value || '').trim();
    const idea = String(state.topicForm.title || '').trim();
    if (mode === 'video' && !vPath) {
      return showToast('请先在上方下拉框选择一个本地 .mp4 成片！');
    }
    if (mode === 'idea' && !idea) {
      return showToast('请先在标题栏输入一句简短想法（例如：DeepSeek 开源安全红线）！');
    }
    const loadingText = mode === 'video'
      ? '正在读取成片同目录文稿/听取视频口播，自动生成标题、钩子、话题并过体检...'
      : '正在根据你的想法自动扩写标题、钩子、大纲、话题并过体检...';
    const res = await runAction(loadingText, 'autofill_topic_form', {
      video_path: mode === 'video' ? vPath : '',
      idea: mode === 'idea' ? idea : '',
      category: state.topicForm.category,
    });
    if (res?.form) {
      state.topicForm = {
        ...state.topicForm,
        ...res.form,
        schedule_time: state.topicForm.schedule_time || '',
      };
      if (res.precheck) state.precheckResult = res.precheck;
      render();
    }
  };

  document.getElementById('btn-autofill-video')?.addEventListener('click', () => triggerAutofill('video'));
  document.getElementById('btn-autofill-idea')?.addEventListener('click', () => triggerAutofill('idea'));

  const triggerFormPublish = async (mode) => {
    const form = document.getElementById('topic-form');
    const fd = new FormData(form);
    const vPath = String(fd.get('video_path') || '').trim();
    const title = String(fd.get('title') || '').trim();
    if (!title) return showToast('请先填写视频标题');
    if (!vPath) return showToast('请先从下拉框选择或粘贴本地 .mp4 成片路径');
    const label = mode === 'draft'
      ? '正在自动过违禁词体检、上传视频并存入抖音草稿箱...'
      : '正在自动过违禁词体检、上传视频并打开抖音确认页（由你亲自核对发布）...';
    const res = await runAction(label, 'prepare_publish', {
      video_path: vPath,
      title,
      description: fd.get('hook_draft'),
      hashtags: fd.get('hashtags'),
      schedule_time: fd.get('schedule_time'),
      mode,
    });
    if (res?.precheck) {
      state.precheckResult = res.precheck;
      render();
    }
  };

  document.getElementById('btn-pub-review')?.addEventListener('click', () => triggerFormPublish('review'));
  document.getElementById('btn-pub-draft')?.addEventListener('click', () => triggerFormPublish('draft'));

  document.getElementById('btn-gen-plan-from-form')?.addEventListener('click', async () => {
    syncTopicFormFromDom();
    const tf = state.topicForm;
    if (!String(tf.title || '').trim()) {
      return showToast('请先填写视频标题或修改后的方向，再一键生成视频方案！');
    }
    const targetSec = Math.max(15, Math.min(600, Math.round(Number(tf.target_duration_sec || 60))));
    const res = await runAction(`正在按当前修改后的方向生成 ${targetSec} 秒视频方案并导出工程包...`, 'generate_topic_script', {
      ...(tf.id ? { id: tf.id } : {}),
      save_if_new: true,
      title: tf.title,
      category: tf.category,
      target_duration_sec: targetSec,
      hook_draft: tf.hook_draft,
      script_outline: tf.script_outline,
      hashtags: tf.hashtags,
      video_path: tf.video_path,
      schedule_time: tf.schedule_time,
      source: tf.source || '工作台新建',
    });
    if (res?.result?.ok) {
      state.generatedPlan = res.result;
      state.topicForm = {
        ...state.topicForm,
        id: res.result.topicId || state.topicForm.id,
        hook_draft: res.result.hook_draft || state.topicForm.hook_draft,
        script_outline: res.result.script_outline || state.topicForm.script_outline,
        status: 'scripting',
      };
      render();
      document.getElementById('generated-plan-text')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });

  document.getElementById('btn-copy-generated-plan')?.addEventListener('click', async () => {
    const text = state.generatedPlan?.handoffPrompt || document.getElementById('generated-plan-text')?.value || '';
    const ok = await copyTextSafe(text);
    showToast(ok ? '✅ 已复制完整视频方案！现在可以直接新开一个话题粘贴开始做视频。' : '复制失败，请直接在下方方案框内全选复制。');
  });

  document.querySelectorAll('[data-gen-script]').forEach((el) => {
    el.addEventListener('click', async () => {
      syncTopicFormFromDom();
      const targetSec = Math.max(15, Math.min(600, Math.round(Number(state.topicForm.target_duration_sec || 60))));
      const res = await runAction(`正在按 ${targetSec} 秒目标时长生成 AI 赛道视频方案并导出工程包...`, 'generate_topic_script', {
        id: Number(el.dataset.genScript),
        target_duration_sec: targetSec,
      });
      if (res?.result?.ok) {
        state.generatedPlan = res.result;
        render();
        document.getElementById('generated-plan-text')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  });

  document.querySelectorAll('[data-copy-topic-plan]').forEach((el) => {
    el.addEventListener('click', async () => {
      const t = (state.data.topics || []).find((x) => String(x.id) === String(el.dataset.copyTopicPlan));
      if (!t) return;
      const promptText = (state.generatedPlan && Number(state.generatedPlan.topicId) === Number(t.id) && state.generatedPlan.handoffPrompt)
        ? state.generatedPlan.handoffPrompt
        : buildTopicHandoffPrompt(t);
      const ok = await copyTextSafe(promptText);
      showToast(ok ? `✅ 已复制《${(t.title || '').slice(0, 16)}》的做片方案，可直接新开话题粘贴做视频！` : '复制失败，请点「✏️ 编辑」后手动复制。');
    });
  });

  document.querySelectorAll('[data-topic-pub]').forEach((el) => {
    el.addEventListener('click', async () => {
      const t = (state.data.topics || []).find((x) => String(x.id) === String(el.dataset.topicPub));
      if (!t) return;
      const mode = el.dataset.mode || 'review';
      const label = mode === 'draft'
        ? `正在将《${t.title.slice(0, 18)}》上传并存入抖音草稿箱...`
        : `正在将《${t.title.slice(0, 18)}》上传并打开确认页...`;
      const res = await runAction(label, 'prepare_publish', {
        topic_id: t.id,
        video_path: t.video_path,
        title: t.title,
        description: t.hook_draft,
        hashtags: t.hashtags,
        schedule_time: t.schedule_time,
        mode,
      });
      if (res?.precheck) {
        state.precheckResult = res.precheck;
        render();
      }
    });
  });

  document.getElementById('topic-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const editingId = state.topicForm.id;
    const res = await runAction(editingId ? '正在体检并保存修改...' : '正在体检并保存选题...', 'upsert_topic', {
      ...(editingId ? { id: editingId } : {}),
      title: fd.get('title'),
      category: fd.get('category'),
      status: fd.get('status'),
      hook_draft: fd.get('hook_draft'),
      script_outline: fd.get('script_outline'),
      hashtags: fd.get('hashtags'),
      video_path: fd.get('video_path'),
      schedule_time: fd.get('schedule_time'),
      source: state.topicForm.source || '工作台新建',
    });
    if (res?.ok) {
      if (editingId) {
        state.topicForm.id = null;
        state.topicForm.source = '工作台新建';
      }
      if (res?.precheck) state.precheckResult = res.precheck;
      render();
    }
  });

  document.querySelectorAll('[data-del-topic]').forEach((el) => {
    el.addEventListener('click', () => {
      const delId = Number(el.dataset.delTopic);
      if (Number(state.topicForm.id) === delId) {
        state.topicForm.id = null;
      }
      runAction('正在删除选题...', 'delete_topic', { id: delId });
    });
  });
}

async function boot() {
  const inIframe = window.parent !== window;
  if (inIframe) {
    try {
      mcpApp = new App({ name: 'douyin-ops', version: '1.1.0' }, {});
      mcpApp.ontoolresult = (result) => {
        const sc = result?.structuredContent;
        if (sc?.initialTab) state.tab = sc.initialTab;
        if (sc?.state) {
          state.data = sc.state;
          ensureSelectedWork();
          render();
        }
      };
      mcpApp.onhostcontextchanged = (ctx) => {
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      };
      await mcpApp.connect();
      state.hostMode = 'mcp-app';
      const ctx = mcpApp.getHostContext();
      if (ctx?.theme) applyDocumentTheme(ctx.theme);
      if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      const caps = mcpApp.getHostCapabilities();
      state.canSendMessage = Boolean(caps?.message);

      if (!state.data) {
        await runAction('正在加载本地运营数据...', 'get_state');
      }
      return;
    } catch {
      // 降级为浏览器 Web 模式
    }
  }

  state.hostMode = 'web';
  await runAction('正在加载本地运营数据...', 'get_state');
}

boot();
