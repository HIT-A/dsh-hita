/**
 * dsh-hita · 「今日哈工大」资讯抓取与分类
 *
 * 两个源，都能免登录读：
 * 1. `today.hit.edu.cn`（今日哈工大官网）：公告公示 `category/10`、新闻快讯 `category/11`，
 *    条目带院系与相对时间（「15分钟前」），正是「今天有什么」要的东西。
 * 2. `news.hit.edu.cn`（新闻网）：学校要闻 `xxyw`、综合新闻 `zhxw`、媒体看工大 `mtgd`、
 *    热点专题 `zt`，条目带 MM-DD。
 *
 * 为什么在宿主抓而不是浏览器抓：宿主的请求不受页面 CORS 限制，而且抓到的东西
 * 落进同一份 state.json 后，agent 工具立刻能读到 —— 否则「帮我看看今天有什么通知」
 * 就成了一句没有数据的话。
 *
 * 解析刻意只用正则而不是 HTML 解析器：这两个站是固定的模板页，多引入一个
 * 依赖就多一条装不上的路径，而两处 DOM 结构一旦改了，正则失配的结果是「0 条」
 * 而不是崩溃 —— 0 条在界面上是可见的，坏掉是静默的。
 */

import { ymd } from './store.js';

/** 今日哈工大的分类。category id 来自站点导航。 */
export const TODAY_CATEGORIES = [
  { id: 'notice', label: '公告公示', path: '/category/10' },
  { id: 'news', label: '新闻快讯', path: '/category/11' },
];

/** 新闻网的栏目。 */
export const NEWS_CHANNELS = [
  { id: 'top', label: '学校要闻', path: '/xxyw/list.htm' },
  { id: 'general', label: '综合新闻', path: '/zhxw/list.htm' },
  { id: 'media', label: '媒体看工大', path: '/mtgd/list.htm' },
  { id: 'topic', label: '热点专题', path: '/zt/list.htm' },
];

const TODAY_BASE = 'https://today.hit.edu.cn';
const NEWS_BASE = 'https://news.hit.edu.cn';

/** 单次抓取的超时；两个站都不快，8 秒是实测能过又不会把界面卡死的值。 */
const TIMEOUT_MS = 8000;

/**
 * 带上 UA 与超时取一段 HTML。失败返回 null 并把原因回传，由上层决定
 * 是「整块降级」还是「这一栏空着」。
 * @param {string} url
 * @returns {Promise<{html: string} | {error: string}>}
 */
async function getHtml(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => { controller.abort(); }, TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        // 不带 UA 时 today.hit.edu.cn 会返回一个没有正文的外壳页。
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) HITA/0.1',
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'zh-CN,zh;q=0.9',
      },
    });
    if (!response.ok) return { error: `HTTP ${response.status}` };
    return { html: await response.text() };
  } catch (error) {
    return { error: error?.name === 'AbortError' ? `超时 ${TIMEOUT_MS}ms` : String(error?.message ?? error) };
  } finally {
    clearTimeout(timer);
  }
}

/** 去掉标签、压掉空白、解码几个会出现在标题里的实体。 */
function plain(html) {
  return String(html ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** 相对时间 → 分钟数；认不出给 null。页面要按「多新」排序，字符串排不了序。 */
function minutesAgo(text) {
  const raw = String(text ?? '').trim();
  if (raw === '') return null;
  if (raw === '刚刚') return 0;
  const m = raw.match(/^(\d+)\s*(分钟|小时|天|周)前$/);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2];
    const factor = unit === '分钟' ? 1 : unit === '小时' ? 60 : unit === '天' ? 1440 : 10080;
    return n * factor;
  }
  return null;
}

/**
 * 解析今日哈工大的一页。结构（实测 2026-11）：
 * `<li><div class="pull-right">…<a href="/department/NN">院系</a><span class="date">15分钟前</span></div>
 *  <span class="title top"><span … title="…"><a href="/article/…">标题</a></a></span></li>`
 * @param {string} html
 * @param {string} category 分类 id
 * @returns {Array<object>}
 */
export function parseTodayList(html, category) {
  const items = [];
  const pattern = /<li>\s*<div class="pull-right">([\s\S]*?)<\/div>\s*<span class="title top">([\s\S]*?)<\/span>\s*<\/li>/g;
  for (const match of String(html ?? '').matchAll(pattern)) {
    const right = match[1];
    const middle = match[2];
    const anchor = middle.match(/<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (anchor === null) continue;
    const deptMatch = right.match(/<a[^>]*href="\/department\/\d+"[^>]*>([^<]*)<\/a>/);
    const whenMatch = right.match(/<span class="date">([^<]*)<\/span>/);
    const href = anchor[1].startsWith('http') ? anchor[1] : `${TODAY_BASE}${anchor[1]}`;
    const when = plain(whenMatch?.[1] ?? '');
    items.push({
      id: `today:${category}:${anchor[1]}`,
      source: 'today',
      category,
      title: plain(anchor[2]),
      dept: plain(deptMatch?.[1] ?? ''),
      when,
      minutesAgo: minutesAgo(when),
      url: href,
    });
  }
  return items.filter((item) => item.title !== '');
}

/**
 * 解析新闻网的一个栏目页。结构（实测 2026-11）：
 * 文章锚点形如 `<a href='/2026/1127/c1510a244193/page.htm' target='_blank' title='标题'>…</a>`，
 * 时间在同层的 `<span class="time">11-27</span>` 里。
 * 只认 `c<栏>a<编号>` 的文章链接 —— 导航和报纸版面的链接也带 title，不筛掉会混进来。
 * @param {string} html
 * @param {string} channel 栏目 id
 * @returns {Array<object>}
 */
export function parseNewsList(html, channel) {
  const text = String(html ?? '');
  const times = [...text.matchAll(/<span class="time">([^<]*)<\/span>/g)].map((m) => m[1].trim());
  const anchors = [...text.matchAll(/<a[^>]*href=['"]([^'"]*?)['"][^>]*?title=['"]([^'"]+?)['"][^>]*>/g)]
    .map((m) => ({ href: m[1], title: plain(m[2]) }))
    .filter((a) => /\/\d{4}\/\d{4}\/c\d+a\d+\/page\.htm$/.test(a.href));
  const items = [];
  for (let i = 0; i < anchors.length; i++) {
    const anchor = anchors[i];
    items.push({
      id: `news:${channel}:${anchor.href}`,
      source: 'news',
      category: channel,
      title: anchor.title,
      dept: '',
      when: times[i] ?? '',
      minutesAgo: null,
      url: `${NEWS_BASE}${anchor.href}`,
    });
  }
  return items.filter((item) => item.title !== '');
}

/**
 * 抓全部栏目并归类。任何一栏失败只丢那一栏，其余照常返回；
 * 全失败时返回 error，让页面明确说「拿不到」而不是显示空列表。
 * @param {{signal?: AbortSignal}} [options]
 * @returns {Promise<{items: Array<object>, fetchedAt: string, error: string, groups: Array<object>}>}
 */
export async function fetchNews(options = {}) {
  const errors = [];
  const jobs = [
    ...TODAY_CATEGORIES.map((category) => ({ kind: 'today', meta: category, url: `${TODAY_BASE}${category.path}` })),
    ...NEWS_CHANNELS.map((channel) => ({ kind: 'news', meta: channel, url: `${NEWS_BASE}${channel.path}` })),
  ];
  const results = await Promise.all(jobs.map(async (job) => {
    const page = await getHtml(job.url);
    if ('error' in page) {
      errors.push(`${job.meta.label}: ${page.error}`);
      return { meta: job.meta, kind: job.kind, items: [] };
    }
    const items = job.kind === 'today'
      ? parseTodayList(page.html, job.meta.id)
      : parseNewsList(page.html, job.meta.id);
    return { meta: job.meta, kind: job.kind, items };
  }));

  const all = results.flatMap((row) => row.items.map((item) => ({ ...item, categoryLabel: row.meta.label })));
  const seen = new Set();
  const deduped = all.filter((item) => {
    const key = `${item.title}|${item.category}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // 今日哈工大的相对时间能排序；新闻网的 MM-DD 只能靠抓取顺序，保持原序。
  deduped.sort((a, b) => {
    const left = a.minutesAgo;
    const right = b.minutesAgo;
    if (left === null && right === null) return 0;
    if (left === null) return 1;
    if (right === null) return -1;
    return left - right;
  });

  const groups = results.map((row) => ({
    id: row.meta.id,
    label: row.meta.label,
    kind: row.kind,
    count: row.items.length,
    items: row.items.slice(0, 12),
  }));

  return {
    items: deduped.slice(0, 120),
    fetchedAt: new Date().toISOString(),
    today: ymd(),
    error: errors.length === 0 ? '' : (deduped.length === 0 ? errors.join('；') : `部分栏目失败：${errors.join('；')}`),
    groups,
  };
}
