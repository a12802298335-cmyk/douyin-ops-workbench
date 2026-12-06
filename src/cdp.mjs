/**
 * 抖音创作者平台 & 公开视频浏览器驱动（Playwright-Core + 本机 Chrome/Edge 独立 Profile）
 * 严格遵循风控底线：
 * - 不 kill 用户日常 Chrome，使用独立 data/browser-profile/
 * - 绝不自动绕过验证码/滑块，遇到验证直接提示人工处理
 * - 自家作品直接从创作者中心「作品数据」同步抖音官方自带流量趋势曲线与流量来源
 * - 他人作品支持短链/口令/视频页 URL 解析（XHR + SSR/DOM 双保险）
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { classifyComment, extractDouyinUrl } from './analyzer.mjs';

const BROWSER_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

export function findLocalBrowser() {
  if (process.env.DOUYIN_BROWSER_PATH && fs.existsSync(process.env.DOUYIN_BROWSER_PATH)) {
    return process.env.DOUYIN_BROWSER_PATH;
  }
  for (const p of BROWSER_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function safeParseDouyinJson(rawText = '') {
  // 防止 JS JSON.parse 将抖音 19 位 int64 作品 ID 截断为末尾 000 的浮点数
  const safeText = String(rawText).replace(
    /("(?:id|item_id|aweme_id|group_id)"\s*:\s*)(\d{15,22})(?=[,\}\]])/g,
    '$1"$2"'
  );
  return JSON.parse(safeText);
}

function toPercent(val) {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n <= 1 ? Number((n * 100).toFixed(1)) : Number(n.toFixed(1));
}

function formatTrendLabel(raw = '') {
  const s = String(raw).trim();
  // "2026-12-04 14:00:00" -> "12-04 14h"
  const m = s.match(/(\d{2}-\d{2})\s+(\d{2}):\d{2}/);
  if (m) return `${m[1]} ${m[2]}h`;
  return s.slice(-11);
}

function normalizeTrendPoints(rawList = []) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const pt of rawList) {
    if (!pt || typeof pt !== 'object') continue;
    const label = pt.date_time || pt.date || pt.time_label || pt.hour || pt.x || pt.datetime || pt.time || pt.stat_date || '';
    const val = pt.value ?? pt.play_count ?? pt.vv ?? pt.y ?? pt.count ?? pt.play_cnt;
    if (label !== '' && val !== undefined) {
      out.push({ label: formatTrendLabel(label), play_count: Math.round(Number(val || 0)) });
    }
  }
  // 若超过 12 个小时节点，均匀抽样保留首、峰值、尾共 <=10 个点，保证图表清晰不挤
  if (out.length <= 10) return out;
  const peakIdx = out.reduce((best, cur, i, arr) => (cur.play_count > arr[best].play_count ? i : best), 0);
  const picked = new Set([0, peakIdx, out.length - 1]);
  const step = (out.length - 1) / 7;
  for (let i = 1; i < 7; i++) picked.add(Math.round(i * step));
  return Array.from(picked).sort((a, b) => a - b).map((idx) => out[idx]);
}

function extractTrendFromPayload(payload) {
  if (!payload || typeof payload !== 'object') return [];
  // 1) 优先匹配抖音创作者中心真实接口 /janus/douyin/creator/data/item_analysis/metrics_trend
  const viewMap = payload?.trend_map?.view_count || payload?.data?.trend_map?.view_count;
  if (viewMap && typeof viewMap === 'object') {
    const arr = viewMap['0'] || Object.values(viewMap).find((v) => Array.isArray(v));
    const parsed = normalizeTrendPoints(arr || []);
    if (parsed.length >= 2) return parsed;
  }

  const root = payload.data || payload;
  const direct = normalizeTrendPoints(
    root.trend_list || root.play_trend || root.trends || root.points || root.item_trend || root.list || []
  );
  if (direct.length >= 2) return direct;

  const xArr = root.date_list || root.time_list || root.x_axis || root.dates;
  const yArr = root.play_list || root.vv_list || root.play_count_list || root.values || root.series?.[0]?.data;
  if (Array.isArray(xArr) && Array.isArray(yArr) && xArr.length >= 2 && xArr.length === yArr.length) {
    return normalizeTrendPoints(xArr.map((x, idx) => ({
      date_time: String(x),
      value: Number(yArr[idx] || 0),
    })));
  }
  return [];
}

const TRAFFIC_SOURCE_LABELS = {
  homepage_hot: '推荐页',
  search: '搜索',
  familiar: '关注/朋友页',
  homepage: '个人主页',
  fresh: '同城/附近',
  follow: '关注页',
  poi: '同城POI',
  other: '其他',
};

function normalizeTrafficSources(rawList = []) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .map((s) => {
      const rawKey = String(s.key || s.source_key || '');
      const name = String(s.name || s.source_name || s.label || TRAFFIC_SOURCE_LABELS[rawKey] || rawKey || '其他');
      const rawVal = Number(s.ratio ?? s.percent ?? s.value ?? 0);
      const ratio = rawVal > 0 && rawVal <= 1 ? Number((rawVal * 100).toFixed(1)) : Number(rawVal.toFixed(1));
      const rawDiff = s.history_difference;
      const diff = rawDiff !== undefined && rawDiff !== null && !Number.isNaN(Number(rawDiff))
        ? Number((Math.abs(Number(rawDiff)) <= 1 ? Number(rawDiff) * 100 : Number(rawDiff)).toFixed(1))
        : null;
      return { key: rawKey, name, ratio, diff };
    })
    .filter((s) => s.ratio > 0)
    .sort((a, b) => b.ratio - a.ratio)
    .slice(0, 6);
}

function parseClockToSec(label, fallbackIdx) {
  const m = String(label || '').match(/^(\d{1,2}):(\d{2})$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  return fallbackIdx;
}

function extractRetentionCurve(payload) {
  const trend = payload?.analysis_trend || payload?.data?.analysis_trend;
  const cur = trend?.current_item;
  if (!Array.isArray(cur) || cur.length < 2) return [];
  const sim = Array.isArray(trend?.similar_author) ? trend.similar_author : [];
  const simMap = new Map(sim.map((p) => [String(p.key || ''), toPercent(p.value)]));
  return cur.map((p, idx) => {
    const label = String(p.key || `00:${String(idx).padStart(2, '0')}`);
    const simVal = simMap.has(label) ? simMap.get(label) : (sim[idx] ? toPercent(sim[idx].value) : null);
    return {
      sec: parseClockToSec(label, idx),
      label,
      rate: toPercent(p.value),
      similar_rate: simVal,
    };
  });
}

function extractSearchKeywords(payload) {
  const root = payload?.data || payload || {};
  const mapList = (arr) => (Array.isArray(arr) ? arr : [])
    .map((k) => ({
      keyword: String(k.keyword || k.word || k.query || '').trim(),
      ratio: toPercent(k.percent ?? k.ratio ?? k.value ?? 0),
    }))
    .filter((k) => k.keyword)
    .slice(0, 10);
  return {
    show_from: mapList(root.show_from),
    inspire_search: mapList(root.inspire_search),
  };
}

export class DouyinBrowserDriver {
  constructor(dataDir) {
    this.profileDir = path.join(dataDir, 'browser-profile');
    this.authStatePath = path.join(dataDir, 'auth_meta.json');
    fs.mkdirSync(this.profileDir, { recursive: true });
    this._busy = false;
  }

  getAuthMeta() {
    if (!fs.existsSync(this.authStatePath)) {
      return { loggedIn: false, nickname: '', checkedAt: '', browserPath: findLocalBrowser() || '' };
    }
    try {
      return {
        ...JSON.parse(fs.readFileSync(this.authStatePath, 'utf8')),
        browserPath: findLocalBrowser() || '',
      };
    } catch {
      return { loggedIn: false, nickname: '', checkedAt: '', browserPath: findLocalBrowser() || '' };
    }
  }

  saveAuthMeta(meta) {
    fs.writeFileSync(this.authStatePath, JSON.stringify({
      ...meta,
      checkedAt: new Date().toISOString(),
    }, null, 2), 'utf8');
  }

  async _withContext({ headless = false }, fn) {
    if (this._busy) {
      throw new Error('浏览器任务正在执行中，请等待当前操作完成后再试（防风控并发锁）。');
    }
    const executablePath = findLocalBrowser();
    if (!executablePath) {
      throw new Error('未在本机找到 Chrome 或 Edge 浏览器，请安装 Chrome/Edge 或设置环境变量 DOUYIN_BROWSER_PATH。');
    }
    this._busy = true;
    let context = null;
    try {
      context = await chromium.launchPersistentContext(this.profileDir, {
        executablePath,
        headless,
        viewport: { width: 1366, height: 860 },
        args: [
          '--disable-blink-features=AutomationControlled',
          '--no-first-run',
          '--no-default-browser-check',
        ],
      });
      return await fn(context);
    } finally {
      if (context) {
        await context.close().catch(() => {});
      }
      this._busy = false;
    }
  }

  async _hasCaptchaChallenge(page) {
    if (!page || page.isClosed()) return false;
    return page.evaluate(() => {
      const txt = document.body?.innerText || '';
      if (/验证码|拖动滑块|安全验证|请完成验证|完成拼图|人机验证/.test(txt)) return true;
      const el = document.querySelector(
        'iframe[src*="verify"], iframe[src*="captcha"], [id*="captcha"], [class*="captcha_verify"], [class*="secsdk-captcha"]'
      );
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 40 && rect.height > 40;
    }).catch(() => false);
  }

  /**
   * 遇到人机验证时保留可见窗口并最多等待 maxWaitMs（默认 60 秒）；
   * 一旦检测到验证消失或目标数据已就绪，立刻结束等待并继续后续流程，不死等 60 秒。
   */
  async _waitForManualCaptcha(page, { maxWaitMs = 60000, pollMs = 600, isReady = () => false } = {}) {
    if (isReady()) return { triggered: false, resolved: true, closed: false, waitMs: 0 };
    const initialCaptcha = await this._hasCaptchaChallenge(page);
    if (!initialCaptcha) return { triggered: false, resolved: true, closed: false, waitMs: 0 };

    await page.bringToFront().catch(() => {});
    const start = Date.now();
    const deadline = start + maxWaitMs;

    while (Date.now() < deadline) {
      if (page.isClosed()) {
        return { triggered: true, resolved: false, closed: true, waitMs: Date.now() - start };
      }
      if (isReady()) {
        return { triggered: true, resolved: true, closed: false, waitMs: Date.now() - start };
      }
      const stillHasCaptcha = await this._hasCaptchaChallenge(page);
      if (!stillHasCaptcha) {
        // 验证刚通过，等待页面完成跳转或目标 XHR 返回（一旦就绪立刻跳出，最多缓冲 2.5s）
        const settleDeadline = Date.now() + 2500;
        while (Date.now() < settleDeadline) {
          if (page.isClosed() || isReady()) break;
          await page.waitForTimeout(250).catch(() => {});
        }
        return { triggered: true, resolved: true, closed: false, waitMs: Date.now() - start };
      }
      await page.waitForTimeout(pollMs).catch(() => {});
    }

    return { triggered: true, resolved: false, closed: false, waitMs: Date.now() - start };
  }

  async openLoginWindow(timeoutMs = 180000) {
    return this._withContext({ headless: false }, async (context) => {
      const page = context.pages()[0] || (await context.newPage());
      await page.goto('https://creator.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });

      const deadline = Date.now() + timeoutMs;
      let loggedIn = false;
      let nickname = '';

      while (Date.now() < deadline) {
        if (page.isClosed()) break;
        const url = page.url();
        if (url.includes('/creator-micro/home') || url.includes('/creator-micro/content') || url.includes('/creator-micro/data')) {
          loggedIn = true;
          nickname = await page.evaluate(() => {
            const el = document.querySelector('[class*="name"], [class*="nickname"], [class*="user-name"]');
            return (el?.textContent || '').trim().slice(0, 40);
          }).catch(() => '');
          await page.waitForTimeout(1500);
          break;
        }
        await page.waitForTimeout(1500);
      }

      this.saveAuthMeta({ loggedIn, nickname });
      return {
        loggedIn,
        nickname,
        message: loggedIn
          ? `登录成功并已持久化会话${nickname ? `（账号：${nickname}）` : ''}，后续同步无需重复扫码。`
          : '未在超时时间内检测到登录完成，可再次点击「扫码登录」重试。',
      };
    });
  }

  async checkAuthStatus() {
    const hasCookiesFile = fs.existsSync(path.join(this.profileDir, 'Default', 'Network', 'Cookies'))
      || fs.existsSync(path.join(this.profileDir, 'Default', 'Cookies'));
    if (!hasCookiesFile) {
      const meta = { loggedIn: false, nickname: '', message: '尚未扫码登录抖音创作者中心' };
      this.saveAuthMeta(meta);
      return { ...meta, browserPath: findLocalBrowser() || '' };
    }

    return this._withContext({ headless: true }, async (context) => {
      const page = context.pages()[0] || (await context.newPage());
      await page.goto('https://creator.douyin.com/creator-micro/home', { waitUntil: 'domcontentloaded', timeout: 25000 });
      await page.waitForTimeout(2500);
      const url = page.url();
      const loggedIn = url.includes('/creator-micro/');
      let nickname = '';
      if (loggedIn) {
        nickname = await page.evaluate(() => {
          const el = document.querySelector('[class*="name"], [class*="nickname"], [class*="user-name"]');
          return (el?.textContent || '').trim().slice(0, 40);
        }).catch(() => '');
      }
      this.saveAuthMeta({ loggedIn, nickname });
      return {
        loggedIn,
        nickname,
        browserPath: findLocalBrowser() || '',
        message: loggedIn ? '创作者中心登录态有效' : '登录态已失效，请点击「扫码登录」重新授权',
      };
    });
  }

  /**
   * 同步自家作品 + 直接提取抖音创作者中心自带的官方分时流量曲线（metrics_trend）
   */
  async syncMyWorks(maxCount = 15) {
    return this._withContext({ headless: true }, async (context) => {
      const page = context.pages()[0] || (await context.newPage());
      const workMap = new Map();
      const coverUriToId = new Map();
      let activeDetailItemId = '';

      page.on('response', async (res) => {
        const url = res.url();
        const ct = res.headers()['content-type'] || '';
        if (!ct.includes('json')) return;
        if (!url.includes('douyin.com')) return;
        try {
          const rawText = await res.text();
          const json = safeParseDouyinJson(rawText);

          // 1) 拦截创作者中心作品列表（/web/api/creator/item/list | /janus/douyin/creator/pc/work_list | /web/api/creator/item/mget）
          if (/creator\/item\/list|creator\/pc\/work_list|creator\/item\/mget/i.test(url)) {
            const list = json?.items || json?.aweme_list || json?.item_info_list || json?.data?.items || [];
            if (Array.isArray(list) && list.length > 0) {
              for (const item of list) {
                const id = item.id || item.item_id || item.aweme_id || item.item_id_plain;
                if (!id) continue;
                const key = String(id);
                const prev = workMap.get(key) || {};
                const stats = item.metrics || item.statistics || item.stat || {};
                const coverUri = item.cover?.uri || item.Cover?.uri || '';
                if (coverUri) coverUriToId.set(coverUri, key);

                const finishVal = toPercent(
                  stats.finish_rate ?? stats.play_over_rate ?? stats.completion_rate ?? item.finish_rate ?? prev.finish_rate
                );
                const fiveSecVal = toPercent(
                  stats.five_sec_rate ?? stats.completion_rate_5s ?? item.five_sec_rate ?? prev.five_sec_rate
                );

                workMap.set(key, {
                  ...prev,
                  aweme_id: key,
                  title: item.description || item.desc || item.title || item.item_title || prev.title || '未命名作品',
                  publish_time: item.create_time
                    ? new Date(Number(item.create_time) > 1e12 ? Number(item.create_time) : Number(item.create_time) * 1000).toISOString()
                    : (prev.publish_time || new Date().toISOString()),
                  duration_sec: Number(item.video_info?.duration || item.duration || item.video?.duration || prev.duration_sec || 0) / (Number(item.video_info?.duration || item.duration || 0) > 1000 ? 1000 : 1),
                  play_count: Number(stats.play_count ?? stats.view_count ?? item.play_count ?? prev.play_count ?? 0),
                  digg_count: Number(stats.digg_count ?? stats.like_count ?? item.digg_count ?? prev.digg_count ?? 0),
                  comment_count: Number(stats.comment_count ?? item.comment_count ?? prev.comment_count ?? 0),
                  collect_count: Number(stats.collect_count ?? stats.favorite_count ?? item.collect_count ?? prev.collect_count ?? 0),
                  share_count: Number(stats.share_count ?? item.share_count ?? prev.share_count ?? 0),
                  finish_rate: finishVal || prev.finish_rate || 0,
                  five_sec_rate: fiveSecVal || prev.five_sec_rate || 0,
                  avg_watch_sec: Number(stats.avg_play_duration ?? prev.avg_watch_sec ?? 0),
                  new_followers: Number(stats.follow_count ?? stats.subscribe_count ?? stats.new_followers ?? prev.new_followers ?? 0),
                  official_trend: prev.official_trend || [],
                  traffic_source: prev.traffic_source || [],
                  retention_curve: prev.retention_curve || [],
                  search_keywords: prev.search_keywords || { show_from: [], inspire_search: [] },
                  cover_url: item.cover?.url_list?.[0] || item.Cover?.url_list?.[0] || item.cover_url || prev.cover_url || '',
                });
              }
            }
          }

          // 2) 拦截数据中心单作品完播表现列表（/janus/douyin/creator/data/item_analysis/item_performance）
          if (/item_analysis\/item_performance/i.test(url)) {
            const list = json?.items || [];
            for (const p of list) {
              const id = p.item_id || p.id || (p.cover?.uri ? coverUriToId.get(p.cover.uri) : '');
              if (!id || !workMap.has(String(id))) continue;
              const cur = workMap.get(String(id));
              const fiveSec = toPercent(p.completion_rate_5s);
              const finish = toPercent(p.completion_rate ?? p.finish_rate ?? p.play_over_rate);
              if (fiveSec > 0) cur.five_sec_rate = fiveSec;
              if (finish > 0) cur.finish_rate = finish;
              if (p.average_play_duration) cur.avg_watch_sec = Number(Number(p.average_play_duration).toFixed(1));
              workMap.set(String(id), cur);
            }
          }

          // 3) 拦截单作品详情页：分时播放趋势、秒级留存曲线、流量来源占比、搜索词明细
          if (/metrics_trend|realtime\/analysis\/data_center|item\/play\/source|search\/keyword|trend|portrait|source/i.test(url)) {
            const urlObj = new URL(url);
            const targetId = urlObj.searchParams.get('item_id')
              || urlObj.searchParams.get('aweme_id')
              || urlObj.searchParams.get('ids')
              || json?.id
              || json?.data?.item_id
              || activeDetailItemId;
            if (targetId && workMap.has(String(targetId))) {
              const cur = workMap.get(String(targetId));
              if (/metrics_trend/i.test(url)) {
                const parsedTrend = extractTrendFromPayload(json);
                if (parsedTrend.length >= 2) {
                  cur.official_trend = parsedTrend;
                }
              }
              if (/realtime\/analysis\/data_center/i.test(url)) {
                const parsedRetention = extractRetentionCurve(json);
                if (parsedRetention.length >= 2) {
                  cur.retention_curve = parsedRetention;
                }
              }
              if (/item\/play\/source|source/i.test(url)) {
                const rawSources = json?.play_source || json?.data?.play_source || json?.data?.traffic_source || json?.data?.source_list || json?.traffic_source || [];
                const parsedSources = normalizeTrafficSources(rawSources);
                if (parsedSources.length > 0) {
                  cur.traffic_source = parsedSources;
                }
              }
              if (/search\/keyword/i.test(url)) {
                const parsedKw = extractSearchKeywords(json);
                if (parsedKw.show_from.length > 0 || parsedKw.inspire_search.length > 0) {
                  cur.search_keywords = parsedKw;
                }
              }
              workMap.set(String(targetId), cur);
            }
          }
        } catch {
          // 忽略非目标 JSON
        }
      });

      // 第一步：访问作品管理与数据中心投稿分析页，拿齐精确 19 位 ID 与 5s 完播率
      await page.goto('https://creator.douyin.com/creator-micro/content/manage', { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(3500);

      if (!page.url().includes('/creator-micro/')) {
        return { ok: false, needLogin: true, works: [], message: '登录态失效，请先完成扫码登录。' };
      }

      await page.goto('https://creator.douyin.com/creator-micro/data-center/content', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(3200);

      // 第二步：对按发布时间倒序的最近 3 条作品，直达官方单作品详情路由拉取 metrics_trend 官方曲线
      const sortedWorks = Array.from(workMap.values())
        .sort((a, b) => String(b.publish_time).localeCompare(String(a.publish_time)));
      const recentThree = sortedWorks.slice(0, 3);

      for (const w of recentThree) {
        activeDetailItemId = w.aweme_id;
        await page.goto(`https://creator.douyin.com/creator-micro/work-management/work-detail/${w.aweme_id}`, {
          waitUntil: 'domcontentloaded',
          timeout: 25000,
        }).catch(() => {});
        await page.waitForTimeout(2400);
        // 自动切换至「流量分析」Tab，拉取秒级留存曲线、流量来源占比与搜索词明细
        const trafficTab = page.locator('[role="tab"]:has-text("流量分析"), .semi-tabs-tab:has-text("流量分析")').first();
        if (await trafficTab.count().catch(() => 0)) {
          await trafficTab.click().catch(() => {});
          await page.waitForTimeout(2600);
        }
      }

      const finalWorks = Array.from(workMap.values())
        .sort((a, b) => String(b.publish_time).localeCompare(String(a.publish_time)))
        .slice(0, maxCount);
      const top3 = finalWorks.slice(0, 3);
      const withOfficialTrend = top3.filter((w) => Array.isArray(w.official_trend) && w.official_trend.length >= 2).length;
      const withRetention = top3.filter((w) => Array.isArray(w.retention_curve) && w.retention_curve.length >= 2).length;
      const withSources = top3.filter((w) => Array.isArray(w.traffic_source) && w.traffic_source.length > 0).length;

      return {
        ok: true,
        needLogin: false,
        works: finalWorks,
        message: finalWorks.length > 0
          ? `成功同步 ${finalWorks.length} 条自家作品（近 3 条：分时曲线 ${withOfficialTrend}/3、秒级留存 ${withRetention}/3、流量来源 ${withSources}/3）。`
          : '已进入创作者后台，但未拦截到作品数据列表。',
      };
    });
  }

  /**
   * 粘贴他人抖音分享口令 / 短链 / 视频页链接，提取单条作品数据与高赞热评供拆解复盘
   */
  async parseExternalVideo(rawInput) {
    const targetUrl = extractDouyinUrl(rawInput);
    if (!targetUrl) {
      return { ok: false, message: '未识别到有效的 http/https 抖音链接，请直接粘贴抖音分享口令或视频网址。' };
    }

    return this._withContext({ headless: false }, async (context) => {
      const page = context.pages()[0] || (await context.newPage());
      let detail = null;
      const topComments = [];

      page.on('response', async (res) => {
        const url = res.url();
        const ct = res.headers()['content-type'] || '';
        if (!ct.includes('json')) return;
        try {
          if (/aweme\/v1\/web\/aweme\/detail/i.test(url)) {
            const json = await res.json();
            const d = json?.aweme_detail;
            if (d?.aweme_id) {
              const s = d.statistics || {};
              const tags = (d.text_extra || [])
                .map((t) => t.hashtag_name ? `#${t.hashtag_name}` : '')
                .filter(Boolean)
                .join(' ');
              const playUrls = d.video?.play_addr?.url_list || d.video?.download_addr?.url_list || [];
              const videoDownloadUrl = String(playUrls[0] || '').replace('/playwm/', '/play/');
              const captionInfos = d.video?.cla_info?.caption_infos || d.video?.subtitle_infos || [];
              const zhCaption = Array.isArray(captionInfos)
                ? (captionInfos.find((c) => /zh|cmn|cn/i.test(String(c.lang || c.language_code || ''))) || captionInfos[0])
                : null;
              const subtitleUrl = String(zhCaption?.url || zhCaption?.url_list?.[0] || '');
              detail = {
                aweme_id: String(d.aweme_id),
                author_name: d.author?.nickname || '',
                author_followers: Number(d.author?.follower_count || 0),
                title: d.desc || '',
                publish_time: d.create_time ? new Date(Number(d.create_time) * 1000).toISOString() : '',
                duration_sec: Math.round(Number(d.video?.duration || 0) / 1000),
                digg_count: Number(s.digg_count || 0),
                comment_count: Number(s.comment_count || 0),
                collect_count: Number(s.collect_count || 0),
                share_count: Number(s.share_count || 0),
                hashtags: tags,
                video_download_url: videoDownloadUrl,
                subtitle_url: subtitleUrl,
              };
            }
          } else if (/aweme\/v1\/web\/comment\/list/i.test(url)) {
            const json = await res.json();
            const list = json?.comments || [];
            for (const c of list.slice(0, 10)) {
              if (c?.text) {
                topComments.push({
                  user: c.user?.nickname || '网友',
                  text: String(c.text),
                  digg: Number(c.digg_count || 0),
                });
              }
            }
          }
        } catch {
          // 忽略
        }
      });

      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      // 最多等 4.5s 让首屏 XHR 返回；若数据提前到达或出现验证码则立刻进入下一步，不空等
      const initDeadline = Date.now() + 4500;
      while (Date.now() < initDeadline) {
        if (detail || page.isClosed()) break;
        if (await this._hasCaptchaChallenge(page)) break;
        await page.waitForTimeout(300).catch(() => {});
      }

      const captcha = await this._waitForManualCaptcha(page, {
        maxWaitMs: 60000,
        pollMs: 600,
        isReady: () => Boolean(detail),
      });

      if (captcha.triggered && !captcha.resolved && !detail) {
        return {
          ok: false,
          captchaRequired: true,
          message: captcha.closed
            ? '检测到抖音人机验证且窗口已被关闭，未完成验证。请在弹窗中手动过完验证后再试。'
            : '打开该外部视频时触发了抖音人机验证，已等待 60 秒仍未完成。遵循合规原则不自动绕过，请稍后重试。',
        };
      }

      const finalUrl = page.url();

      // SSR / DOM 兜底提取（防止抖音将视频详情直接内嵌在 SSR 页面中未单独发 detail XHR）
      if (!detail) {
        const domExtracted = await page.evaluate(() => {
          const parseChineseNum = (txt = '') => {
            const s = String(txt).trim();
            if (!s) return 0;
            if (s.includes('万') || /w$/i.test(s)) {
              return Math.round(parseFloat(s.replace(/[^\d.]/g, '')) * 10000) || 0;
            }
            return parseInt(s.replace(/[^\d]/g, ''), 10) || 0;
          };
          const urlMatch = location.pathname.match(/\/(?:video|note)\/(\d+)/);
          const titleEl = document.querySelector('h1, [data-e2e="detail-video-info"] span, title');
          const authorEl = document.querySelector('[data-e2e="video-detail-avatar"] + div, [class*="author"] [class*="name"]');
          const diggEl = document.querySelector('[data-e2e="video-player-digg"]');
          const commentEl = document.querySelector('[data-e2e="video-player-comment"]');
          const collectEl = document.querySelector('[data-e2e="video-player-collect"]');
          const shareEl = document.querySelector('[data-e2e="video-player-share"]');

          const videoEl = document.querySelector('video source, video');
          const domVideoUrl = videoEl?.getAttribute('src') || videoEl?.currentSrc || '';
          const rawTitle = (titleEl?.textContent || document.title || '').replace(/\s*-\s*抖音\s*$/, '').trim();
          const tags = (rawTitle.match(/#[^\s#]+/g) || []).join(' ');
          return {
            aweme_id: urlMatch ? urlMatch[1] : `ext_${Date.now()}`,
            author_name: (authorEl?.textContent || '').trim().slice(0, 40),
            title: rawTitle,
            digg_count: parseChineseNum(diggEl?.textContent),
            comment_count: parseChineseNum(commentEl?.textContent),
            collect_count: parseChineseNum(collectEl?.textContent),
            share_count: parseChineseNum(shareEl?.textContent),
            hashtags: tags,
            video_download_url: domVideoUrl.startsWith('http') ? domVideoUrl : '',
            subtitle_url: '',
          };
        }).catch(() => null);

        if (domExtracted && domExtracted.title) {
          detail = domExtracted;
        }
      }

      if (!detail) {
        return {
          ok: false,
          message: `已打开 ${finalUrl}，但未能解析出视频元数据（可能视频已删除或需要登录态）。`,
        };
      }

      return {
        ok: true,
        video: {
          ...detail,
          source_url: finalUrl || targetUrl,
          top_comments: topComments.slice(0, 8),
        },
        message: `已成功解析外部作品《${detail.title.slice(0, 28)}》并生成拆解卡片（已与你的自家作品隔离存放）。`,
      };
    });
  }

  async syncComments(maxCount = 50) {
    return this._withContext({ headless: true }, async (context) => {
      const page = context.pages()[0] || (await context.newPage());
      const captured = [];

      page.on('response', async (res) => {
        const url = res.url();
        if (!/comment/i.test(url)) return;
        const ct = res.headers()['content-type'] || '';
        if (!ct.includes('json')) return;
        try {
          const json = safeParseDouyinJson(await res.text());
          const list = json?.comment_info_list || json?.comments || json?.data?.comment_info_list || json?.data?.comments || [];
          if (Array.isArray(list) && list.length > 0) {
            for (const c of list) {
              const cid = c.comment_id || c.cid;
              const text = c.text || c.content;
              if (!cid || !text) continue;
              captured.push({
                comment_id: String(cid),
                aweme_id: String(c.item_id || c.aweme_id || ''),
                work_title: String(c.item_title || c.aweme_title || ''),
                author_name: String(c.user_info?.screen_name || c.user?.nickname || '抖音用户'),
                content: String(text),
                digg_count: Number(c.digg_count || 0),
                create_time: c.create_time
                  ? new Date(Number(c.create_time) > 1e12 ? Number(c.create_time) : Number(c.create_time) * 1000).toISOString()
                  : new Date().toISOString(),
                bucket: classifyComment(text),
              });
            }
          }
        } catch {
          // 忽略
        }
      });

      await page.goto('https://creator.douyin.com/creator-micro/interactive/comment', { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(4500);

      if (!page.url().includes('/creator-micro/')) {
        return { ok: false, needLogin: true, comments: [], message: '登录态失效，请先扫码登录。' };
      }

      const dedup = new Map();
      for (const c of captured) {
        if (!dedup.has(c.comment_id)) dedup.set(c.comment_id, c);
      }
      const comments = Array.from(dedup.values()).slice(0, maxCount);

      return {
        ok: true,
        needLogin: false,
        comments,
        message: comments.length > 0
          ? `成功同步 ${comments.length} 条近期评论并完成 AI 赛道 4 桶自动分流。`
          : '已打开评论管理页，但未检测到新评论数据。',
      };
    });
  }

  /**
   * 人工审核后单条代发回复或置顶评论（严禁批量刷屏，遇验证码立即停止交由人工）
   */
  async replyOrPinComment({ commentId = '', awemeId = '', authorName = '', content = '', replyText = '', action = 'reply', dryRun = false }) {
    if (action === 'reply' && !String(replyText || '').trim()) {
      return { ok: false, message: '回复内容不能为空，请先审核并填写回复草稿。' };
    }
    const snippet = String(content || '').trim().slice(0, 16);
    if (!snippet) {
      return { ok: false, message: '缺少目标评论正文，无法精准定位该条评论。' };
    }

    return this._withContext({ headless: !dryRun }, async (context) => {
      const page = context.pages()[0] || (await context.newPage());
      let apiConfirmed = false;
      let apiMsg = '';

      page.on('response', async (res) => {
        const u = res.url();
        if (!/comment\/(publish|reply|top|stick|pin)/i.test(u)) return;
        try {
          const json = safeParseDouyinJson(await res.text());
          if (json?.status_code === 0 || json?.BaseResp?.StatusCode === 0) {
            apiConfirmed = true;
          } else if (json?.status_msg) {
            apiMsg = String(json.status_msg);
          }
        } catch {}
      });

      const targetPage = awemeId && /^\d{15,}$/.test(String(awemeId))
        ? `https://creator.douyin.com/creator-micro/work-management/work-detail/${awemeId}`
        : 'https://creator.douyin.com/creator-micro/interactive/comment';

      await page.goto(targetPage, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(3200);

      if (!page.url().includes('/creator-micro/')) {
        return { ok: false, needLogin: true, message: '登录态失效，请先完成扫码登录。' };
      }

      if (targetPage.includes('/work-detail/')) {
        const cTab = page.locator('[role="tab"]:has-text("评论管理"), .semi-tabs-tab:has-text("评论管理")').first();
        if (await cTab.count().catch(() => 0)) {
          await cTab.click().catch(() => {});
          await page.waitForTimeout(2600);
        }
      }

      const hasCaptcha = await page.evaluate(() => /验证码|拖动滑块|安全验证/.test(document.body?.innerText || '')).catch(() => false);
      if (hasCaptcha) {
        return { ok: false, captchaRequired: true, message: '触发抖音人机验证，遵循合规原则已暂停操作，请人工完成验证后再试。' };
      }

      const targetTextLoc = page.getByText(snippet, { exact: false }).first();
      if (!(await targetTextLoc.count().catch(() => 0))) {
        return {
          ok: false,
          message: `在当前评论管理页未找到匹配「${snippet}...」的评论（可能属于较早作品或已被删除），请先同步评论或切至对应作品。`,
        };
      }

      await targetTextLoc.scrollIntoViewIfNeeded().catch(() => {});
      await targetTextLoc.hover().catch(() => {});
      await page.waitForTimeout(400);

      const card = targetTextLoc.locator('xpath=ancestor::div[contains(@class,"comment") or contains(@class,"item") or contains(@class,"card")][1]');
      const scope = (await card.count().catch(() => 0)) ? card : page;

      if (action === 'pin') {
        const pinBtn = scope.locator('button:has-text("置顶"), span:has-text("置顶"), [role="button"]:has-text("置顶")').first();
        if (!(await pinBtn.count().catch(() => 0))) {
          return { ok: false, message: '未定位到该评论的「置顶」按钮（可能已是置顶状态或该条为二级回复不支持置顶）。' };
        }
        if (dryRun) {
          return { ok: true, dryRun: true, message: `演练模式：已精准定位到 @${authorName || '用户'} 的评论与「置顶」按钮（未点击提交）。` };
        }
        await pinBtn.click();
        await page.waitForTimeout(2200);
        return {
          ok: true,
          confirmed: apiConfirmed,
          message: apiConfirmed
            ? `已将 @${authorName || '用户'} 的评论成功置顶（抖音接口确认成功）。`
            : `已点击置顶按钮${apiMsg ? `（后台提示：${apiMsg}）` : '，请在评论区核对置顶状态'}。`,
        };
      }

      const replyBtn = scope.locator('button:has-text("回复"), span:has-text("回复"), [role="button"]:has-text("回复")').first();
      if (!(await replyBtn.count().catch(() => 0))) {
        return { ok: false, message: '未找到该评论的「回复」入口按钮，请检查创作者中心页面状态。' };
      }
      await replyBtn.click();
      await page.waitForTimeout(500);

      const inputBox = scope.locator('textarea, input[type="text"], [contenteditable="true"]').last();
      if (!(await inputBox.count().catch(() => 0))) {
        return { ok: false, message: '已点开回复但未找到输入框。' };
      }
      await inputBox.click();
      await inputBox.fill(String(replyText).trim()).catch(async () => {
        await page.keyboard.type(String(replyText).trim(), { delay: 12 });
      });
      await page.waitForTimeout(400);

      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          message: `预览确认模式：已为 @${authorName || '用户'} 填入审核回复，停留在发送前等待人工核对。`,
        };
      }

      const sendBtn = scope.locator('button:has-text("发送"), button:has-text("回复")').last();
      if (!(await sendBtn.count().catch(() => 0))) {
        return { ok: false, message: '已填入回复正文，但未定位到发送按钮。' };
      }
      await sendBtn.click();
      await page.waitForTimeout(2400);

      return {
        ok: true,
        confirmed: apiConfirmed,
        message: apiConfirmed
          ? `已成功回复 @${authorName || '用户'}（抖音接口确认 status_code=0）。`
          : `已提交回复 @${authorName || '用户'}${apiMsg ? `（后台提示：${apiMsg}）` : '，建议刷新核对'}。`,
      };
    });
  }

  async scanBenchmarkAccount(profileUrl, maxVideos = 15) {
    return this._withContext({ headless: false }, async (context) => {
      const page = context.pages()[0] || (await context.newPage());
      const capturedVideos = [];
      let nickname = '';
      let followerCount = 0;

      page.on('response', async (res) => {
        const url = res.url();
        const ct = res.headers()['content-type'] || '';
        if (!ct.includes('json')) return;
        try {
          if (/aweme\/post/i.test(url)) {
            const json = await res.json();
            const list = json?.aweme_list || [];
            for (const item of list) {
              if (!item.aweme_id) continue;
              const s = item.statistics || {};
              if (!nickname && item.author?.nickname) nickname = item.author.nickname;
              if (!followerCount && item.author?.follower_count) followerCount = Number(item.author.follower_count);
              capturedVideos.push({
                aweme_id: String(item.aweme_id),
                title: item.desc || '无标题',
                publish_time: item.create_time ? new Date(Number(item.create_time) * 1000).toISOString() : '',
                digg_count: Number(s.digg_count || 0),
                comment_count: Number(s.comment_count || 0),
                collect_count: Number(s.collect_count || 0),
                share_count: Number(s.share_count || 0),
                video_url: `https://www.douyin.com/video/${item.aweme_id}`,
              });
            }
          } else if (/user\/profile\/other/i.test(url)) {
            const json = await res.json();
            if (json?.user?.nickname) nickname = json.user.nickname;
            if (json?.user?.follower_count) followerCount = Number(json.user.follower_count);
          }
        } catch {
          // 忽略
        }
      });

      await page.goto(profileUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const initDeadline = Date.now() + 4500;
      while (Date.now() < initDeadline) {
        if (capturedVideos.length > 0 || page.isClosed()) break;
        if (await this._hasCaptchaChallenge(page)) break;
        await page.waitForTimeout(300).catch(() => {});
      }

      const captcha = await this._waitForManualCaptcha(page, {
        maxWaitMs: 60000,
        pollMs: 600,
        isReady: () => capturedVideos.length > 0,
      });

      if (captcha.triggered && !captcha.resolved && capturedVideos.length === 0) {
        return {
          ok: false,
          captchaRequired: true,
          videos: [],
          message: captcha.closed
            ? '触发了抖音人机安全验证且窗口已被关闭，请重新扫描并在弹窗中手动过完验证。'
            : '抖音触发了人机安全验证，已等待 60 秒仍未完成。遵循合规原则不自动绕过，请稍后重试。',
        };
      }

      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(2500);

      const dedup = new Map();
      for (const v of capturedVideos) {
        if (!dedup.has(v.aweme_id)) dedup.set(v.aweme_id, v);
      }
      const videos = Array.from(dedup.values()).slice(0, maxVideos);

      return {
        ok: true,
        captchaRequired: false,
        nickname,
        follower_count: followerCount,
        videos,
        message: videos.length > 0
          ? `已低频采集对标账号「${nickname || profileUrl}」的 ${videos.length} 条公开作品。`
          : '页面已打开但未捕获到公开作品 JSON（可能主页未登录可见或链接无效）。',
      };
    });
  }

  /**
   * 半自动上传视频并自动填表（默认停在人工确认发布页或自动存草稿，绝不跳过人工确认盲发）
   */
  async prepareVideoPublish({
    videoPath,
    title = '',
    description = '',
    hashtags = '',
    scheduleTime = '',
    mode = 'review', // 'review' | 'draft'
    waitTimeoutMs = 240000,
  }) {
    const resolvedVideo = path.resolve(String(videoPath || ''));
    if (!videoPath || !fs.existsSync(resolvedVideo)) {
      return { ok: false, message: `本地视频文件不存在：${videoPath || '(未填写)'}` };
    }
    const stat = fs.statSync(resolvedVideo);
    if (!stat.isFile() || stat.size < 1024) {
      return { ok: false, message: `视频文件无效或体积过小（${stat.size} B）：${resolvedVideo}` };
    }

    return this._withContext({ headless: false }, async (context) => {
      const page = context.pages()[0] || (await context.newPage());
      await page.goto('https://creator.douyin.com/creator-micro/content/upload', {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
      await page.waitForTimeout(3000);

      if (!page.url().includes('/creator-micro/')) {
        return { ok: false, needLogin: true, message: '登录态失效，请先点击「扫码登录」后再上传视频。' };
      }

      // 1) 上传本地视频文件
      const fileInput = page.locator('input[type="file"][accept*="video"], input[type="file"]').first();
      await fileInput.waitFor({ state: 'attached', timeout: 15000 });
      await fileInput.setInputFiles(resolvedVideo);

      // 2) 等待跳转/渲染出发布表单页
      await page.waitForFunction(
        () => location.href.includes('/post/video')
          || Boolean(document.querySelector('input[placeholder*="标题"], [contenteditable="true"]')),
        { timeout: 35000 }
      ).catch(() => {});
      await page.waitForTimeout(2500);

      const filled = { title: false, description: false, hashtags: 0, schedule: false, draftSaved: false };

      // 3) 填写作品标题（抖音标题栏限 30 字）
      if (title.trim()) {
        const titleInput = page.locator('input[placeholder*="填写作品标题"], input[placeholder*="标题"]').first();
        if (await titleInput.count().catch(() => 0) > 0) {
          await titleInput.click({ timeout: 3000 }).catch(() => {});
          await titleInput.fill(title.trim().slice(0, 30)).catch(() => {});
          filled.title = true;
        }
      }

      // 4) 填写作品简介与 #话题标签
      const editor = page.locator('.zone-container[contenteditable="true"], [data-slate-editor="true"], [contenteditable="true"]').first();
      if (await editor.count().catch(() => 0) > 0) {
        await editor.click({ timeout: 3000 }).catch(() => {});
        if (description.trim()) {
          await page.keyboard.type(description.trim().slice(0, 300), { delay: 12 }).catch(() => {});
          await page.keyboard.press('Enter').catch(() => {});
          filled.description = true;
        }
        const tags = (String(hashtags || '').match(/#[^\s#]+/g) || []).slice(0, 5);
        for (const tag of tags) {
          await page.keyboard.type(tag, { delay: 25 }).catch(() => {});
          await page.waitForTimeout(450);
          await page.keyboard.press('Enter').catch(() => {});
          await page.waitForTimeout(200);
          filled.hashtags += 1;
        }
      }

      // 5) 可选：勾选定时发布并填入时间（格式 YYYY-MM-DD HH:mm）
      if (scheduleTime && /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(scheduleTime.trim())) {
        const schedRadio = page.locator('label:has-text("定时发布"), span:has-text("定时发布")').first();
        if (await schedRadio.count().catch(() => 0) > 0) {
          await schedRadio.click({ timeout: 3000 }).catch(() => {});
          await page.waitForTimeout(600);
          const timeInput = page.locator('input[placeholder*="日期"], input[placeholder*="时间"]').first();
          if (await timeInput.count().catch(() => 0) > 0) {
            await timeInput.click({ timeout: 3000 }).catch(() => {});
            await page.keyboard.press('Control+A').catch(() => {});
            await page.keyboard.type(scheduleTime.trim(), { delay: 20 }).catch(() => {});
            await page.keyboard.press('Enter').catch(() => {});
            filled.schedule = true;
          }
        }
      }

      // 6) 模式分支：draft 自动等待转码上传完毕并点「暂存离开/存草稿」；review 保留窗口交由人工确认
      if (mode === 'draft') {
        // 等待视频上传完毕（最多 60s 检测“重新上传”出现或“上传中”消失）
        const waitEnd = Date.now() + 60000;
        while (Date.now() < waitEnd) {
          const uploading = await page.locator('text=/上传中|正在上传|%/').count().catch(() => 0);
          const reupload = await page.locator('text=/重新上传|更换视频/').count().catch(() => 0);
          if (reupload > 0 || uploading === 0) break;
          await page.waitForTimeout(1500);
        }
        const draftBtn = page.locator('button:has-text("暂存离开"), button:has-text("存草稿")').first();
        if (await draftBtn.count().catch(() => 0) > 0) {
          await draftBtn.click({ timeout: 5000 }).catch(() => {});
          await page.waitForTimeout(2500);
          filled.draftSaved = true;
        }
        return {
          ok: true,
          mode: 'draft',
          filled,
          message: filled.draftSaved
            ? `视频已上传并自动填入标题/话题（${filled.hashtags}个），已点击「暂存离开」存入抖音草稿箱。`
            : '视频与表单已自动填好，但未定位到「暂存离开」按钮，请在草稿箱核对或改用「打开确认页」模式。',
        };
      }

      // review 模式：保持窗口供用户亲自检查封面/合规项并点击发布或暂存离开
      const deadline = Date.now() + waitTimeoutMs;
      let userAction = 'timeout';
      while (Date.now() < deadline) {
        if (page.isClosed()) {
          userAction = 'closed';
          break;
        }
        const curUrl = page.url();
        if (curUrl.includes('/content/manage') || curUrl.includes('/content/draft')) {
          userAction = curUrl.includes('draft') ? 'drafted' : 'published_or_saved';
          break;
        }
        await page.waitForTimeout(1500);
      }

      return {
        ok: true,
        mode: 'review',
        userAction,
        filled,
        message: userAction === 'published_or_saved'
          ? '已完成人工确认并提交发布/保存！'
          : userAction === 'drafted'
            ? '已完成人工确认并存入草稿箱。'
            : '已自动上传视频并填好标题/话题，等待窗口已结束（如需继续请在抖音草稿箱查看）。',
      };
    });
  }
}
