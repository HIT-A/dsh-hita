/**
 * dsh-hita · 浏览器半边
 *
 * 七个页签：今日 / 课表 / 考试 / 计划 / 今日哈工大 / 更多功能 / 智能体。
 *
 * 三点约定：
 * 1. 数据一律走宿主 /api/hita。浏览器不直连 today.hit.edu.cn，也不自己算第几周 ——
 *    周次算法在宿主 lib/schedule.js 一处，agent 工具用的是同一份，两边不会说两种话。
 * 2. 颜色走宿主主题 token。插件页面是 Harness UI 的一部分，写死颜色会在切浅色/深色
 *    时变成一块补丁。课程色是唯一例外（内容着色）。
 * 3. 「智能体」页把工作区与 session 收成二级：这里是列表，点进去才切到对话面板，
 *    切回来仍在本页 —— 原来的侧边栏工作区浏览区不动，两者并存。
 */

window.__ModuleLoader__.load({
  id: 'dsh-hita',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;

    const NS = 'hita';
    const API = '/api/hita';

    /* @@CSS-START@@ */
    const CSS = `
/* ---------------------------------------------------------------- 外壳 */
.hta-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  overflow: hidden;
}
.hta-topbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 18px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  flex: 0 0 auto;
  background: var(--dsw-alias-bg-base);
}
.hta-brand {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-right: 4px;
}
.hta-brand-name {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: .03em;
}
.hta-brand-sub {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}
.hta-tabs {
  display: flex;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
}
.hta-tab {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease;
}
.hta-tab:hover { color: var(--dsw-alias-label-primary); }
.hta-tab[data-on="1"] {
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 1px 2px rgba(0,0,0,.08);
  font-weight: 600;
}
.hta-topbar-spacer { flex: 1 1 auto; }
.hta-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  padding: 3px 9px;
  white-space: nowrap;
}
.hta-chip[data-tone="warn"] {
  color: var(--dsw-alias-state-warn-primary);
  border-color: var(--dsw-alias-state-warn-primary);
}
.hta-chip[data-tone="error"] {
  color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary);
}

/* ------------------------------------------------------- 版本更新提示 */
/* 只在 HITA 面板里的一条细横幅：不弹窗、不抢焦点、不打断输入。 */
.hta-update-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 18px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  flex: 0 0 auto;
}
.hta-update-bar[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); }
.hta-update-bar-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hta-update-row {
  display: flex;
  gap: 10px;
  padding: 6px 0;
  border-top: 1px solid var(--dsw-alias-border-l1);
  font-size: 12px;
  align-items: baseline;
}
.hta-update-key {
  flex: 0 0 82px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
}
.hta-update-value { flex: 1 1 auto; overflow-wrap: anywhere; }
.hta-update-value[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); font-weight: 600; }
.hta-update-row[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); }
.hta-update-code {
  display: block;
  margin-top: 5px;
  padding: 6px 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11.5px;
  user-select: all;
  overflow-wrap: anywhere;
}
.hta-update-note {
  margin-top: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 1.5;
}
.hta-update-link { color: var(--dsw-alias-brand-primary); text-decoration: none; }
.hta-update-link:hover { text-decoration: underline; }

/* ---------------------------------------------------------------- 按钮 */
.hta-btn {
  appearance: none;
  font: inherit;
  font-size: 12px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  padding: 5px 11px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, border-color 120ms ease, opacity 120ms ease;
}
.hta-btn:hover { background: var(--dsw-alias-bg-layer-2); }
.hta-btn:disabled { opacity: .45; cursor: default; }
.hta-btn[data-variant="primary"] {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
  color: #fff;
  font-weight: 600;
}
.hta-btn[data-variant="ghost"] {
  background: transparent;
  border-color: transparent;
  color: var(--dsw-alias-label-secondary);
  padding: 4px 7px;
}
.hta-btn[data-variant="ghost"]:hover {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
}
.hta-btn[data-variant="danger"] {
  color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary);
  background: transparent;
}
.hta-btn[data-size="sm"] { font-size: 11px; padding: 3px 8px; }
/* 导出 .ics 等下载入口用 <a> 包按钮样式；去掉链接下划线，保持点按高度一致。 */
.hta-btn.hta-link {
  display: inline-flex;
  align-items: center;
  text-decoration: none;
}

/* ---------------------------------------------------------------- 滚动区 */
.hta-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 18px 18px 40px;
}
.hta-scroll::-webkit-scrollbar { width: 9px; height: 9px; }
.hta-scroll::-webkit-scrollbar-thumb {
  background: var(--dsw-alias-border-l2);
  border-radius: 5px;
}

/* ---------------------------------------------------------------- 通用 */
.hta-grid { display: grid; gap: 14px; }
.hta-col-2 { grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); }
.hta-col-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
@media (max-width: 1080px) {
  .hta-col-2, .hta-col-3 { grid-template-columns: minmax(0, 1fr); }
}
.hta-card {
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 11px;
  padding: 14px 15px;
  min-width: 0;
}
.hta-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.hta-card-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: .04em;
  color: var(--dsw-alias-label-primary);
  text-transform: none;
}
.hta-card-sub { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.hta-card-actions { margin-left: auto; display: flex; gap: 6px; align-items: center; }
.hta-muted { color: var(--dsw-alias-label-secondary); }
.hta-empty {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  padding: 14px 4px;
  text-align: center;
  line-height: 1.7;
}
.hta-divider {
  height: 1px;
  background: var(--dsw-alias-border-l1);
  margin: 12px 0;
}
.hta-mono {
  font-family: ui-monospace, "Cascadia Mono", "Consolas", monospace;
  font-size: 11px;
}

/* ---------------------------------------------------------------- 今日 */
.hta-hero {
  display: flex;
  align-items: flex-end;
  gap: 18px;
  padding: 2px 2px 4px;
  flex-wrap: wrap;
}
.hta-clock {
  font-size: 34px;
  font-weight: 250;
  letter-spacing: -.01em;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.hta-hero-meta { display: flex; flex-direction: column; gap: 3px; padding-bottom: 3px; }
.hta-hero-date { font-size: 13px; }
.hta-hero-week { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.hta-hero-stats { display: flex; gap: 22px; margin-left: auto; flex-wrap: wrap; }
.hta-stat { display: flex; flex-direction: column; gap: 2px; }
.hta-stat-value {
  font-size: 19px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1.15;
}
.hta-stat-label { font-size: 10px; color: var(--dsw-alias-label-secondary); letter-spacing: .05em; }

/* ---------------------------------------------------------------- 时间轴 */
.hta-timeline { display: flex; flex-direction: column; }
.hta-row {
  display: flex;
  gap: 11px;
  padding: 9px 2px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  align-items: flex-start;
}
.hta-row:first-child { border-top: 0; }
.hta-row[data-dim="1"] { opacity: .5; }
.hta-row-time {
  flex: 0 0 78px;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  padding-top: 2px;
  line-height: 1.5;
}
.hta-row-body { flex: 1 1 auto; min-width: 0; }
.hta-row-title {
  font-size: 13px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.hta-row-title[data-done="1"] {
  text-decoration: line-through;
  color: var(--dsw-alias-label-secondary);
}
.hta-row-meta {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  margin-top: 2px;
  overflow-wrap: anywhere;
}
.hta-row-side { flex: 0 0 auto; display: flex; gap: 4px; align-items: center; }
.hta-bar {
  flex: 0 0 3px;
  align-self: stretch;
  border-radius: 2px;
  min-height: 26px;
  background: var(--hta-course, var(--dsw-alias-border-l2));
}
.hta-now-line {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 10px;
  color: var(--dsw-alias-brand-primary);
  margin: 2px 0;
}
.hta-now-line::after {
  content: "";
  flex: 1 1 auto;
  height: 1px;
  background: var(--dsw-alias-brand-primary);
  opacity: .35;
}
.hta-dot {
  width: 13px;
  height: 13px;
  border-radius: 4px;
  border: 1.5px solid var(--dsw-alias-border-l2);
  background: transparent;
  cursor: pointer;
  flex: 0 0 auto;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 9px;
  line-height: 1;
  color: transparent;
  transition: background 120ms ease, border-color 120ms ease;
}
.hta-dot:hover { border-color: var(--dsw-alias-brand-primary); }
.hta-dot[data-done="1"] {
  background: var(--dsw-alias-state-success-primary);
  border-color: var(--dsw-alias-state-success-primary);
  color: #fff;
}
.hta-progress {
  height: 4px;
  border-radius: 2px;
  background: var(--dsw-alias-bg-layer-2);
  overflow: hidden;
}
.hta-progress-fill {
  height: 100%;
  border-radius: 2px;
  background: var(--dsw-alias-brand-primary);
  transition: width 220ms ease;
}

/* ---------------------------------------------------------------- 周条 */
.hta-weekstrip {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
}
.hta-daycell {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 9px;
  padding: 7px 6px;
  min-width: 0;
  background: var(--dsw-alias-bg-base);
  cursor: default;
}
.hta-daycell[data-today="1"] {
  border-color: var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, transparent);
}
.hta-daycell-head {
  display: flex;
  align-items: baseline;
  gap: 4px;
  margin-bottom: 5px;
}
.hta-daycell-dow { font-size: 10px; color: var(--dsw-alias-label-secondary); }
.hta-daycell-date { font-size: 13px; font-weight: 500; font-variant-numeric: tabular-nums; }
.hta-daycell-item {
  font-size: 10.5px;
  line-height: 1.4;
  padding: 2px 4px;
  border-radius: 4px;
  margin-bottom: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  background: color-mix(in srgb, var(--hta-course) 16%, transparent);
  border-left: 2px solid var(--hta-course);
}
.hta-daycell-more { font-size: 10px; color: var(--dsw-alias-label-secondary); }

/* ---------------------------------------------------------------- 周课表 */
.hta-timetable {
  display: grid;
  /* 轴列要放下「08:00-09:45」这种时间串，52px 太窄会换行或截断。 */
  grid-template-columns: 66px repeat(7, minmax(0, 1fr));
  gap: 3px;
  min-width: 680px;
}
.hta-tt-corner, .hta-tt-head, .hta-tt-slot, .hta-tt-cell {
  border-radius: 5px;
  min-width: 0;
}
.hta-tt-head {
  text-align: center;
  padding: 5px 2px 7px;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  line-height: 1.4;
}
.hta-tt-head[data-today="1"] { color: var(--dsw-alias-brand-primary); font-weight: 600; }
.hta-tt-head-date { font-size: 14px; color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }
.hta-tt-head[data-today="1"] .hta-tt-head-date { color: var(--dsw-alias-brand-primary); }
.hta-tt-slot {
  font-size: 9.5px;
  color: var(--dsw-alias-label-secondary);
  text-align: right;
  padding: 2px 5px 0 0;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
  /* 时间串不换行；两行（节号 + 时间）顶对齐，与网格行的顶边一致。 */
  white-space: nowrap;
  overflow: hidden;
}
.hta-tt-cell {
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid transparent;
  min-height: 30px;
  padding: 2px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.hta-tt-cell[data-weekend="1"] { background: var(--dsw-alias-bg-layer-2); }
.hta-tt-cell:hover { border-color: var(--dsw-alias-border-l2); }
.hta-lesson {
  flex: 1 1 auto;
  border-radius: 4px;
  padding: 3px 5px;
  font-size: 10.5px;
  line-height: 1.35;
  overflow: hidden;
  background: color-mix(in srgb, var(--hta-course) 15%, var(--dsw-alias-bg-base));
  border-left: 3px solid var(--hta-course);
  cursor: pointer;
  text-align: left;
  border-top: 0; border-right: 0; border-bottom: 0;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  width: 100%;
}
.hta-lesson:hover { background: color-mix(in srgb, var(--hta-course) 26%, var(--dsw-alias-bg-base)); }
.hta-lesson-name { font-weight: 600; display: block; overflow-wrap: anywhere; }
.hta-lesson-meta {
  color: var(--dsw-alias-label-secondary);
  font-size: 9.5px;
  display: block;
  margin-top: 1px;
  overflow-wrap: anywhere;
}
/* 考试格子：与课程共用网格，但用斜纹 + 强调边区分，一眼看出这不是课。 */
.hta-exam-cell {
  flex: 1 1 auto;
  border-radius: 4px;
  padding: 3px 5px;
  font-size: 10.5px;
  line-height: 1.35;
  overflow: hidden;
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  width: 100%;
  color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-state-warn-primary);
  border-left-width: 3px;
  background:
    repeating-linear-gradient(
      135deg,
      color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent) 0 5px,
      transparent 5px 10px
    ),
    color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, var(--dsw-alias-bg-base));
}
.hta-exam-cell:hover { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, var(--dsw-alias-bg-base)); }
.hta-exam-name { font-weight: 700; display: block; overflow-wrap: anywhere; }
.hta-exam-meta {
  color: var(--dsw-alias-label-secondary);
  font-size: 9.5px;
  display: block;
  margin-top: 1px;
  overflow-wrap: anywhere;
}
.hta-daycell-item[data-exam="1"] {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent);
  border-left-color: var(--dsw-alias-state-warn-primary);
  font-weight: 600;
}

/* ---------------------------------------------------------------- 考试页 */
.hta-exam-row {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  padding: 10px 2px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.hta-exam-row:first-child { border-top: 0; }
.hta-exam-row[data-past="1"] { opacity: .55; }
.hta-exam-when {
  flex: 0 0 84px;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  line-height: 1.5;
}
.hta-exam-date { font-size: 13px; color: var(--dsw-alias-label-primary); font-weight: 500; }
.hta-exam-body { flex: 1 1 auto; min-width: 0; }
.hta-exam-title { font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; }
.hta-exam-info {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  margin-top: 3px;
  overflow-wrap: anywhere;
}
.hta-countdown {
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.hta-countdown[data-tone="soon"] {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, transparent);
  color: var(--dsw-alias-state-warn-primary);
}
.hta-countdown[data-tone="today"] {
  background: var(--dsw-alias-state-error-primary);
  color: #fff;
}

/* 成绩表 */
.hta-scores { width: 100%; border-collapse: collapse; font-size: 12px; }
.hta-scores th {
  text-align: left;
  font-weight: 500;
  font-size: 10.5px;
  letter-spacing: .05em;
  color: var(--dsw-alias-label-secondary);
  padding: 5px 8px 5px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
  white-space: nowrap;
}
.hta-scores td {
  padding: 6px 8px 6px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  vertical-align: top;
}
.hta-scores tr:hover td { background: var(--dsw-alias-bg-layer-2); }
.hta-scores td[data-num="1"] {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.hta-score-fail { color: var(--dsw-alias-state-error-primary); font-weight: 600; }
.hta-score-est { color: var(--dsw-alias-label-secondary); font-style: italic; }
.hta-gpa {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.hta-gpa-value {
  font-size: 30px;
  font-weight: 300;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}
.hta-gpa-label { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.hta-buckets { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 10px; }
/* 成绩页与学分进度的统计块：数值在上、标签在下。 */
.hta-metrics { display: flex; gap: 20px; flex-wrap: wrap; margin: 6px 0 4px; }
.hta-metric { display: flex; flex-direction: column; gap: 1px; min-width: 88px; }
.hta-metric-value { font-size: 20px; font-weight: 650; line-height: 1.15; font-variant-numeric: tabular-nums; }
.hta-metric-label { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.hta-metric-hint { font-size: 10.5px; color: var(--dsw-alias-label-secondary); }

/* ---------------------------------------------------------------- 表单单 */
.hta-form { display: grid; gap: 10px; }
.hta-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.hta-field-label { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.hta-field-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.hta-input, .hta-select, .hta-textarea {
  font: inherit;
  font-size: 12.5px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 7px;
  padding: 6px 9px;
  width: 100%;
  box-sizing: border-box;
  transition: border-color 120ms ease;
}
.hta-input:focus, .hta-select:focus, .hta-textarea:focus {
  outline: 0;
  border-color: var(--dsw-alias-brand-primary);
}
.hta-textarea { resize: vertical; min-height: 58px; line-height: 1.55; }
.hta-swatches { display: flex; gap: 5px; flex-wrap: wrap; }
.hta-swatch {
  width: 20px; height: 20px;
  border-radius: 5px;
  border: 1.5px solid transparent;
  cursor: pointer;
  padding: 0;
}
.hta-swatch[data-on="1"] { border-color: var(--dsw-alias-label-primary); }
.hta-weekpicker { display: flex; flex-wrap: wrap; gap: 4px; }
.hta-week-toggle {
  width: 26px; height: 23px;
  font-size: 10.5px;
  border-radius: 5px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  font-family: inherit;
  padding: 0;
  font-variant-numeric: tabular-nums;
}
.hta-week-toggle[data-on="1"] {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
  color: #fff;
  font-weight: 600;
}

/* ---------------------------------------------------------------- 更多功能 */
/* 卡片式入口：页面壳只认 .hta-more-grid 与 .hta-more-card，加功能不用改壳。 */
.hta-more-grid {
  display: grid;
  gap: 12px;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
}
.hta-more-card {
  appearance: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 14px 15px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 11px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background 120ms ease;
}
.hta-more-card:hover {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
}
.hta-more-card-title { font-size: 13px; font-weight: 600; }
.hta-more-card-desc {
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
}
.hta-more-card-enter {
  margin-top: auto;
  padding-top: 4px;
  font-size: 11.5px;
  color: var(--dsw-alias-brand-primary);
}
.hta-more-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.hta-more-title { font-size: 15px; font-weight: 600; }
.hta-more-sub { font-size: 11.5px; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
.hta-more-back { margin-bottom: 12px; }

/* ---------------------------------------------------------------- 空教室 */
.hta-emptyrooms-form {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: flex-end;
}
.hta-emptyrooms-form .hta-field { flex: 1 1 90px; min-width: 80px; }
.hta-emptyrooms-form .hta-emptyrooms-wide { flex: 2 1 160px; }
.hta-emptyrooms-actions {
  display: flex;
  gap: 6px;
  margin-left: auto;
  padding-bottom: 1px;
}
.hta-emptyrooms-field-hint {
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}
.hta-emptyrooms-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  border: 1px solid var(--dsw-alias-state-warn-primary, #b8860b);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b8860b) 9%, transparent);
}
.hta-emptyrooms-banner-text { flex: 1 1 auto; font-weight: 600; }
.hta-emptyrooms-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
  margin: 2px 0 10px;
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary);
}
.hta-emptyrooms-meta-strong {
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  font-weight: 600;
}
.hta-emptyrooms-note {
  margin-bottom: 8px;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
}
.hta-emptyrooms-warning {
  margin-bottom: 8px;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--dsw-alias-state-warn-primary);
}
.hta-emptyrooms-status {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  font-size: 12px;
  line-height: 1.6;
}
.hta-emptyrooms-status[data-tone="warn"] { border-color: var(--dsw-alias-state-warn-primary); }
.hta-emptyrooms-status[data-tone="error"] { border-color: var(--dsw-alias-state-error-primary); }
.hta-emptyrooms-status-title { margin-bottom: 4px; font-weight: 600; }
.hta-emptyrooms-status-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
.hta-emptyrooms-error {
  margin-top: 9px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-state-error-primary);
}
.hta-emptyrooms-groups {
  display: grid;
  gap: 12px;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
}
.hta-emptyrooms-group {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-base);
}
.hta-emptyrooms-group-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 6px;
}
.hta-emptyrooms-group-title { font-size: 12.5px; font-weight: 600; }
.hta-emptyrooms-group-count {
  margin-left: auto;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}
.hta-emptyrooms-room {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 5px 0;
  border-top: 1px solid var(--dsw-alias-border-l1);
  font-size: 12.5px;
}
.hta-emptyrooms-room:first-of-type { border-top: 0; }
.hta-emptyrooms-room-name { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.hta-emptyrooms-room-capacity {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}

/* ---------------------------------------------------------- 教室使用状况 */
.hta-roomusage-form .hta-roomusage-rooms { flex: 2 1 220px; }
.hta-roomusage-list { display: grid; gap: 10px; }
.hta-roomusage-room {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-base);
}
.hta-roomusage-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 6px;
}
.hta-roomusage-room-name { font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
.hta-roomusage-room-building {
  margin-left: auto;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}
.hta-roomusage-slots { display: flex; flex-direction: column; }
.hta-roomusage-slot {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  padding: 5px 0;
  border-top: 1px solid var(--dsw-alias-border-l1);
  font-size: 12.5px;
}
.hta-roomusage-slot:first-child { border-top: 0; }
.hta-roomusage-time {
  flex: 0 0 176px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.hta-roomusage-badge {
  flex: 0 0 auto;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
}
.hta-roomusage-badge[data-status="occupied"] {
  color: var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
}
.hta-roomusage-badge[data-status="free"] {
  color: var(--dsw-alias-state-success-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);
}
.hta-roomusage-badge[data-status="unknown"] {
  color: var(--dsw-alias-state-warn-primary, #b8860b);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #b8860b) 10%, transparent);
}
.hta-roomusage-detail {
  flex: 1 1 160px;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.hta-roomusage-note {
  margin-top: 6px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

/* 顶栏在窄屏换行：七个页签不能把页面撑出横向滚动条。 */
@media (max-width: 720px) {
  .hta-topbar { flex-wrap: wrap; }
  .hta-tabs {
    order: 5;
    flex: 1 1 100%;
    min-width: 0;
    flex-wrap: wrap;
  }
  .hta-brand-sub { display: none; }
}
@media (max-width: 420px) {
  .hta-scroll { padding: 12px 12px 30px; }
  .hta-more-grid { grid-template-columns: minmax(0, 1fr); }
  .hta-emptyrooms-form { flex-direction: column; align-items: stretch; }
  .hta-emptyrooms-form .hta-field { flex: 1 1 auto; min-width: 0; }
  .hta-emptyrooms-actions { margin-left: 0; }
  .hta-emptyrooms-actions .hta-btn { flex: 1 1 auto; }
  .hta-emptyrooms-groups { grid-template-columns: minmax(0, 1fr); }
  .hta-roomusage-form .hta-roomusage-rooms { flex: 1 1 auto; min-width: 0; }
  .hta-roomusage-time { flex: 1 1 100%; }
}

/* ---------------------------------------------------------------- 弹层 */
.hta-modal-mask {
  position: fixed;
  inset: 0;
  background: rgba(0,0,0,.34);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 60;
  padding: 24px;
}
.hta-modal {
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 13px;
  box-shadow: 0 18px 50px rgba(0,0,0,.28);
  width: min(560px, 100%);
  max-height: min(84vh, 780px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.hta-modal-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 16px 10px;
}
.hta-modal-title { font-size: 14px; font-weight: 600; }
.hta-modal-body { padding: 0 16px 4px; overflow: auto; min-height: 0; }
.hta-modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px 14px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  margin-top: 10px;
}

/* ---------------------------------------------------------------- 目标 */
.hta-goal {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  padding: 11px 12px;
  margin-bottom: 9px;
  background: var(--dsw-alias-bg-base);
}
.hta-goal-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 6px;
}
.hta-goal-title { font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
.hta-goal[data-done="1"] .hta-goal-title {
  text-decoration: line-through;
  color: var(--dsw-alias-label-secondary);
}
.hta-kr {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 3px 0;
  font-size: 12px;
  line-height: 1.5;
}
.hta-kr[data-done="1"] { color: var(--dsw-alias-label-secondary); text-decoration: line-through; }

/* ---------------------------------------------------------------- 资讯 */
.hta-news-group { margin-bottom: 16px; }
.hta-news-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  padding-bottom: 5px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.hta-news-item {
  display: flex;
  gap: 10px;
  padding: 7px 0;
  border-bottom: 1px dashed var(--dsw-alias-border-l1);
  align-items: flex-start;
}
.hta-news-item:last-child { border-bottom: 0; }
.hta-news-time {
  flex: 0 0 62px;
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary);
  padding-top: 2px;
  font-variant-numeric: tabular-nums;
}
.hta-news-body { flex: 1 1 auto; min-width: 0; }
.hta-news-title {
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
  text-decoration: none;
  overflow-wrap: anywhere;
  display: block;
}
.hta-news-title:hover { color: var(--dsw-alias-brand-primary); text-decoration: underline; }
.hta-news-meta {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary);
  margin-top: 2px;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.hta-tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}

/* ---------------------------------------------------------------- 智能体 */
.hta-agent-row {
  display: flex;
  gap: 11px;
  align-items: center;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
  margin-bottom: 7px;
  cursor: pointer;
  transition: border-color 120ms ease, background 120ms ease;
  text-align: left;
  width: 100%;
  font: inherit;
  color: inherit;
}
.hta-agent-row:hover {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-2);
}
.hta-agent-dot {
  width: 7px; height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-state-idle-primary);
  flex: 0 0 auto;
}
.hta-agent-dot[data-running="1"] { background: var(--dsw-alias-state-success-primary); }
.hta-agent-title {
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hta-agent-meta {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary);
  margin-top: 1px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hta-ws-head {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  margin: 14px 0 6px;
  letter-spacing: .04em;
}
.hta-ws-head:first-child { margin-top: 0; }

/* ---------------------------------------------------------------- 图标 */
.hta-glyph { display: block; }

/* ---------------------------------------------------------- 导入状态栏 */
.hta-import {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 9px 12px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}
.hta-login-dot {
  width: 7px; height: 7px;
  border-radius: 50%;
  flex: 0 0 auto;
  background: var(--dsw-alias-state-idle-primary);
}
.hta-login-dot[data-state="logged-in"] { background: var(--dsw-alias-state-success-primary); }
.hta-login-dot[data-state="expired"] { background: var(--dsw-alias-state-error-primary); }
.hta-login-dot[data-state="stale"] { background: var(--dsw-alias-state-warn-primary); }
.hta-import-text { font-size: 12px; min-width: 0; overflow-wrap: anywhere; }
.hta-import-sub {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary);
  margin-top: 1px;
  overflow-wrap: anywhere;
}
.hta-import-actions { margin-left: auto; display: flex; gap: 6px; flex-wrap: wrap; }
/* 校区行上的「当前」标记：小、灰、不抢注意力，但能区分哪个是设置里选中的。 */
.hta-badge {
  flex: 0 0 auto;
  font-size: 10px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-subtle);
  color: var(--dsw-alias-label-secondary);
  border: 1px solid var(--dsw-alias-border-subtle);
}
.hta-import-detail {
  flex: 1 1 100%;
  margin-top: 4px;
  padding-top: 7px;
  border-top: 1px dashed var(--dsw-alias-border-l1);
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary);
  line-height: 1.7;
}
.hta-import-detail code {
  font-family: ui-monospace, "Cascadia Mono", "Consolas", monospace;
  font-size: 10px;
  overflow-wrap: anywhere;
}

/* 导入对话框里的来源卡片 */
.hta-source {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 9px;
  padding: 11px 12px;
  margin-bottom: 9px;
  background: var(--dsw-alias-bg-base);
}
.hta-source-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.hta-source-title { font-size: 12.5px; font-weight: 600; }
.hta-source-desc {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  line-height: 1.6;
  margin-bottom: 8px;
}
.hta-source-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  border-top: 1px dashed var(--dsw-alias-border-l1);
  font-size: 11.5px;
}
.hta-source-row:first-of-type { border-top: 0; }
.hta-source-path {
  flex: 1 1 auto;
  min-width: 0;
  font-family: ui-monospace, "Cascadia Mono", "Consolas", monospace;
  font-size: 10px;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.hta-snap-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 0;
  border-top: 1px solid var(--dsw-alias-border-l1);
  font-size: 11.5px;
}
.hta-snap-row:first-child { border-top: 0; }
.hta-snap-at {
  flex: 0 0 118px;
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary);
}
.hta-snap-label { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.hta-snap-counts {
  font-size: 10px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}

/* 本地课表导入：模板预览与文件选择 */
.hta-template {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  padding: 8px 10px;
  margin: 8px 0 10px;
  background: var(--dsw-alias-bg-layer-2);
}
.hta-template-title { font-size: 11.5px; font-weight: 600; margin-bottom: 4px; }
.hta-template-grid {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 10.5px;
}
.hta-template-grid th,
.hta-template-grid td {
  border: 1px solid var(--dsw-alias-border-l1);
  padding: 3px 5px;
  text-align: left;
  vertical-align: top;
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.hta-template-grid th {
  background: var(--dsw-alias-bg-layer-1);
  font-weight: 600;
}
.hta-file-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.hta-file-actions .hta-btn { text-decoration: none; }
.hta-file-input { display: none; }
`;
    /* @@CSS-END@@ */

    const { useState, useEffect, useMemo, useRef, useCallback } = React;

    /* ---------------------------------------------------------------- 文案 */

    let T = (key) => key;
    const zh = {
      title: 'HITA',
      brand: 'HITA',
      brandSub: '校园工作台',
      'tab.today': '今日',
      'tab.week': '课表',
      'tab.plans': '计划',
      'tab.news': '今日哈工大',
      'tab.more': '更多功能',
      'tab.agent': '智能体',
      'btn.refresh': '刷新',
      'btn.save': '保存',
      'btn.cancel': '取消',
      'btn.delete': '删除',
      'btn.add': '新增',
      'btn.edit': '编辑',
      'btn.import': '导入教务课表',
      'btn.exportIcs': '导出 .ics',
      'btn.today': '回到本周',
      'btn.prevWeek': '上一周',
      'btn.nextWeek': '下一周',
      'btn.markDone': '完成',
      'btn.newAgent': '新建会话',
      'btn.close': '关闭',
      'label.loading': '正在读取…',
      'label.empty': '还没有内容',
      'label.week': '第 {week} 周',
      'label.term': '学期',
      'label.startDate': '第 1 周周一',
      'label.totalWeeks': '总周数',
      'label.todayCourse': '今日课程',
      'label.todayPlan': '今日计划',
      'label.nextCourse': '下一节',
      'label.noCourse': '今天没有课',
      'label.noPlan': '今天还没有计划',
      'label.noMoreCourse': '今天的课都上完了',
      'label.progress': '完成度',
      'label.goals': '目标',
      'label.goalProgress': '目标进度',
      'label.exams': '近期考试',
      'label.noExam': '两周内没有考试',
      'label.examDays': '{n} 天后',
      'label.examToday': '今天',
      'label.weekOverview': '本周概览',
      'label.courses': '{n} 门课',
      'label.detail': '课程详情',
      'label.newCourse': '新增课程',
      'label.editCourse': '编辑课程',
      'label.courseName': '课程名',
      'label.teacher': '教师',
      'label.classroom': '教室',
      'label.dayOfWeek': '星期',
      'label.section': '节次',
      'label.timetableManage': '管理课表…',
      'label.timetableSwitchHint': '切换要看的课表',
      'label.timetableHint': '可以同时存在多份课表：教务导入的、自己排的、帮别人查的。页面上只看当前选中的那一份。',
      'label.timetableActive': '当前课表',
      'label.timetableImported': '导入',
      'label.timetableCustom': '自定义',
      'label.timetableUse': '设为当前',
      'label.timetableNewCustom': '新建自定义课表',
      'label.timetableNewImported': '新建导入课表',
      'label.timetableLast': '至少要保留一份课表',
      'label.timetableNone': '还没有课表。先新建一份，或从教务导入。',
      'label.timetableNameEmpty': '课表名称不能为空',
      'label.rename': '改名',
      'label.timeModeSection': '按节次',
      'label.timeModeCustom': '自定义时间',
      'label.sectionFrom': '从',
      'label.sectionTo': '到',
      'label.timeModeHint': '课表会画在 {section}',
      'label.beginSection': '起始节',
      'label.sectionCount': '节数',
      'label.weeks': '周次',
      'label.weeksHint': '如 1-16 或 1-16单；留空表示全学期',
      'label.color': '颜色',
      'label.note': '备注',
      'label.planTitle': '计划标题',
      'label.planDetail': '细节',
      'label.planDate': '日期',
      'label.planScope': '重复',
      'label.scopeDaily': '指定日期',
      'label.scopeWeekly': '每周',
      'label.start': '开始',
      'label.end': '结束',
      'label.kind': '类型',
      'label.priority': '优先级',
      'label.priority0': '普通',
      'label.priority1': '重要',
      'label.priority2': '紧急',
      'label.priority3': '最高',
      'label.newPlan': '新增计划',
      'label.editPlan': '编辑计划',
      'label.newGoal': '新增目标',
      'label.editGoal': '编辑目标',
      'label.goalTitle': '目标标题',
      'label.goalDetail': '动机与验收',
      'label.horizon': '周期',
      'label.due': '截止',
      'label.keyResults': '关键结果',
      'label.krAdd': '加一条关键结果',
      'label.krTitle': '关键结果',
      'label.horizon.week': '本周',
      'label.horizon.month': '本月',
      'label.horizon.term': '本学期',
      'label.horizon.year': '本年度',
      'label.activeGoals': '进行中',
      'label.doneGoals': '已完成',
      'label.markGoalDone': '标记完成',
      'label.reopenGoal': '重新打开',
      'label.importHint': '拉起浏览器到教务登录页，你手动登录一次，插件自动取回课表、考试与成绩。',
      'label.importNone': '还没有登录会话。点下面的「登录并导入」走一次浏览器登录。',
      'label.importDone': '导入完成：课程 {courses} 门，考试 {exams} 场',
      'label.newsAll': '全部',
      'label.newsRefresh': '重新抓取',
      'label.newsStale': '上次抓取 {time}',
      'label.newsEmpty': '没有抓到条目。可能是网络不通或上游改版。',
      'label.agentHint': '工作区与会话收在这里：点一条就进入对话，对话里可以直接让我改课表、排计划、设目标。',
      'label.noAgent': '还没有工作区。先在侧边栏新建一个。',
      'label.noSession': '这个工作区还没有会话',
      'label.ungrouped': '未分组会话',
      'label.sessions': '{n} 个会话',
      'label.running': '进行中',
      'label.storage': '数据位置',
      'label.day': '日',
      'label.week2': '周',
      'label.planDone': '{done}/{total} 已完成',
      'label.planOverdue': '已截止但未完成',
      'label.planOverdueCount': '{n} 条已截止但未完成',
      'label.planOverdueHint': '这些计划已经过了截止日期还没做完，已从今日清单移出，仍留在计划页里等你处理。',
      'label.planDue': '截止 {date}',
      'label.filter': '筛选',
      'label.tagNotice': '公告',
      'label.tagNews': '快讯',
      'label.tagTop': '要闻',
      'label.tagGeneral': '综合',
      'label.tagMedia': '媒体',
      'label.tagTopic': '专题',
      'label.conflict': '时段冲突',
      'label.errPrefix': '出错了',
      'label.todo': '待办',
      'label.done': '已完成',
      'tab.exams': '考试',
      'label.examsUpcoming': '待考',
      'label.examsPast': '已考',
      'label.examsUndated': '日期未识别',
      'label.noExams': '还没有考试安排',
      'label.noExamsHint': '可以点「新增考试」手工加，或在课表页导入教务。',
      'label.examTomorrow': '明天',
      'label.examPassed': '已考完',
      'label.newExam': '新增考试',
      'label.editExam': '编辑考试',
      'label.examName': '科目',
      'label.examType': '类型',
      'label.examDate': '日期',
      'label.examRoom': '考场',
      'label.examSeat': '座位',
      'label.examTimeHint': '填日期与起止时刻即可，课表会按节次表自动定位。',
      'label.scores': '成绩',
      'label.noScores': '还没有成绩记录',
      'label.noScoresHint': '可以手工补录，或在课表页导入教务成绩。',
      'label.addScore': '补录成绩',
      'label.editScore': '编辑成绩',
      'label.scoreName': '课程',
      'label.scoreValue': '成绩',
      'label.scoreCredit': '学分',
      'label.scoreInGpa': '参与学分绩',
      'label.scoreTerm': '学期',
      'label.weightedAvg': '加权学分绩',
      'label.creditsTotal': '参与学分',
      'label.noGpa': '算不了',
      'label.scored': '已出分 {n} 门',
      'label.estimatedHint': '含 {n} 门等级制折算（估算）',
      'label.failedCount': '{n} 门不及格',
      'label.scoreOnlyOfficial': '仅统计参与学分绩的课程',
      /* 成绩页：学期切换 + 分项成绩 + 官方学分绩 */
      'label.scoreTermAll': '全部学期',
      'label.scoreMidterm': '期中',
      'label.scoreFinal': '期末',
      'label.scoreComponents': '分项',
      'label.officialGpa': '总学分绩',
      'label.curriculum': '学分进度',
      'label.curriculumSub': '培养方案要求与已修学分',
      'label.curriculumEmpty': '还没有读取培养方案。点右上角「读取学分进度」，用已登录的教务会话读一次。',
      'label.curriculumRefresh': '读取学分进度',
      'label.curriculumRefreshing': '正在读取…',
      'label.curriculumTotal': '总学分',
      'label.curriculumCompleted': '已修学分',
      'label.curriculumCategories': '学分类别',
      'label.curriculumGroups': '培养课组',
      'label.curriculumSource': '数据来自',
      'label.curriculumRemaining': '还差 {n}',
      'label.curriculumRemainingLabel': '剩余学分',
      'label.curriculumPassed': '已修满',
      'label.curriculumCourses': '课程 {a}/{b}',
      'label.curriculumUnknown': '要求未知',
      'label.curriculumKeepLast': '刷新失败，下面是上一次成功结果',
      'label.curriculumCredits': '学分',
      'label.officialRank': '专业排名',
      'label.termGpa': '本学期学分绩',
      'label.termRank': '本学期排名',
      'label.gpaAll': 'GPA（全部）',
      'label.gpaExam': 'GPA（考试课）',
      'label.avgScore': '算术平均分',
      'label.weightedMean': '加权平均分',
      'label.rankOf': '第 {a} / 共 {b}',
      'label.notProvided': '教务未提供',
      'label.notProvidedHint': '这门课教务没有给分项成绩，只给了总评。',
      'label.officialHint': '学分绩与排名为教务原值，不由本地重算。',
      'label.scoreTermCount': '{n} 个学期',
      'label.openDetail': '查看分项',
      'label.closeDetail': '收起',
      'label.delete': '删除',
      'label.importStatus': '导入状态',
      'label.importStatusSub': '浏览器登录一次，之后可随时联网刷新',
      'label.updateBanner': '有新版本 {latest}（当前 {current}）',
      'label.updateView': '查看',
      'label.updateDismiss': '关闭提示',
      'label.updateFailed': '更新检查失败，稍后重试',
      'label.updateRetry': '重试',
      'label.updateTitle': '版本更新',
      'label.updateCurrent': '当前版本',
      'label.updateLatest': '最新版本',
      'label.updatePublished': '发布时间',
      'label.updateSeverity': '更新类型',
      'label.updateSeverityMajor': '主版本（可能有不兼容变化）',
      'label.updateSeverityMinor': '次版本（新增功能）',
      'label.updateSeverityPatch': '修订版本（问题修复）',
      'label.updateCompat': '兼容性',
      'label.updateCompatible': '与当前 DSH 兼容',
      'label.updateIncompatible': '需要 DSH {required}',
      'label.updateIncompatibleHint': '新版本需要 DSH {required}；当前环境不满足，请先升级 DSH。插件不会替你安装。',
      'label.updateCompatUnknown': '无法确认当前 DSH 版本；新版本要求 DSH {required}',
      'label.updateRelease': '查看发布说明',
      'label.updateInstall': '手动安装（由你执行）',
      'label.updateInstallHint': '插件不会自动安装或重启；确认后请在 plugin_manager 里执行：',
      'label.updateReadOnly': '只读提示：这里只展示信息，不会下载或安装。',
      'label.updateNone': '已是最新版本',
      'label.versionTitle': '版本',
      'label.versionSub': '当前版本 {version}',
      'label.updateCheck': '检查更新',
      'label.updateChecking': '正在检查…',
      'label.updateNotChecked': '尚未检查',
      'label.updateAvailableShort': '有新版本 {latest}',
      'label.previewTitle': '确认读取结果',
      'label.previewTheory': '理论课',
      'label.previewLabs': '实验课',
      'label.previewExams': '考试',
      'label.previewScores': '成绩',
      'label.previewNone': '没有读到内容',
      'label.previewConfirm': '确认导入',
      'label.previewDiscard': '放弃',
      'label.previewInGpa': '计入学分绩',
      'label.previewNotInGpa': '不计入学分绩',
      'label.import': '导入',
      'label.importTitle': '导入课表与考试',
      'label.importJwts': '从教务导入（浏览器登录）',
      'label.noSession': '还没有登录会话',
      'label.importUseSession': '用已保存会话刷新',
      'label.loginAndImport': '导入',
      'label.loginFlowHint': '优先用已保存的会话直接读取；会话失效时才打开浏览器登录',
      'label.waitingLogin': '等待浏览器登录完成（最多 5 分钟）…',
      'label.noBrowser': '没找到浏览器（需要 Edge 或 Chrome）',
      'label.importJwtsDesc': '点「导入」会打开一个浏览器窗口，你在里面登录学校账号即可；插件只取回登录后的会话，再用它抓取课表、考试与成绩。密码只经过学校自己的页面。本部、深圳、威海三个校区各有自己的入口，登录一次即可。',
    'label.campusCurrent': '当前',
    'label.sessionSaved': '已保存会话（{n} 条 Cookie，{at}）',
    'label.sessionOtherCampus': '会话属于 {campus}，这个校区还没有',
      'label.importIcs': '从日历文件导入',
      'label.importIcsDesc': '读 .ics 文件（学校校历、手机日历导出、HITA 生成的 schedule.ics），按周次还原成课表。',
      'label.importFile': '从课表文件导入',
      'label.importFileDesc': '支持 .xls / .xlsx / .csv / .txt。表格可以是「星期一…星期日 × 第1,2节」的课表网格，也可以是「课程名称 / 星期 / 节次 / 周次」的清单。',
      'label.importFileTemplate': '导入模板',
      'label.importFileTemplateDesc': '不确定格式就下载模板：xls/xlsx 是课表网格，csv/txt 是清单。照着填，再从这里导入。',
      'label.importFileExample': '网格模板长这样：第一行课名，第二行「教师[周次]周教室」',
      'label.templateXls': '下载 .xls 模板',
      'label.templateXlsx': '下载 .xlsx 模板',
      'label.templateCsv': '下载 .csv 模板',
      'label.templateTxt': '下载 .txt 模板',
      'label.importFilePick': '选择文件…',
      'label.importFilePath': '或直接填绝对路径',
      'label.importFileScanning': '正在找课表文件…',
      'label.importFileFound': '这些文件可以直接导入：',
      'label.noLocalFiles': '没找到课表文件（扫了插件数据目录、下载、桌面、文档）。',
      'label.importDoneFile': '本地导入完成：课程 {courses} 门',
      'label.importDoneFileSkipped': '本地导入完成：课程 {courses} 门，跳过 {skipped} 行',
      'label.importFileReadFailed': '读不了这个文件，请换一个再试。',
      'label.importRollback': '回退',
      'label.importRollbackTitle': '回退到上一版',
      'label.importRollbackDesc': '每次导入前都会自动存一份快照；回退只恢复课程/考试/成绩，不动计划与目标。',
      'label.noSnapshots': '还没有快照。导入一次之后就能回退。',
      'label.noIcs': '没找到 .ics 文件（扫了插件数据目录、下载、桌面、文档）。',
      'label.icsPick': '选择文件',
      'label.icsPath': '或直接填绝对路径',
      'label.loginLoggedIn': '教务已登录',
      'label.loginExpired': '教务会话已失效',
      'label.loginStale': '登录状态可能已过期',
      'label.loginUnknown': '检测不到登录状态',
      'label.loginHitaMissing': '没找到可用浏览器',
      'label.loginProbe': '联网确认',
      'label.loginProbeHint': '真的发一次请求问教务（1-3 秒），比看文件时间准',
      'label.probedAt': '确认于',
      'label.loginLive': '联网确认',
      'label.loginLocal': '本地判断',
      'label.loginRunning': '登录进行中',
      'label.loginFinished': '已结束',
      'label.loginStart': '开始登录（打开浏览器）',
      'label.loginNudge': '推一把',
      'label.readTimetable': '读取课表信息',
      'label.loginNudgeHint': '卡在网关就替你进教务，已在教务就重试抓数据',
      'label.loginOk': '已进入教务并读到课表',
      'label.loginTimeout': '等了 6 分钟还没登录完成。请重试，注意别中途关掉浏览器。',
      'label.trySession': '正在用已保存的会话读取…',
      'label.needLogin': '会话已失效，需要重新登录一次',
      'label.stageUnknown': '还没开始',
      'label.stageCas': '① 统一身份认证（请在浏览器里登录）',
      'label.stagePortal': '② 网关已放行，正在进教务',
      'label.stageRegistrarLogin': '③ 教务登录中',
      'label.stageRegistrar': '④ 已进入教务',
      'label.loginCheckedAt': '检测时间',
      'label.snapshotSummary': '已有 {n} 份导入快照，最近一次：{at} · {label}',
      'label.importCounts': '课程 {courses} · 考试 {exams}',
      'label.importDoneJwts': '联网导入完成：课程 {courses} 门（含实验 {experiments} 门），考试 {exams} 场，成绩 {scores} 条',
      'label.importDoneIcs': '日历导入完成：课程 {courses} 门，考试 {exams} 场',
      'label.importRestored': '已回退到 {at}',
      'label.importEvidence': '检测依据',
      'label.detail': '详情',
      'label.hide': '收起',
      'label.snapshotAt': '时间',
      'label.snapshotWhat': '内容',
      /* 「更多功能」页：卡片式入口，低频工具收在这里。 */
      'label.moreSub': '低频工具收在这里，核心页签保持清爽。以后加功能只需要注册一张新卡。',
      'label.moreEnter': '进入',
      'label.moreBack': '更多功能',
      'label.moreEmptyRooms': '空教室查询',
      'label.moreEmptyRoomsSub': '按日期、节次和教学楼查教务的实时空教室；只读。',
      /* 空教室查询页：字段、状态与数据来源。 */
      'label.emptyRooms': '空教室',
      'label.emptyRoomsSub': '只读 · 查询教务空教室，会话过期时用最近缓存',
      'label.emptyRoomsOpen': '查空教室 →',
      'label.emptyRoomsShortcut': '日期、节次、教学楼与结果都在「更多功能 → 空教室查询」里。',
      'label.emptyRoomsPageSub': '按日期、节次和教学楼查教务的空教室；只读，不会改课表或触发导入。',
      'label.emptyRoomsDate': '日期',
      'label.emptyRoomsBegin': '起始节',
      'label.emptyRoomsEnd': '结束节',
      'label.emptyRoomsCampus': '校区',
      'label.emptyRoomsBuilding': '教学楼',
      'label.emptyRoomsAllBuildings': '全部教学楼',
      'label.emptyRoomsBuildingHint': '如「正心楼」；留空查全部教学楼',
      'label.emptyRoomsBuildingLoading': '正在读取教学楼列表…',
      'label.emptyRoomsBuildingFallback': '没读到教学楼列表，可直接填楼名。',
      'label.emptyRoomsQuery': '查询',
      'label.emptyRoomsBusy': '查询中…',
      'label.emptyRoomsBusyHint': '正在查教学楼，全部教学楼可能要 10 秒左右，请稍候…',
      'label.emptyRoomsEmpty': '这个时段没有空闲教室',
      'label.emptyRoomsEmptyHint': '这不是查询失败；可以换一个日期或节次再试。',
      'label.emptyRoomsExpired': '教务会话已过期 · 数据来自 {date}',
      'label.emptyRoomsRelogin': '重新登录',
      'label.emptyRoomsLogin': '登录教务',
      'label.emptyRoomsCachedAt': '缓存 · 抓取自 {time}',
      'label.emptyRoomsLiveAt': '实时查询 · 抓取于 {time}',
      'label.emptyRoomsError': '查询失败：{message}',
      'label.emptyRoomsCapacity': '{n} 人',
      'label.emptyRoomsCapacityNone': '—',
      'label.emptyRoomsCount': '{n} 间空闲教室',
      'label.emptyRoomsNeedLogin': '先登录教务才能查空教室',
      'label.emptyRoomsNeedLoginHint': '登录一次即可复用会话；查询只读，不会改课表、考试或成绩。',
      'label.emptyRoomsNetwork': '连不上教务，请检查网络或 VPN',
      'label.emptyRoomsRetry': '重试',
      'label.emptyRoomsBadRequest': '查询参数不正确',
      'label.emptyRoomsDateError': '请选择有效日期（yyyy-mm-dd）。',
      'label.emptyRoomsSectionError': '节次必须是 1-12 的整数。',
      'label.emptyRoomsRangeError': '结束节不能小于起始节。',
      'label.emptyRoomsUnsupportedCampus': '空闲教室目前只支持本部本科；当前选择的是{campus}，请换成本部本科。',
      'label.emptyRoomsPartial': '部分教学楼查询失败，结果可能不完整：',
      'label.emptyRoomsUnknownError': '查询失败，请稍后重试。',
      /* 教室使用状况：按教室反查占用，和空教室共用同一套来源口径。 */
      'label.moreRoomUsage': '教室使用状况',
      'label.moreRoomUsageSub': '按教室反查某天的占用、课程与教师；只读。',
      'label.roomUsagePageSub': '按教室反查教务的占用网格，能补本地课表的课程名 / 教师 / 周次；只读，不会改课表或触发导入。',
      'label.roomUsageRooms': '教室',
      'label.roomUsageRoomsPlaceholder': '正心603,致知21',
      'label.roomUsageRoomsHint': '可写「正心603」「正心楼-正心603」「正心 603」；多间用逗号分隔。',
      'label.roomUsageRoomsError': '至少填一间教室，例如「正心603」。',
      'label.roomUsageRoomsTooMany': '一次最多查 {n} 间教室。',
      'label.roomUsageBlockHint': '状态按教务的两节连排块（1-2 / 3-4 / …）给出；一个块内的两节不能拆开判断。',
      'label.roomUsageCount': '{n} 间教室',
      'label.roomUsageOccupied': '占用',
      'label.roomUsageFree': '空闲',
      'label.roomUsageUnknown': '未知',
      'label.roomUsageUnknownDetail': '教务网格认不出，未当成空闲',
      'label.roomUsageGridOnly': '教务占用；本地课表里没有对应课程',
      'label.roomUsageWeeks': '{weeks}周',
      'label.roomUsageNeedLogin': '先登录教务才能查教室使用状况',
      'label.roomUsageNeedLoginHint': '登录一次即可复用会话；查询只读，不会改课表、考试或成绩。',
      'label.roomUsageUnsupportedCampus': '教室使用状况目前只支持本部本科；当前选择的是{campus}，请换成本部本科。',
      'label.roomUsagePartial': '部分教学楼查询失败，相关教室标为未知：',
      'label.roomUsageBusyHint': '正在查教学楼的占用网格，请稍候…',
      'campus.benbu': '本部本科',
      'campus.benbu-grad': '本部研究生',
      'campus.shenzhen': '深圳',
      'campus.weihai': '威海',
    };
    const en = {
      title: 'HITA',
      brand: 'HITA',
      brandSub: 'Campus workspace',
      'tab.today': 'Today',
      'tab.week': 'Timetable',
      'tab.plans': 'Plans',
      'tab.news': 'HIT Today',
      'tab.more': 'More',
      'tab.agent': 'Agents',
      'btn.refresh': 'Refresh',
      'btn.save': 'Save',
      'btn.cancel': 'Cancel',
      'btn.delete': 'Delete',
      'btn.add': 'Add',
      'btn.edit': 'Edit',
      'btn.import': 'Import from registrar',
      'btn.exportIcs': 'Export .ics',
      'btn.today': 'This week',
      'btn.prevWeek': 'Previous week',
      'btn.nextWeek': 'Next week',
      'btn.markDone': 'Done',
      'btn.newAgent': 'New session',
      'btn.close': 'Close',
      'label.loading': 'Loading…',
      'label.empty': 'Nothing here yet',
      'label.week': 'Week {week}',
      'label.term': 'Term',
      'label.startDate': 'Week 1 Monday',
      'label.totalWeeks': 'Weeks',
      'label.todayCourse': "Today's classes",
      'label.todayPlan': "Today's plans",
      'label.nextCourse': 'Next',
      'label.noCourse': 'No classes today',
      'label.noPlan': 'No plans today',
      'label.noMoreCourse': 'All classes finished',
      'label.progress': 'Progress',
      'label.goals': 'Goals',
      'label.goalProgress': 'Goal progress',
      'label.exams': 'Upcoming exams',
      'label.noExam': 'No exams in two weeks',
      'label.examDays': 'in {n} days',
      'label.examToday': 'today',
      'label.weekOverview': 'This week',
      'label.courses': '{n} courses',
      'label.detail': 'Course',
      'label.newCourse': 'New course',
      'label.editCourse': 'Edit course',
      'label.courseName': 'Course',
      'label.teacher': 'Teacher',
      'label.classroom': 'Room',
      'label.dayOfWeek': 'Weekday',
      'label.section': 'Section',
      'label.timetableManage': 'Manage timetables…',
      'label.timetableSwitchHint': 'Switch which timetable to show',
      'label.timetableHint': 'You can keep several: imported from the registrar, your own, or one for a friend. The page shows only the selected one.',
      'label.timetableActive': 'Current',
      'label.timetableImported': 'imported',
      'label.timetableCustom': 'custom',
      'label.timetableUse': 'Show this',
      'label.timetableNewCustom': 'New custom timetable',
      'label.timetableNewImported': 'New imported timetable',
      'label.timetableLast': 'Keep at least one timetable',
      'label.timetableNone': 'No timetable yet. Create one, or import from the registrar.',
      'label.timetableNameEmpty': 'Name cannot be empty',
      'label.rename': 'Rename',
      'label.timeModeSection': 'By section',
      'label.timeModeCustom': 'Custom time',
      'label.sectionFrom': 'from',
      'label.sectionTo': 'to',
      'label.timeModeHint': 'Drawn at {section}',
      'label.beginSection': 'First section',
      'label.sectionCount': 'Sections',
      'label.weeks': 'Weeks',
      'label.weeksHint': 'e.g. 1-16 or 1-16 odd; empty means all term',
      'label.color': 'Color',
      'label.note': 'Note',
      'label.planTitle': 'Title',
      'label.planDetail': 'Details',
      'label.planDate': 'Date',
      'label.planScope': 'Repeat',
      'label.scopeDaily': 'One date',
      'label.scopeWeekly': 'Weekly',
      'label.start': 'Start',
      'label.end': 'End',
      'label.kind': 'Kind',
      'label.priority': 'Priority',
      'label.priority0': 'Normal',
      'label.priority1': 'Important',
      'label.priority2': 'Urgent',
      'label.priority3': 'Top',
      'label.newPlan': 'New plan',
      'label.editPlan': 'Edit plan',
      'label.newGoal': 'New goal',
      'label.editGoal': 'Edit goal',
      'label.goalTitle': 'Goal',
      'label.goalDetail': 'Why and how to verify',
      'label.horizon': 'Horizon',
      'label.due': 'Due',
      'label.keyResults': 'Key results',
      'label.krAdd': 'Add a key result',
      'label.krTitle': 'Key result',
      'label.horizon.week': 'This week',
      'label.horizon.month': 'This month',
      'label.horizon.term': 'This term',
      'label.horizon.year': 'This year',
      'label.activeGoals': 'Active',
      'label.doneGoals': 'Done',
      'label.markGoalDone': 'Mark done',
      'label.reopenGoal': 'Reopen',
      'label.importHint': 'Opens a browser on the registrar sign-in page; sign in once and the plugin pulls your timetable, exams and scores.',
      'label.importNone': 'No session yet. Press "Sign in and import" below to run the browser sign-in flow.',
      'label.importDone': 'Imported: {courses} courses, {exams} exams',
      'label.newsAll': 'All',
      'label.newsRefresh': 'Fetch again',
      'label.newsStale': 'Fetched {time}',
      'label.newsEmpty': 'No items. Either the network is down or the site changed.',
      'label.agentHint': 'Workspaces and sessions live here: open one to chat, and ask me to edit the timetable, add plans, or set goals.',
      'label.noAgent': 'No workspace yet. Create one in the sidebar first.',
      'label.noSession': 'No sessions in this workspace',
      'label.ungrouped': 'Ungrouped sessions',
      'label.sessions': '{n} sessions',
      'label.running': 'Running',
      'label.storage': 'Data location',
      'label.day': 'D',
      'label.week2': 'W',
      'label.planDone': '{done}/{total} done',
      'label.planOverdue': 'Overdue',
      'label.planOverdueCount': '{n} overdue',
      'label.planOverdueHint': 'Past their due date and still unfinished; removed from today, kept here for you.',
      'label.planDue': 'Due {date}',
      'label.filter': 'Filter',
      'label.tagNotice': 'Notice',
      'label.tagNews': 'News',
      'label.tagTop': 'Top',
      'label.tagGeneral': 'General',
      'label.tagMedia': 'Media',
      'label.tagTopic': 'Topic',
      'label.conflict': 'Overlap',
      'label.errPrefix': 'Error',
      'label.todo': 'To do',
      'label.done': 'Done',
      'tab.exams': 'Exams',
      'label.examsUpcoming': 'Upcoming',
      'label.examsPast': 'Taken',
      'label.examsUndated': 'Undated',
      'label.noExams': 'No exams scheduled',
      'label.noExamsHint': 'Add one manually, or import from the registrar on the timetable page.',
      'label.examTomorrow': 'Tomorrow',
      'label.examPassed': 'Done',
      'label.newExam': 'New exam',
      'label.editExam': 'Edit exam',
      'label.examName': 'Subject',
      'label.examType': 'Type',
      'label.examDate': 'Date',
      'label.examRoom': 'Room',
      'label.examSeat': 'Seat',
      'label.examTimeHint': 'Date plus start and end is enough; the timetable places it by the section table.',
      'label.scores': 'Scores',
      'label.noScores': 'No scores recorded',
      'label.noScoresHint': 'Record one manually, or import from the registrar on the timetable page.',
      'label.addScore': 'Record a score',
      'label.editScore': 'Edit score',
      'label.scoreName': 'Course',
      'label.scoreValue': 'Score',
      'label.scoreCredit': 'Credits',
      'label.scoreInGpa': 'Counts toward GPA',
      'label.scoreTerm': 'Term',
      'label.weightedAvg': 'Weighted average',
      'label.creditsTotal': 'Credits counted',
      'label.noGpa': 'Not computable',
      'label.scored': '{n} graded',
      'label.estimatedHint': '{n} converted from letter grades (estimated)',
      'label.failedCount': '{n} failed',
      'label.scoreOnlyOfficial': 'Only courses counting toward GPA',
      'label.scoreTermAll': 'All terms',
      'label.scoreMidterm': 'Midterm',
      'label.scoreFinal': 'Final',
      'label.scoreComponents': 'Breakdown',
      'label.officialGpa': 'Overall GPA score',
      'label.curriculum': 'Credit progress',
      'label.curriculumSub': 'Degree requirements vs completed credits',
      'label.curriculumEmpty': 'No curriculum loaded yet. Use "Load credit progress" with a signed-in registrar session.',
      'label.curriculumRefresh': 'Load credit progress',
      'label.curriculumRefreshing': 'Loading…',
      'label.curriculumTotal': 'Required credits',
      'label.curriculumCompleted': 'Completed credits',
      'label.curriculumCategories': 'Credit categories',
      'label.curriculumGroups': 'Curriculum groups',
      'label.curriculumSource': 'Data from',
      'label.curriculumRemaining': '{n} remaining',
      'label.curriculumRemainingLabel': 'Credits remaining',
      'label.curriculumPassed': 'Complete',
      'label.curriculumCourses': 'Courses {a}/{b}',
      'label.curriculumUnknown': 'Requirement unknown',
      'label.curriculumKeepLast': 'Refresh failed; showing the last successful result',
      'label.curriculumCredits': 'credits',
      'label.officialRank': 'Major rank',
      'label.termGpa': 'Term GPA score',
      'label.termRank': 'Term rank',
      'label.gpaAll': 'GPA (all)',
      'label.gpaExam': 'GPA (exam courses)',
      'label.avgScore': 'Arithmetic mean',
      'label.weightedMean': 'Weighted mean',
      'label.rankOf': '{a} of {b}',
      'label.notProvided': 'Not provided',
      'label.notProvidedHint': 'The registrar gave only a final grade for this course.',
      'label.officialHint': 'GPA score and rank are registrar values, never recomputed locally.',
      'label.scoreTermCount': '{n} terms',
      'label.openDetail': 'Breakdown',
      'label.closeDetail': 'Collapse',
      'label.delete': 'Delete',
      'label.importStatus': 'Import status',
      'label.importStatusSub': 'Sign in once in a browser; refresh live any time after',
      'label.updateBanner': 'Version {latest} is available (current {current})',
      'label.updateView': 'View',
      'label.updateDismiss': 'Dismiss',
      'label.updateFailed': 'Update check failed, try again later',
      'label.updateRetry': 'Retry',
      'label.updateTitle': 'Version update',
      'label.updateCurrent': 'Current version',
      'label.updateLatest': 'Latest version',
      'label.updatePublished': 'Published',
      'label.updateSeverity': 'Update type',
      'label.updateSeverityMajor': 'Major (possibly breaking)',
      'label.updateSeverityMinor': 'Minor (new features)',
      'label.updateSeverityPatch': 'Patch (fixes)',
      'label.updateCompat': 'Compatibility',
      'label.updateCompatible': 'Compatible with this DSH',
      'label.updateIncompatible': 'Requires DSH {required}',
      'label.updateIncompatibleHint': 'This version requires DSH {required}, which this environment does not meet. Update DSH first; the plugin will not install it for you.',
      'label.updateCompatUnknown': 'Cannot determine this DSH version; new version requires DSH {required}',
      'label.updateRelease': 'Release notes',
      'label.updateInstall': 'Manual install (you run it)',
      'label.updateInstallHint': 'The plugin never installs or restarts anything; run this in plugin_manager:',
      'label.updateReadOnly': 'Read-only notice: information only, nothing is downloaded or installed.',
      'label.updateNone': 'Already up to date',
      'label.versionTitle': 'Version',
      'label.versionSub': 'Current version {version}',
      'label.updateCheck': 'Check for updates',
      'label.updateChecking': 'Checking…',
      'label.updateNotChecked': 'Not checked yet',
      'label.updateAvailableShort': 'Version {latest} is available',
      'label.previewTitle': 'Review what was read',
      'label.previewTheory': 'Courses',
      'label.previewLabs': 'Lab courses',
      'label.previewExams': 'Exams',
      'label.previewScores': 'Scores',
      'label.previewNone': 'Nothing read',
      'label.previewConfirm': 'Import these',
      'label.previewDiscard': 'Discard',
      'label.previewInGpa': 'counts for GPA',
      'label.previewNotInGpa': 'not counted',
      'label.import': 'Import',
      'label.importTitle': 'Import timetable and exams',
      'label.importJwts': 'From the registrar (browser sign-in)',
      'label.noSession': 'No saved session',
      'label.importUseSession': 'Refresh with saved session',
      'label.loginAndImport': 'Import',
      'label.loginFlowHint': 'Reads with the saved session first; only opens a browser when that session is gone',
      'label.waitingLogin': 'Waiting for the browser sign-in (up to 5 minutes)…',
      'label.noBrowser': 'No browser found (Edge or Chrome required)',
      'label.importJwtsDesc': 'Opens a browser window where you sign in to the university account. The plugin only takes back the resulting session and uses it to fetch the timetable, exams, and scores. Your password never leaves the official page. Harbin, Shenzhen, and Weihai each have their own entry; one sign-in is enough.',
    'label.campusCurrent': 'current',
    'label.sessionSaved': 'Session saved ({n} cookies, {at})',
    'label.sessionOtherCampus': 'The session belongs to {campus}; this campus has none yet',
      'label.importIcs': 'From a calendar file',
      'label.importIcsDesc': 'Reads an .ics file (school calendar, phone export, or the schedule.ics HITA wrote) and restores it into weekly courses.',
      'label.importFile': 'From a timetable file',
      'label.importFileDesc': 'Supports .xls / .xlsx / .csv / .txt. The table can be a timetable grid (Monday…Sunday × sections 1,2…) or a list with course / weekday / sections / weeks columns.',
      'label.importFileTemplate': 'Import template',
      'label.importFileTemplateDesc': 'Not sure about the format? Download a template: xls/xlsx are timetable grids, csv/txt are lists. Fill one in and import it here.',
      'label.importFileExample': 'The grid template looks like this: course name on the first line, teacher[weeks]week room on the second',
      'label.templateXls': 'Download .xls',
      'label.templateXlsx': 'Download .xlsx',
      'label.templateCsv': 'Download .csv',
      'label.templateTxt': 'Download .txt',
      'label.importFilePick': 'Choose a file…',
      'label.importFilePath': 'Or type an absolute path',
      'label.importFileScanning': 'Looking for timetable files…',
      'label.importFileFound': 'These files can be imported directly:',
      'label.noLocalFiles': 'No timetable file found (checked the plugin data dir, Downloads, Desktop, Documents).',
      'label.importDoneFile': 'Local import: {courses} courses',
      'label.importDoneFileSkipped': 'Local import: {courses} courses, {skipped} rows skipped',
      'label.importFileReadFailed': 'Could not read this file. Try another one.',
      'label.importRollback': 'Roll back',
      'label.importRollbackTitle': 'Roll back to the previous version',
      'label.importRollbackDesc': 'Every import saves a snapshot first; rolling back restores courses, exams, and scores only — plans and goals stay.',
      'label.noSnapshots': 'No snapshots yet. Import once and you can roll back.',
      'label.noIcs': 'No .ics file found (checked the plugin data dir, Downloads, Desktop, Documents).',
      'label.icsPick': 'Choose file',
      'label.icsPath': 'Or type an absolute path',
      'label.loginLoggedIn': 'Registrar signed in',
      'label.loginExpired': 'Registrar session expired',
      'label.loginStale': 'Session may be stale',
      'label.loginUnknown': 'Sign-in state unknown',
      'label.loginHitaMissing': 'No usable browser found',
      'label.loginProbe': 'Check live',
      'label.loginProbeHint': 'Actually asks the registrar (1-3s); more reliable than file timestamps',
      'label.probedAt': 'checked at',
      'label.loginLive': 'live',
      'label.loginLocal': 'local',
      'label.loginRunning': 'Signing in',
      'label.loginFinished': 'Finished',
      'label.loginStart': 'Start sign-in (opens browser)',
      'label.loginNudge': 'Nudge',
      'label.readTimetable': 'Read timetable',
      'label.loginNudgeHint': 'If stuck at the gateway, opens the registrar; if already there, retries the fetch',
      'label.loginOk': 'Reached the registrar and read the timetable',
      'label.loginTimeout': 'Not finished after 6 minutes. Try again and keep the browser window open.',
      'label.trySession': 'Reading with the saved session…',
      'label.needLogin': 'Session expired — signing in again',
      'label.stageUnknown': 'Not started',
      'label.stageCas': '① Unified sign-in (use the browser)',
      'label.stagePortal': '② Gateway passed, entering the registrar',
      'label.stageRegistrarLogin': '③ Registrar signing in',
      'label.stageRegistrar': '④ Inside the registrar',
      'label.loginCheckedAt': 'checked',
      'label.snapshotSummary': '{n} import snapshots; latest {at} · {label}',
      'label.importCounts': '{courses} courses · {exams} exams',
      'label.importDoneJwts': 'Live import: {courses} courses ({experiments} lab), {exams} exams, {scores} scores',
      'label.importDoneIcs': 'Imported from calendar: {courses} courses, {exams} exams',
      'label.importRestored': 'Rolled back to {at}',
      'label.importEvidence': 'Evidence',
      'label.detail': 'Details',
      'label.hide': 'Hide',
      'label.snapshotAt': 'When',
      'label.snapshotWhat': 'Contents',
      /* More features page: card entries for low-frequency tools. */
      'label.moreSub': 'Low-frequency tools live here so the main tabs stay quiet. Adding one is just another card.',
      'label.moreEnter': 'Open',
      'label.moreBack': 'More features',
      'label.moreEmptyRooms': 'Empty-room search',
      'label.moreEmptyRoomsSub': 'Find empty rooms by date, sections and building; read-only.',
      /* Empty-room page: fields, states and data source. */
      'label.emptyRooms': 'Empty rooms',
      'label.emptyRoomsSub': 'Read-only · queries the registrar, falls back to cache when the session expires',
      'label.emptyRoomsOpen': 'Find empty rooms →',
      'label.emptyRoomsShortcut': 'Date, sections, building and results live in More features → Empty-room search.',
      'label.emptyRoomsPageSub': 'Find empty rooms by date, sections and building. Read-only; it does not change your timetable or import anything.',
      'label.emptyRoomsDate': 'Date',
      'label.emptyRoomsBegin': 'From section',
      'label.emptyRoomsEnd': 'To section',
      'label.emptyRoomsCampus': 'Campus',
      'label.emptyRoomsBuilding': 'Building',
      'label.emptyRoomsAllBuildings': 'All buildings',
      'label.emptyRoomsBuildingHint': 'e.g. Zhengxin; leave empty for all buildings',
      'label.emptyRoomsBuildingLoading': 'Loading the building list…',
      'label.emptyRoomsBuildingFallback': 'Could not load the building list; type a building name instead.',
      'label.emptyRoomsQuery': 'Search',
      'label.emptyRoomsBusy': 'Searching…',
      'label.emptyRoomsBusyHint': 'Querying buildings; all buildings can take about 10 seconds, please wait…',
      'label.emptyRoomsEmpty': 'No empty rooms in this slot',
      'label.emptyRoomsEmptyHint': 'This is not a failure; try another date or section.',
      'label.emptyRoomsExpired': 'Registrar session expired · data from {date}',
      'label.emptyRoomsRelogin': 'Sign in again',
      'label.emptyRoomsLogin': 'Sign in to registrar',
      'label.emptyRoomsCachedAt': 'Cached · fetched {time}',
      'label.emptyRoomsLiveAt': 'Live · fetched {time}',
      'label.emptyRoomsError': 'Search failed: {message}',
      'label.emptyRoomsCapacity': '{n} seats',
      'label.emptyRoomsCapacityNone': '—',
      'label.emptyRoomsCount': '{n} empty rooms',
      'label.emptyRoomsNeedLogin': 'Sign in to the registrar to search empty rooms',
      'label.emptyRoomsNeedLoginHint': 'Sign in once and this page reuses the session; the search is read-only and will not change your timetable, exams or scores.',
      'label.emptyRoomsNetwork': 'Cannot reach the registrar; check your network or VPN',
      'label.emptyRoomsRetry': 'Retry',
      'label.emptyRoomsBadRequest': 'Invalid search parameters',
      'label.emptyRoomsDateError': 'Choose a valid date (yyyy-mm-dd).',
      'label.emptyRoomsSectionError': 'Sections must be integers from 1 to 12.',
      'label.emptyRoomsRangeError': 'The end section cannot be earlier than the start section.',
      'label.emptyRoomsUnsupportedCampus': 'Empty-room search only supports the main campus (undergraduate); “{campus}” is selected, please switch to it.',
      'label.emptyRoomsPartial': 'Some buildings failed; results may be incomplete:',
      'label.emptyRoomsUnknownError': 'Search failed; please try again later.',
      /* Room usage: reverse lookup by room, sharing the same source semantics as empty rooms. */
      'label.moreRoomUsage': 'Room usage',
      'label.moreRoomUsageSub': 'Look up a room by day: occupancy, course and teacher; read-only.',
      'label.roomUsagePageSub': 'Reverse the registrar occupancy grid by room and add course / teacher / weeks from your local timetable. Read-only; it does not change your timetable or import anything.',
      'label.roomUsageRooms': 'Rooms',
      'label.roomUsageRoomsPlaceholder': 'Zhengxin 603, Zhizhi 21',
      'label.roomUsageRoomsHint': 'Accepts “Zhengxin 603”, “Zhengxin-603” or “Zhengxin 603”; separate rooms with commas.',
      'label.roomUsageRoomsError': 'Enter at least one room, e.g. “Zhengxin 603”.',
      'label.roomUsageRoomsTooMany': 'At most {n} rooms per request.',
      'label.roomUsageBlockHint': 'Statuses follow the registrar two-section blocks (1-2 / 3-4 / …); the two sections in a block cannot be judged separately.',
      'label.roomUsageCount': '{n} rooms',
      'label.roomUsageOccupied': 'Occupied',
      'label.roomUsageFree': 'Free',
      'label.roomUsageUnknown': 'Unknown',
      'label.roomUsageUnknownDetail': 'The registrar grid could not be recognised; not treated as free',
      'label.roomUsageGridOnly': 'Occupied in the registrar; no matching course in your timetable',
      'label.roomUsageWeeks': '{weeks}',
      'label.roomUsageNeedLogin': 'Sign in to the registrar to look up room usage',
      'label.roomUsageNeedLoginHint': 'Sign in once and this page reuses the session; the lookup is read-only and will not change your timetable, exams or scores.',
      'label.roomUsageUnsupportedCampus': 'Room usage only supports the main campus (undergraduate); “{campus}” is selected, please switch to it.',
      'label.roomUsagePartial': 'Some buildings failed; those rooms are marked unknown:',
      'label.roomUsageBusyHint': 'Querying the building occupancy grid, please wait…',
      'campus.benbu': 'Main campus (undergraduate)',
      'campus.benbu-grad': 'Main campus (graduate)',
      'campus.shenzhen': 'Shenzhen',
      'campus.weihai': 'Weihai',
    };

    /** 节次时间表（本部）。与服务端 lib/store.js 同一份数据，只用于画左侧轴。 */
    const SECTION_TIMES = [
      ['08:00', '08:50'], ['08:55', '09:45'],
      ['10:00', '10:50'], ['10:55', '11:45'],
      ['13:45', '14:35'], ['14:40', '15:30'],
      ['15:45', '16:35'], ['16:40', '17:30'],
      ['18:30', '19:20'], ['19:25', '20:15'],
      ['20:30', '21:20'], ['21:25', '22:15'],
    ];

    const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

    /**
     * 实验课三类的中文名。
     *
     * sjjx 一张表里混了三门课（大学物理实验 / 光电实验 / 3D 打印实践），
     * 确认弹窗按这个分组显示，用户能直接看出 18 + 2 + 5 的构成，
     * 而不是笼统的「25 门实验」。分类规则在服务端
     * `lib/experiments.js` 的 `classifyExperiment`，这里只负责取名。
     */
    const LAB_KIND_LABELS = {
      physics: '大学物理实验',
      optoelectronics: '光电实验',
      practice3d: '3D 打印实践',
    };

    /**
     * HH:mm 落到节次表第几节。与服务端 lib/schedule.js 的 sectionOfClock 同一规则：
     * 落在某节区间内取那一节；落在课间空隙时吸附到最近的节次边界；认不出返回 0。
     * 两份实现必须同步 —— 一处改了另一处不改，编辑器提示和网格位置就会对不上。
     * @param {string} clock HH:mm
     * @returns {number} 1..12，或 0
     */
    function sectionOfClock(clock) {
      const text = String(clock ?? '').slice(0, 5);
      if (!/^\d{2}:\d{2}$/.test(text)) return 0;
      for (let i = 0; i < SECTION_TIMES.length; i++) {
        const [start, end] = SECTION_TIMES[i];
        if (text >= start && text < end) return i + 1;
      }
      const toMinutes = (value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
      const target = toMinutes(text);
      let best = 0;
      let bestDistance = Infinity;
      for (let i = 0; i < SECTION_TIMES.length; i++) {
        for (const boundary of SECTION_TIMES[i]) {
          const distance = Math.abs(toMinutes(boundary) - target);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = i + 1;
          }
        }
      }
      return best;
    }

    /**
     * 一场考试占哪几节。与服务端 examSpan 同规则：
     * 结束时刻正好卡在下一节的起始点时，要把那一节减回去，否则 08:00-09:45 会被算成 3 节。
     * @param {string} start HH:mm
     * @param {string} end HH:mm
     * @returns {{beginSection: number, sectionCount: number}}
     */
    function examSpanOf(start, end) {
      const begin = sectionOfClock(start);
      if (begin <= 0) return { beginSection: 0, sectionCount: 0 };
      const endClock = String(end ?? '').slice(0, 5);
      const lastSection = endClock === '' ? begin : sectionOfClock(endClock);
      const exact = SECTION_TIMES.some((row) => row[0] === endClock);
      const count = Math.max(1, (exact ? lastSection - 1 : lastSection) - begin + 1);
      return {
        beginSection: Math.max(0, Math.min(12, begin)),
        sectionCount: Math.max(0, Math.min(13 - begin, count)),
      };
    }

    const PALETTE = [
      '#2f7d6f', '#3a6ea5', '#a35a2a', '#7a4a8f',
      '#2b7a3d', '#9a3b52', '#4a6b8a', '#8a6d1f',
      '#356f8a', '#6b4a8a', '#2e7d5b', '#8a4a2b',
    ];
    const PLAN_KINDS = [['task', '任务'], ['study', '学习'], ['review', '复习'], ['exam', '考试'], ['event', '活动']];
    const HORIZONS = [['week', 'label.horizon.week'], ['month', 'label.horizon.month'], ['term', 'label.horizon.term'], ['year', 'label.horizon.year']];

    /* ---------------------------------------------------------------- 工具 */

    const pad = (n) => String(n).padStart(2, '0');
    const ymd = (date = new Date()) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    const hm = (date = new Date()) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    const parseDay = (value) => new Date(`${value}T00:00:00`);
    const addDays = (day, delta) => {
      const date = parseDay(day);
      date.setDate(date.getDate() + delta);
      return ymd(date);
    };
    const fmtStamp = (iso) => {
      if (!iso) return '—';
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return String(iso);
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    };

    /**
     * 前端侧的「当前课表的考试」。
     *
     * 为什么要在这里再做一遍：课表页与考试页都直接读 `snapshot.state`
     * 在浏览器里算，**不走 `/week` / `/exams` 接口**。后端 `activeExams`
     * 过滤得再对也没用 —— 页面根本没用它。
     *
     * 规则与 `lib/schedule.js` 的 `activeExams` 逐字一致，两边必须同步改：
     * - `timetableId` 等于当前课表 → 显示；
     * - 空（老数据）→ 只归「课程最多的那份课表」（即导入课表）；
     * - 别的课表 → 不显示。
     */
    const examsOfActiveTimetable = (state) => {
      const all = state?.exams ?? [];
      const id = state?.activeTimetableId ?? '';
      if (id === '') return all;

      const counts = new Map();
      for (const course of state?.courses ?? []) {
        const key = String(course.timetableId ?? '');
        if (key === '') continue;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      let importId = '';
      let bestCount = 0;
      for (const [key, count] of counts) {
        if (count > bestCount) { bestCount = count; importId = key; }
      }

      // 整份数据都是 v3 之前的（课程和考试都没有课表归属）→ 全量显示。
      const legacyState = !(state?.courses ?? []).some((c) => String(c.timetableId ?? '') !== '')
        && !all.some((e) => String(e.timetableId ?? '') !== '');

      return all.filter((exam) => {
        const owner = String(exam.timetableId ?? '');
        if (owner === id) return true;
        if (owner !== '') return false;
        if (legacyState) return true;
        if (importId === '') return true;
        return importId === id;
      });
    };

    /**
     * 写操作（POST）的路径清单。
     *
     * 为什么需要它：`api()` 的约定是「有 body 就 POST，没 body 就 GET」。
     * 这个约定本身没错（读接口都不带 body），但它有个致命的坑 ——
     * 调一个**只接受 POST** 的接口时忘了传 body，就会静默变成 GET，
     * 服务端命中 404 兜底，报「没有这个接口：GET /import/confirm」。
     * 「确认导入」按钮就这么失效过一次。
     *
     * 所以这里把写接口列出来，`api()` 见到它们一律发 POST ——
     * 调用方即使忘了传 body 也不会退化成 GET。
     */
    const POST_PATHS = new Set([
      '/term', '/course', '/course/delete',
      '/exam', '/exam/delete',
      '/score', '/score/delete',
      '/timetable', '/timetable/update', '/timetable/delete', '/timetable/active',
      '/plan', '/plan/toggle', '/plan/delete',
      '/goal', '/goal/status', '/goal/delete',
      '/news/refresh', '/curriculum/refresh',
      '/import', '/import/confirm', '/import/discard', '/import/session', '/import/ics', '/import/file', '/import/json',
      '/login/start', '/login/nudge', '/login/cancel',
      '/logout', '/snapshot/restore',
    ]);

    /**
     * 调宿主接口。统一在这里处理非 2xx 与业务错误，
     * 让上层只需要关心返回值。
     *
     * 方法判定：
     * - 传了 body（哪怕是 `{}`）→ POST；
     * - 路径在 `POST_PATHS` 里 → POST（body 缺省按 `{}`）；
     * - 其余 → GET。
     *
     * @param {string} path
     * @param {object} [body]
     */
    async function api(path, body) {
      const isWrite = body !== undefined || POST_PATHS.has(path);
      const response = await fetch(API + path, isWrite
        ? {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body ?? {}),
        }
        : { headers: { accept: 'application/json' } });
      const text = await response.text();
      let payload;
      try {
        payload = text === '' ? {} : JSON.parse(text);
      } catch {
        throw new Error(`接口返回的不是 JSON（${response.status}）`);
      }
      if (!response.ok || (payload && typeof payload.error === 'string' && payload.error !== '')) {
        // 接口的错误体有两套：通用路由写 `error`，业务路由（如空教室）写
        // `message` + `reason`。两套都要把可读文案带出来，不能退化成「HTTP 400」。
        throw new Error(String(payload?.error ?? payload?.message ?? `HTTP ${response.status}`));
      }
      return payload;
    }

    /**
     * 导出 .ics 的下载地址。始终带上当前课表 id：页面里可能刚切过课表，
     * 而浏览器下载请求不会自动带 React 状态。课表为空时省略参数，宿主用当前课表。
     */
    const exportIcsHref = (state, include = 'course,exam') => {
      const id = String(state?.activeTimetableId ?? '');
      const query = id === '' ? `?include=${include}` : `?timetable=${encodeURIComponent(id)}&include=${include}`;
      return `${API}/export.ics${query}`;
    };

    /* -------------------------------------------------------------- 图标 */

    function GlyphHita({ size = 16 }) {
      return h('svg', {
        className: 'hta-glyph', viewBox: '0 0 24 24', width: size, height: size,
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
        h('rect', { x: '3.2', y: '5', width: '17.6', height: '15.4', rx: '2.4' }),
        h('path', { d: 'M3.2 10.2h17.6' }),
        h('path', { d: 'M8 3.4v3.2M16 3.4v3.2' }),
        h('path', { d: 'M7.4 14.2h3.2M7.4 17.4h6.4M13.4 14.2h3.2' }),
      );
    }

    /* ------------------------------------------------------------ 数据层 */

    /**
     * 一个极简 store：模块级单例，页面各块订阅同一份快照。
     * 为什么不每个组件各自 fetch：today 页要同时显示课程、计划、目标、考试，
     * 四路请求会让「第几周」出现四个版本。
     */
    function createHita() {
      let snapshot = null;
      let error = '';
      let loading = true;
      const subs = new Set();
      let timer = null;
      let inflight = null;

      function notify() {
        for (const fn of [...subs]) fn();
      }

      function set(patch) {
        snapshot = patch.snapshot !== undefined ? patch.snapshot : snapshot;
        if (patch.error !== undefined) error = patch.error;
        if (patch.loading !== undefined) loading = patch.loading;
        notify();
      }

      async function load(day) {
        if (inflight !== null) return inflight;
        inflight = (async () => {
          try {
            const data = await api(`/snapshot${day ? `?day=${day}` : ''}`);
            set({ snapshot: data, error: '', loading: false });
            return data;
          } catch (problem) {
            set({ error: String(problem?.message ?? problem), loading: false });
            return null;
          } finally {
            inflight = null;
          }
        })();
        return inflight;
      }

      /** 写操作之后统一重取：服务端才是权威，本地不再算一遍。 */
      async function mutate(path, body) {
        const result = await api(path, body);
        await load();
        return result;
      }

      return {
        get: () => ({ snapshot, error, loading }),
        subscribe(listener) {
          subs.add(listener);
          return () => subs.delete(listener);
        },
        set, load, mutate,
        start() {
          if (timer !== null) return;
          load();
          // 90 秒一次：够让「第几周 / 今天计划」跟着跨天走，又不至于一直打宿主。
          timer = setInterval(() => { load(); }, 90000);
        },
        stop() {
          if (timer !== null) clearInterval(timer);
          timer = null;
        },
      };
    }

    const hita = createHita();

    /** 订阅快照。只取自己需要的那一块，避免整个页面跟着无关字段重渲染。 */
    function useHita() {
      const [state, setState] = useState(hita.get());
      useEffect(() => {
        const off = hita.subscribe(() => setState(hita.get()));
        hita.start();
        return () => { off(); };
      }, []);
      return state;
    }

    /* ------------------------------------------------------------ 公共件 */

    function Chip({ children, tone }) {
      return h('span', { className: 'hta-chip', 'data-tone': tone }, children);
    }

    function Card({ title, sub, actions, children, style }) {
      return h('section', { className: 'hta-card', style },
        (title || actions)
          ? h('div', { className: 'hta-card-head' },
            title ? h('span', { className: 'hta-card-title' }, title) : null,
            sub ? h('span', { className: 'hta-card-sub' }, sub) : null,
            actions ? h('div', { className: 'hta-card-actions' }, actions) : null)
          : null,
        children);
    }

    function Progress({ value }) {
      return h('div', { className: 'hta-progress' },
        h('div', { className: 'hta-progress-fill', style: { width: `${Math.max(0, Math.min(100, value))}%` } }));
    }

    function Empty({ children }) {
      return h('div', { className: 'hta-empty' }, children);
    }

    /** 通用弹层：Esc 关闭、点遮罩关闭、打开时聚焦第一个输入框。 */
    function Modal({ title, onClose, children, footer }) {
      const box = useRef(null);
      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
        };
        document.addEventListener('keydown', onKey, true);
        const first = box.current?.querySelector('input, textarea, select');
        if (first !== null && first !== undefined) first.focus();
        return () => document.removeEventListener('keydown', onKey, true);
      }, [onClose]);
      return h('div', {
        className: 'hta-modal-mask',
        onMouseDown: (event) => { if (event.target === event.currentTarget) onClose(); },
      },
        h('div', { className: 'hta-modal', ref: box, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
          h('div', { className: 'hta-modal-head' },
            h('span', { className: 'hta-modal-title' }, title),
            h('button', {
              type: 'button', className: 'hta-btn', 'data-variant': 'ghost',
              style: { marginLeft: 'auto' }, onClick: onClose, 'aria-label': '关闭',
            }, '×')),
          h('div', { className: 'hta-modal-body' }, children),
          footer ? h('div', { className: 'hta-modal-foot' }, footer) : null));
    }

    function Field({ label, children }) {
      return h('label', { className: 'hta-field' },
        h('span', { className: 'hta-field-label' }, label),
        children);
    }

    /* -------------------------------------------------------------- 顶栏 */

    function TopBar({ tab, setTab, snapshot, onRefresh, busy }) {
      const term = snapshot?.state?.term;
      const today = snapshot?.today;
      const tabs = [
        ['today', T('tab.today')],
        ['week', T('tab.week')],
        ['exams', T('tab.exams')],
        ['plans', T('tab.plans')],
        ['news', T('tab.news')],
        ['more', T('tab.more')],
        ['agent', T('tab.agent')],
      ];
      return h('div', { className: 'hta-topbar' },
        h('div', { className: 'hta-brand' },
          h(GlyphHita, { size: 17 }),
          h('span', { className: 'hta-brand-name' }, T('brand')),
          h('span', { className: 'hta-brand-sub' }, T('brandSub'))),
        h('div', { className: 'hta-tabs', role: 'tablist' },
          tabs.map(([id, label]) => h('button', {
            key: id, type: 'button', role: 'tab', className: 'hta-tab',
            'data-on': tab === id ? '1' : '0',
            'aria-selected': tab === id ? 'true' : 'false',
            onClick: () => setTab(id),
          }, label))),
        h('div', { className: 'hta-topbar-spacer' }),
        term && today ? h(Chip, null, `${T('label.week').replace('{week}', String(today.week))} · ${today.weekdayLabel}`) : null,
        h('button', {
          type: 'button', className: 'hta-btn', 'data-size': 'sm',
          onClick: onRefresh, disabled: busy,
        }, busy ? T('label.loading') : T('btn.refresh')));
    }

    /* ------------------------------------------------------- 版本更新提示 */

    /** 浏览器本地记住「已经忽略的版本」；不写 state.json，也不上报。 */
    const UPDATE_DISMISS_KEY = 'hita.update.dismissed';

    function readDismissedVersion() {
      try {
        const value = globalThis.localStorage?.getItem(UPDATE_DISMISS_KEY);
        return typeof value === 'string' ? value : '';
      } catch {
        return '';
      }
    }

    function writeDismissedVersion(version) {
      try {
        globalThis.localStorage?.setItem(UPDATE_DISMISS_KEY, String(version));
      } catch {
        // 隐私模式禁写 localStorage 时只是下次还会提示，不影响任何数据。
      }
    }

    /** 有更新且没被用户按版本忽略时才显示横幅；失败提示始终可见。 */
    function shouldShowUpdate(update, dismissed) {
      if (update === null || update === undefined) return false;
      if (update.ok !== true) return true;
      return update.hasUpdate === true && update.latest !== dismissed;
    }

    function severityLabel(severity) {
      if (severity === 'major') return T('label.updateSeverityMajor');
      if (severity === 'minor') return T('label.updateSeverityMinor');
      if (severity === 'patch') return T('label.updateSeverityPatch');
      return T('label.updateNone');
    }

    function publishedLabel(iso) {
      if (typeof iso !== 'string' || iso === '') return T('label.notProvided');
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return iso;
      return date.toLocaleString();
    }

    /**
     * 面板里的一条细横幅。出现条件由 HitaPage 判断（有更新且没被忽略）；
     * 这里只负责画，不弹窗、不抢焦点。
     */
    function UpdateBanner({ update, busy, onOpen, onDismiss, onRetry }) {
      if (update === null || update === undefined) return null;
      if (update.ok !== true) {
        return h('div', { className: 'hta-update-bar', 'data-tone': 'warn', role: 'status' },
          h('span', { className: 'hta-update-bar-text' }, T('label.updateFailed')),
          h('button', {
            type: 'button', className: 'hta-btn', 'data-size': 'sm',
            disabled: busy, onClick: onRetry,
          }, busy ? T('label.loading') : T('label.updateRetry')));
      }
      if (update.hasUpdate !== true) return null;
      const incompatible = update.dshCompatible === false;
      const text = T('label.updateBanner')
        .replace('{latest}', String(update.latest ?? ''))
        .replace('{current}', String(update.current ?? ''))
        + (incompatible && update.requiredDsh
          ? ` · ${T('label.updateIncompatible').replace('{required}', update.requiredDsh)}`
          : '');
      return h('div', { className: 'hta-update-bar', 'data-tone': incompatible ? 'warn' : 'info', role: 'status' },
        h('span', { className: 'hta-update-bar-text' }, text),
        h('button', {
          type: 'button', className: 'hta-btn', 'data-size': 'sm', onClick: onOpen,
        }, T('label.updateView')),
        h('button', {
          type: 'button', className: 'hta-btn', 'data-variant': 'ghost', 'data-size': 'sm',
          title: T('label.updateDismiss'), 'aria-label': T('label.updateDismiss'), onClick: onDismiss,
        }, '×'));
    }

    /**
     * 更新详情。只展示信息与 Release 链接，没有任何「安装」按钮 ——
     * 安装命令只作为可复制的文字提示，真正的安装由用户去 plugin_manager 执行。
     */
    function UpdateDialog({ update, busy, onClose, onRetry }) {
      const compatible = update.dshCompatible === true
        ? T('label.updateCompatible')
        : (update.dshCompatible === false
          ? T('label.updateIncompatible').replace('{required}', update.requiredDsh || '?')
          : T('label.updateCompatUnknown').replace('{required}', update.requiredDsh || '?'));
      const row = (key, value, tone) => h('div', { key, className: 'hta-update-row' },
        h('span', { className: 'hta-update-key' }, key),
        h('span', { className: 'hta-update-value', 'data-tone': tone }, value));
      return h(Modal, {
        title: T('label.updateTitle'),
        onClose,
        footer: [
          h('a', {
            key: 'release', className: 'hta-btn', href: update.releaseUrl,
            target: '_blank', rel: 'noreferrer',
          }, T('label.updateRelease')),
          h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
          h('button', {
            key: 'retry', type: 'button', className: 'hta-btn',
            disabled: busy, onClick: onRetry,
          }, busy ? T('label.loading') : T('label.updateRetry')),
          h('button', { key: 'close', type: 'button', className: 'hta-btn', onClick: onClose }, T('btn.close')),
        ],
      },
        h('div', { className: 'hta-form' },
          row(T('label.updateCurrent'), String(update.current ?? '')),
          row(T('label.updateLatest'), String(update.latest ?? '')),
          row(T('label.updateSeverity'), severityLabel(update.severity)),
          row(T('label.updatePublished'), publishedLabel(update.publishedAt)),
          row(T('label.updateCompat'), compatible,
            update.dshCompatible === false ? 'warn' : undefined),
          update.hasUpdate === true && update.dshCompatible !== false
            ? h('div', { key: 'install', className: 'hta-update-row', style: { display: 'block' } },
              h('div', { className: 'hta-update-key', style: { marginBottom: 2 } }, T('label.updateInstall')),
              h('div', null, T('label.updateInstallHint')),
              h('code', { className: 'hta-update-code' }, String(update.installHint ?? '')))
            : null,
          update.hasUpdate === true && update.dshCompatible === false
            ? h('div', {
              key: 'blocked', className: 'hta-update-row', style: { display: 'block' },
              'data-tone': 'warn',
            }, T('label.updateIncompatibleHint').replace('{required}', update.requiredDsh || '?'))
            : null,
          h('div', { className: 'hta-update-note' }, T('label.updateReadOnly'))));
    }

    /**
     * 今日页「导入状态」下面的版本栏：当前版本 + 主动检查按钮。
     *
     * 这里不复制检查逻辑，只读 HitaPage 已经拿到的那份 update 结果，
     * 按钮触发的是同一条 `force=1` 路径；因此横幅、详情与这一栏永远同步。
     */
    function VersionCard({ version, update, busy, onCheck, onOpen }) {
      const current = typeof version === 'string' && version !== ''
        ? version
        : (typeof update?.current === 'string' ? update.current : '');
      let status = T('label.updateNotChecked');
      let tone;
      if (busy) {
        status = T('label.updateChecking');
      } else if (update !== null && update !== undefined) {
        if (update.ok !== true) {
          status = T('label.updateFailed');
          tone = 'warn';
        } else if (update.hasUpdate === true) {
          status = T('label.updateAvailableShort').replace('{latest}', String(update.latest ?? ''));
          tone = 'warn';
        } else {
          status = T('label.updateNone');
        }
      }
      const hasUpdate = update?.ok === true && update.hasUpdate === true;
      const incompatible = hasUpdate && update.dshCompatible === false;
      return h(Card, {
        title: T('label.versionTitle'),
        sub: T('label.versionSub').replace('{version}', current || '—'),
        actions: h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          hasUpdate ? h('button', {
            type: 'button', className: 'hta-btn', 'data-size': 'sm', onClick: onOpen,
          }, T('label.updateView')) : null,
          h('button', {
            type: 'button', className: 'hta-btn', 'data-variant': hasUpdate ? 'primary' : undefined,
            'data-size': 'sm', disabled: busy, onClick: onCheck,
          }, T('label.updateCheck'))),
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h(Chip, { tone }, status),
          incompatible
            ? h('span', { className: 'hta-row-meta' }, T('label.updateIncompatible').replace('{required}', update.requiredDsh || '?'))
            : null));
    }

    /* -------------------------------------------------------------- 今日 */

    /** 一行课程：时间 / 色条 / 名称 / 元信息。 */
    function CourseRow({ course, dim }) {
      return h('div', { className: 'hta-row', 'data-dim': dim ? '1' : '0' },
        h('div', { className: 'hta-row-time' }, `${course.start}–${course.end}`),
        h('div', { className: 'hta-bar', style: { '--hta-course': course.color } }),
        h('div', { className: 'hta-row-body' },
          h('div', { className: 'hta-row-title' }, course.name),
          h('div', { className: 'hta-row-meta' },
            [course.teacher, course.classroom, course.weeksText].filter((x) => x !== undefined && x !== '').join(' · '))));
    }

    /** 一行计划：时间 / 打勾 / 标题 / 编辑。 */
    function PlanRow({ plan, onToggle, onEdit, showDate, overdue }) {
      const when = plan.start
        ? `${plan.start}${plan.end ? `–${plan.end}` : ''}`
        : (plan.scope === 'weekly' ? WEEKDAYS[plan.weekday] : (showDate ? plan.date.slice(5) : '全天'));
      const late = overdue === true;
      return h('div', {
        className: 'hta-row',
        'data-dim': plan.status === 'done' ? '1' : '0',
        'data-overdue': late ? '1' : '0',
        style: late ? { borderLeft: '3px solid var(--dsw-alias-state-warning-primary, #b8860b)', paddingLeft: 7 } : undefined,
      },
        h('div', { className: 'hta-row-time' }, when),
        h('button', {
          type: 'button', className: 'hta-dot',
          'data-done': plan.status === 'done' ? '1' : '0',
          'aria-label': plan.title,
          title: plan.title,
          onClick: () => onToggle(plan.id),
        }, '✓'),
        h('div', { className: 'hta-row-body' },
          h('div', { className: 'hta-row-title', 'data-done': plan.status === 'done' ? '1' : '0' }, plan.title),
          late
            ? h('div', {
              className: 'hta-row-meta',
              style: { color: 'var(--dsw-alias-state-warning-primary, #b8860b)', fontWeight: 600 },
            }, `${T('label.planOverdue')} · ${T('label.planDue').replace('{date}', plan.date)}`)
            : null,
          plan.detail ? h('div', { className: 'hta-row-meta' }, plan.detail) : null),
        h('div', { className: 'hta-row-side' },
          h('button', {
            type: 'button', className: 'hta-btn', 'data-variant': 'ghost', 'data-size': 'sm',
            onClick: () => onEdit(plan),
          }, T('btn.edit'))));
    }

    function WeekStrip({ days }) {
      return h('div', { className: 'hta-weekstrip' },
        days.map((day) => {
          // 考试排在课程之前：一周里哪天有考试，比那天上什么课更该被看到。
          const exams = day.exams ?? [];
          const shown = day.courses.slice(0, Math.max(0, 4 - exams.length));
          const rest = day.courses.length - shown.length;
          return h('div', {
            key: day.day, className: 'hta-daycell', 'data-today': day.isToday ? '1' : '0',
          },
            h('div', { className: 'hta-daycell-head' },
              h('span', { className: 'hta-daycell-date' }, String(day.date)),
              h('span', { className: 'hta-daycell-dow' }, day.label.replace('周', ''))),
            exams.map((exam) => h('div', {
              key: `x-${exam.id}`,
              className: 'hta-daycell-item',
              'data-exam': '1',
              title: `${exam.start} ${exam.name} ${exam.type} ${exam.room}`,
            }, `🎯 ${exam.name}`)),
            shown.map((course) => h('div', {
              key: course.id, className: 'hta-daycell-item',
              style: { '--hta-course': course.color },
              title: `${course.start} ${course.name} ${course.classroom}`,
            }, course.name)),
            rest > 0
              ? h('div', { className: 'hta-daycell-more' }, `+${rest}`)
              : null);
        }));
    }

    /* ---------------------------------------------------------- 更多功能 */

    /**
     * 「更多功能」的卡片注册表。
     *
     * 页面壳只遍历这张表：加一个低频工具 = 加一项（id / 标题 / 说明 / 组件），
     * 不用改 MorePage，也不用在壳里写死某个功能的表单或结果。
     */
    const MORE_FEATURES = [
      {
        id: 'empty-rooms',
        titleKey: 'label.moreEmptyRooms',
        descKey: 'label.moreEmptyRoomsSub',
        component: EmptyRoomsPage,
      },
      {
        id: 'room-usage',
        titleKey: 'label.moreRoomUsage',
        descKey: 'label.moreRoomUsageSub',
        component: RoomUsagePage,
      },
    ];

    function MorePage({ snapshot, view, onSelect, onBack, onLogin }) {
      const feature = MORE_FEATURES.find((row) => row.id === view);
      if (feature !== undefined) {
        const Feature = feature.component;
        return h('div', { className: 'hta-scroll' },
          h('button', {
            type: 'button', className: 'hta-btn hta-more-back',
            onClick: onBack,
          }, '← ' + T('label.moreBack')),
          h(Feature, { snapshot, onLogin }));
      }
      return h('div', { className: 'hta-scroll' },
        h('div', { className: 'hta-more-head' },
          h('span', { className: 'hta-more-title' }, T('tab.more')),
          h('span', { className: 'hta-more-sub' }, T('label.moreSub'))),
        h('div', { className: 'hta-more-grid' },
          MORE_FEATURES.map((row) => h('button', {
            key: row.id, type: 'button', className: 'hta-more-card',
            'data-feature': row.id, onClick: () => onSelect(row.id),
          },
            h('span', { className: 'hta-more-card-title' }, T(row.titleKey)),
            h('span', { className: 'hta-more-card-desc' }, T(row.descKey)),
            h('span', { className: 'hta-more-card-enter' },
              T('label.moreEnter') + ' →')))));
    }

    /* ---------------------------------------------------------- 空教室查询 */

    const CAMPUS_KEYS = ['benbu', 'benbu-grad', 'shenzhen', 'weihai'];

    function campusLabelOf(campus) {
      return T(CAMPUS_KEYS.includes(campus) ? `campus.${campus}` : 'campus.benbu');
    }

    /**
     * 缓存 / 实时的统一口径：优先看 #18 的 `source`；老接口只有 `cached`，
     * 老接口的 `source: "jwts"` 是数据来源名，不是缓存标记。
     */
    function emptyRoomsSourceOf(result) {
      if (result?.source === 'cache') return 'cache';
      if (result?.source === 'live') return 'live';
      // 老接口的 source 是数据来源名（jwts），缓存语义只体现在 cached 上。
      return result?.cached === true ? 'cache' : 'live';
    }

    /** 抓取时间：优先 `dataFrom.fetchedAt`，退回 `checkedAt` / `fetchedAt`。 */
    function emptyRoomsStampOf(result) {
      const raw = String(result?.dataFrom?.fetchedAt ?? result?.checkedAt ?? result?.fetchedAt ?? '');
      const date = raw.slice(0, 10);
      return { date, time: raw === '' ? '' : `${date} ${raw.slice(11, 16)}` };
    }

    /** 按教学楼分组；保留接口返回的楼名顺序与段内教室顺序。 */
    function groupEmptyRooms(rooms) {
      const groups = [];
      const byBuilding = new Map();
      for (const room of rooms ?? []) {
        const building = String(room?.building ?? '').trim() || '—';
        let group = byBuilding.get(building);
        if (group === undefined) {
          group = { building, rooms: [] };
          byBuilding.set(building, group);
          groups.push(group);
        }
        group.rooms.push(room);
      }
      return groups;
    }

    /** 前端先挡一遍最常错的参数，错误就地显示，不发请求。 */
    function emptyRoomsFormError({ date, beginSection, endSection, campus }) {
      const text = String(date ?? '').trim();
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null;
      if (parsed === null || Number.isNaN(parsed.getTime())
        || parsed.getUTCFullYear() !== Number(text.slice(0, 4))
        || parsed.getUTCMonth() + 1 !== Number(text.slice(5, 7))
        || parsed.getUTCDate() !== Number(text.slice(8, 10))) {
        return T('label.emptyRoomsDateError');
      }
      const begin = Number(beginSection);
      const end = Number(endSection);
      if (!Number.isInteger(begin) || begin < 1 || begin > 12) return T('label.emptyRoomsSectionError');
      if (!Number.isInteger(end) || end < 1 || end > 12) return T('label.emptyRoomsSectionError');
      if (end < begin) return T('label.emptyRoomsRangeError');
      if (String(campus ?? 'benbu') !== 'benbu') {
        return T('label.emptyRoomsUnsupportedCampus').replace('{campus}', campusLabelOf(String(campus)));
      }
      return '';
    }

    /**
     * 教学楼下拉的真实选项。
     *
     * 宿主没有单独的教学楼列表接口，但 `GET /empty-rooms` 在
     * `unknown-building` 时会把从教务读到的 `buildings` 原样带回。这里用一个
     * 不可能命中的楼名探一次列表（只读 GET，只取楼名、不查教室）；没有会话、
     * 学期信息缺失时它自然失败，页面退回允许手填楼名。
     */
    const BUILDING_PROBE = '__hita_building_list__';

    async function loadEmptyRoomBuildings(date) {
      const params = new URLSearchParams({
        date: String(date ?? ''),
        begin: '1',
        end: '1',
        campus: 'benbu',
        building: BUILDING_PROBE,
      });
      const payload = await api(`/empty-rooms?${params.toString()}`);
      if (payload?.ok === false && payload.reason === 'unknown-building'
        && Array.isArray(payload.buildings)) {
        return payload.buildings.map(String).filter((name) => name.trim() !== '');
      }
      return [];
    }

    /**
     * 空教室结果区：登录失效、网络失败、参数错误、没有空教室与正常结果
     * 各自给出不同文案，绝不用一个空列表糊过去。
     */
    function EmptyRoomsResult({ result, onLogin, onRetry }) {
      if (result === null || result === undefined || typeof result !== 'object') return null;

      if (result.ok !== true) {
        const reason = String(result.reason ?? '');
        const failureMessage = String(result.message ?? '');
        const needsLogin = ['no-cookie', 'session-expired', 'gateway-login', 'campus-mismatch'].includes(reason);
        const isNetwork = reason === 'network-error' || reason === 'http-error';
        const canRetry = isNetwork || reason === 'parse-error' || reason === 'unknown-building';
        const title = needsLogin
          ? T('label.emptyRoomsNeedLogin')
          : (isNetwork
            ? T('label.emptyRoomsNetwork')
            : (reason === 'bad-request' ? T('label.emptyRoomsBadRequest') : T('label.emptyRoomsUnknownError')));
        return h('div', {
          className: 'hta-emptyrooms-status',
          'data-tone': isNetwork || reason === 'bad-request' ? 'error' : 'warn',
          'data-reason': reason,
        },
          h('div', { className: 'hta-emptyrooms-status-title' }, title),
          failureMessage !== ''
            ? h('div', { className: 'hta-emptyrooms-note', style: { marginBottom: 0 } }, failureMessage)
            : null,
          needsLogin
            ? h('div', { className: 'hta-emptyrooms-note', style: { marginBottom: 0 } },
              T('label.emptyRoomsNeedLoginHint'))
            : null,
          h('div', { className: 'hta-emptyrooms-status-actions' },
            needsLogin
              ? h('button', {
                type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
                onClick: onLogin,
              }, T('label.emptyRoomsLogin'))
              : null,
            canRetry
              ? h('button', {
                type: 'button', className: 'hta-btn', 'data-size': 'sm',
                onClick: onRetry,
              }, T('label.emptyRoomsRetry'))
              : null));
      }

      const fromCache = emptyRoomsSourceOf(result) === 'cache';
      const stamp = emptyRoomsStampOf(result);
      const stale = fromCache && (result.stale === true || result.sessionExpired === true);
      const fetchedDate = stamp.date || String(result.date ?? '');
      const rooms = Array.isArray(result.rooms) ? result.rooms : [];
      const count = Number.isFinite(result.count) ? result.count : rooms.length;
      const groups = groupEmptyRooms(rooms);
      const warnings = Array.isArray(result.warnings) ? result.warnings.map(String) : [];
      const notice = fromCache ? String(result.notice ?? '') : '';
      const sourceText = T(fromCache ? 'label.emptyRoomsCachedAt' : 'label.emptyRoomsLiveAt')
        .replace('{time}', stamp.time === '' ? T('label.emptyRoomsCapacityNone') : stamp.time);

      return h('div', null,
        stale
          ? h('div', { className: 'hta-emptyrooms-banner' },
            h('span', { className: 'hta-emptyrooms-banner-text' },
              T('label.emptyRoomsExpired').replace('{date}', fetchedDate)),
            h('button', {
              type: 'button', className: 'hta-btn', 'data-size': 'sm', onClick: onLogin,
            }, T('label.emptyRoomsRelogin')))
          : null,
        h('div', { className: 'hta-emptyrooms-meta' },
          h('span', { className: 'hta-emptyrooms-meta-strong' }, String(result.timeRange ?? '')),
          h('span', null, T('label.emptyRoomsCount').replace('{n}', String(count))),
          h('span', null, sourceText)),
        fromCache && stale && notice !== ''
          ? h('div', { className: 'hta-emptyrooms-note' }, notice)
          : null,
        warnings.length > 0
          ? h('div', { className: 'hta-emptyrooms-warning' },
            T('label.emptyRoomsPartial'),
            h('ul', { style: { margin: '4px 0 0', paddingLeft: 18 } },
              warnings.map((text, index) => h('li', { key: index }, text))))
          : null,
        count === 0 || rooms.length === 0
          ? h('div', { className: 'hta-emptyrooms-status' },
            h('div', { className: 'hta-emptyrooms-status-title' }, T('label.emptyRoomsEmpty')),
            h('div', { className: 'hta-emptyrooms-note', style: { marginBottom: 0 } },
              T('label.emptyRoomsEmptyHint')))
          : h('div', { className: 'hta-emptyrooms-groups' },
            groups.map((group) => h('div', {
              key: group.building, className: 'hta-emptyrooms-group',
            },
              h('div', { className: 'hta-emptyrooms-group-head' },
                h('span', { className: 'hta-emptyrooms-group-title' }, group.building),
                h('span', { className: 'hta-emptyrooms-group-count' }, String(group.rooms.length))),
              group.rooms.map((room, index) => h('div', {
                key: `${group.building}-${room.name ?? room.room ?? index}`,
                className: 'hta-emptyrooms-room',
                title: String(room.name ?? ''),
              },
                h('span', { className: 'hta-emptyrooms-room-name' },
                  String(room.room ?? room.name ?? '')),
                h('span', { className: 'hta-emptyrooms-room-capacity' },
                  room.capacity === null || room.capacity === undefined
                    ? T('label.emptyRoomsCapacityNone')
                    : T('label.emptyRoomsCapacity').replace('{n}', String(room.capacity)))))))));
    }

    /**
     * 「更多功能 → 空教室查询」页。
     *
     * 只读：只调 GET /api/hita/empty-rooms，不写 state.json、不写快照、不导入；
     * 缓存仍由宿主维护，页面只负责展示 source / stale / dataFrom。
     */
    function EmptyRoomsPage({ snapshot, onLogin }) {
      const today = String(snapshot?.today?.now ?? '');
      const termCampus = String(snapshot?.state?.term?.campus ?? 'benbu');
      const [date, setDate] = useState(today);
      const [beginSection, setBeginSection] = useState(5);
      const [endSection, setEndSection] = useState(6);
      const [campus, setCampus] = useState(CAMPUS_KEYS.includes(termCampus) ? termCampus : 'benbu');
      const [building, setBuilding] = useState('');
      const [buildings, setBuildings] = useState([]);
      const [buildingState, setBuildingState] = useState('loading');
      const [busy, setBusy] = useState(false);
      const [result, setResult] = useState(null);
      const [transportError, setTransportError] = useState('');
      const [inlineError, setInlineError] = useState('');
      const buildingRequested = useRef(false);

      useEffect(() => {
        if (buildingRequested.current === true) return undefined;
        buildingRequested.current = true;
        loadEmptyRoomBuildings(today)
          .then((rows) => {
            if (rows.length > 0) {
              setBuildings(rows);
              setBuildingState('ok');
            } else {
              setBuildingState('unavailable');
            }
          })
          .catch(() => { setBuildingState('unavailable'); });
        return undefined;
      }, [today]);

      const run = () => {
        if (busy) return;
        const problem = emptyRoomsFormError({ date, beginSection, endSection, campus });
        if (problem !== '') {
          setInlineError(problem);
          return;
        }
        setInlineError('');
        setTransportError('');
        setResult(null);
        setBusy(true);
        const params = new URLSearchParams({
          date: String(date).trim(),
          begin: String(beginSection),
          end: String(endSection),
          campus,
        });
        if (building.trim() !== '') params.set('building', building.trim());
        api(`/empty-rooms?${params.toString()}`)
          .then((payload) => { setResult(payload); })
          .catch((failure) => {
            setResult(null);
            setTransportError(String(failure?.message ?? failure));
          })
          .finally(() => { setBusy(false); });
      };

      const sections = Array.from({ length: 12 }, (_, i) => i + 1);
      const sectionField = (value, onChange, label) => h(Field, { label },
        h('select', {
          className: 'hta-select', value,
          onChange: (event) => onChange(Number(event.target.value)),
        }, sections.map((n) => h('option', { key: n, value: n }, String(n)))));

      const buildingOptions = buildings.includes(building) || building === ''
        ? buildings
        : [...buildings, building];
      const buildingControl = buildingState === 'ok'
        ? h('select', {
          className: 'hta-select', value: building,
          onChange: (event) => setBuilding(event.target.value),
        },
          h('option', { value: '' }, T('label.emptyRoomsAllBuildings')),
          buildingOptions.map((name) => h('option', { key: name, value: name }, name)))
        : h('input', {
          className: 'hta-input', value: building,
          placeholder: T('label.emptyRoomsBuildingHint'),
          onChange: (event) => setBuilding(event.target.value),
        });
      const buildingHint = buildingState === 'ok'
        ? T('label.emptyRoomsBuildingHint')
        : (buildingState === 'loading'
          ? T('label.emptyRoomsBuildingLoading')
          : T('label.emptyRoomsBuildingFallback'));

      const unsupportedCampus = campus !== 'benbu';
      const form = h('div', { className: 'hta-emptyrooms-form' },
        h(Field, { label: T('label.emptyRoomsDate') },
          h('input', {
            className: 'hta-input', type: 'date', value: date,
            onChange: (event) => setDate(event.target.value),
          })),
        sectionField(beginSection, setBeginSection, T('label.emptyRoomsBegin')),
        sectionField(endSection, setEndSection, T('label.emptyRoomsEnd')),
        h(Field, { label: T('label.emptyRoomsCampus') },
          h('select', {
            className: 'hta-select', value: campus,
            onChange: (event) => setCampus(event.target.value),
          }, CAMPUS_KEYS.map((id) => h('option', { key: id, value: id }, campusLabelOf(id))))),
        h('label', { className: 'hta-field hta-emptyrooms-wide' },
          h('span', { className: 'hta-field-label' }, T('label.emptyRoomsBuilding')),
          buildingControl),
        h('div', { className: 'hta-emptyrooms-actions' },
          h('button', {
            type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
            disabled: busy || unsupportedCampus, onClick: run,
          }, busy ? T('label.emptyRoomsBusy') : T('label.emptyRoomsQuery'))));

      return h('div', { className: 'hta-emptyrooms-page' },
        h('div', { className: 'hta-more-head' },
          h('span', { className: 'hta-more-title' }, T('label.moreEmptyRooms')),
          h('span', { className: 'hta-more-sub' }, T('label.emptyRoomsPageSub'))),
        h(Card, null,
          form,
          h('div', { className: 'hta-emptyrooms-field-hint', style: { marginTop: 6 } }, buildingHint),
          inlineError !== ''
            ? h('div', { className: 'hta-emptyrooms-error' }, inlineError)
            : null,
          unsupportedCampus
            ? h('div', { className: 'hta-emptyrooms-warning', style: { marginTop: 8, marginBottom: 0 } },
              T('label.emptyRoomsUnsupportedCampus').replace('{campus}', campusLabelOf(campus)))
            : null,
          busy
            ? h('div', { className: 'hta-emptyrooms-note', style: { marginTop: 10 } },
              T('label.emptyRoomsBusyHint'))
            : null,
          transportError !== ''
            ? h('div', { className: 'hta-emptyrooms-status', 'data-tone': 'error' },
              h('div', { className: 'hta-emptyrooms-status-title' }, T('label.emptyRoomsNetwork')),
              h('div', { className: 'hta-emptyrooms-note', style: { marginBottom: 0 } }, transportError),
              h('div', { className: 'hta-emptyrooms-status-actions' },
                h('button', {
                  type: 'button', className: 'hta-btn', 'data-size': 'sm', onClick: run,
                }, T('label.emptyRoomsRetry'))))
            : (result !== null ? h(EmptyRoomsResult, { result, onLogin, onRetry: run }) : null)));
    }

    /* ---------------------------------------------------------- 教室使用状况 */

    const ROOM_USAGE_MAX_ROOMS = 8;

    /** 前端先挡一遍最常错的参数，错误就地显示，不发请求。 */
    function roomUsageFormError({ date, beginSection, endSection, campus, rooms }) {
      const text = String(date ?? '').trim();
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null;
      if (parsed === null || Number.isNaN(parsed.getTime())
        || parsed.getUTCFullYear() !== Number(text.slice(0, 4))
        || parsed.getUTCMonth() + 1 !== Number(text.slice(5, 7))
        || parsed.getUTCDate() !== Number(text.slice(8, 10))) {
        return T('label.emptyRoomsDateError');
      }
      const begin = Number(beginSection);
      const end = Number(endSection);
      if (!Number.isInteger(begin) || begin < 1 || begin > 12) return T('label.emptyRoomsSectionError');
      if (!Number.isInteger(end) || end < 1 || end > 12) return T('label.emptyRoomsSectionError');
      if (end < begin) return T('label.emptyRoomsRangeError');
      if (String(campus ?? 'benbu') !== 'benbu') {
        return T('label.roomUsageUnsupportedCampus').replace('{campus}', campusLabelOf(String(campus)));
      }
      const list = String(rooms ?? '').split(/[,，、;；\n\r]+/).map((item) => item.trim()).filter((item) => item !== '');
      if (list.length === 0) return T('label.roomUsageRoomsError');
      if (list.length > ROOM_USAGE_MAX_ROOMS) {
        return T('label.roomUsageRoomsTooMany').replace('{n}', String(ROOM_USAGE_MAX_ROOMS));
      }
      return '';
    }

    function roomUsageStatusLabel(status) {
      if (status === 'occupied') return T('label.roomUsageOccupied');
      if (status === 'free') return T('label.roomUsageFree');
      return T('label.roomUsageUnknown');
    }

    /**
     * 教室使用状况结果区。
     *
     * 与空教室一样把「登录失效 / 网络失败 / 参数错 / 拿不到」和真实结果分开；
     * 每个两节块都明确标 occupied / free / unknown，绝不把 unknown 画成空闲。
     */
    function RoomUsageResult({ result, onLogin, onRetry }) {
      if (result === null || result === undefined || typeof result !== 'object') return null;

      if (result.ok !== true) {
        const reason = String(result.reason ?? '');
        const failureMessage = String(result.message ?? '');
        const needsLogin = ['no-cookie', 'session-expired', 'gateway-login', 'campus-mismatch'].includes(reason);
        const isNetwork = reason === 'network-error' || reason === 'http-error';
        const canRetry = isNetwork || ['parse-error', 'unknown-building', 'unknown-room', 'ambiguous-building'].includes(reason);
        const title = needsLogin
          ? T('label.roomUsageNeedLogin')
          : (isNetwork
            ? T('label.emptyRoomsNetwork')
            : (reason === 'bad-request' ? T('label.emptyRoomsBadRequest') : T('label.emptyRoomsUnknownError')));
        return h('div', {
          className: 'hta-emptyrooms-status',
          'data-tone': isNetwork || reason === 'bad-request' ? 'error' : 'warn',
          'data-reason': reason,
        },
          h('div', { className: 'hta-emptyrooms-status-title' }, title),
          failureMessage !== ''
            ? h('div', { className: 'hta-emptyrooms-note', style: { marginBottom: 0 } }, failureMessage)
            : null,
          needsLogin
            ? h('div', { className: 'hta-emptyrooms-note', style: { marginBottom: 0 } },
              T('label.roomUsageNeedLoginHint'))
            : null,
          h('div', { className: 'hta-emptyrooms-status-actions' },
            needsLogin
              ? h('button', {
                type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
                onClick: onLogin,
              }, T('label.emptyRoomsLogin'))
              : null,
            canRetry
              ? h('button', {
                type: 'button', className: 'hta-btn', 'data-size': 'sm', onClick: onRetry,
              }, T('label.emptyRoomsRetry'))
              : null));
      }

      const fromCache = emptyRoomsSourceOf(result) === 'cache';
      const stamp = emptyRoomsStampOf(result);
      const stale = fromCache && (result.stale === true || result.sessionExpired === true);
      const fetchedDate = stamp.date || String(result.date ?? '');
      const rooms = Array.isArray(result.rooms) ? result.rooms : [];
      const count = Number.isFinite(result.count) ? result.count : rooms.length;
      const warnings = Array.isArray(result.warnings) ? result.warnings.map(String) : [];
      const notice = fromCache ? String(result.notice ?? '') : '';
      const sourceText = T(fromCache ? 'label.emptyRoomsCachedAt' : 'label.emptyRoomsLiveAt')
        .replace('{time}', stamp.time === '' ? '—' : stamp.time);
      const weekText = Number.isFinite(Number(result.week)) && Number(result.week) > 0
        ? ` · ${T('label.week').replace('{week}', String(result.week))}`
        : '';

      return h('div', null,
        stale
          ? h('div', { className: 'hta-emptyrooms-banner' },
            h('span', { className: 'hta-emptyrooms-banner-text' },
              T('label.emptyRoomsExpired').replace('{date}', fetchedDate)),
            h('button', {
              type: 'button', className: 'hta-btn', 'data-size': 'sm', onClick: onLogin,
            }, T('label.emptyRoomsRelogin')))
          : null,
        h('div', { className: 'hta-emptyrooms-meta' },
          h('span', { className: 'hta-emptyrooms-meta-strong' },
            `${String(result.date ?? '')}${weekText}`),
          h('span', null, T('label.roomUsageCount').replace('{n}', String(count))),
          h('span', null, sourceText)),
        fromCache && stale && notice !== ''
          ? h('div', { className: 'hta-emptyrooms-note' }, notice)
          : null,
        warnings.length > 0
          ? h('div', { className: 'hta-emptyrooms-warning' },
            T('label.roomUsagePartial'),
            h('ul', { style: { margin: '4px 0 0', paddingLeft: 18 } },
              warnings.map((text, index) => h('li', { key: index }, text))))
          : null,
        rooms.length === 0
          ? h('div', { className: 'hta-emptyrooms-status' },
            h('div', { className: 'hta-emptyrooms-status-title' }, T('label.emptyRoomsEmpty')))
          : h('div', { className: 'hta-roomusage-list' },
            rooms.map((room, index) => {
              const slots = Array.isArray(room.slots) ? room.slots : [];
              return h('div', {
                key: `${room.name ?? room.room ?? index}`,
                className: 'hta-roomusage-room',
              },
                h('div', { className: 'hta-roomusage-head' },
                  h('span', { className: 'hta-roomusage-room-name' }, String(room.room ?? room.name ?? '')),
                  room.building
                    ? h('span', { className: 'hta-roomusage-room-building' }, String(room.building))
                    : null),
                slots.length === 0
                  ? h('div', { className: 'hta-roomusage-note' }, T('label.roomUsageUnknownDetail'))
                  : h('div', { className: 'hta-roomusage-slots' },
                    slots.map((slot, slotIndex) => {
                      const status = String(slot?.status ?? 'unknown');
                      const detail = [];
                      if (status === 'occupied') {
                        if (slot.source === 'grid-only' || !String(slot.course ?? '').trim()) {
                          detail.push(T('label.roomUsageGridOnly'));
                        } else {
                          detail.push(String(slot.course));
                          if (String(slot.teacher ?? '').trim() !== '') detail.push(String(slot.teacher));
                          if (Array.isArray(slot.weeks) && slot.weeks.length > 0) {
                            detail.push(T('label.roomUsageWeeks').replace('{weeks}', compactWeeks(slot.weeks)));
                          }
                        }
                      } else if (status === 'unknown') {
                        detail.push(T('label.roomUsageUnknownDetail'));
                      }
                      return h('div', {
                        key: `${slot?.section ?? slotIndex}-${slotIndex}`,
                        className: 'hta-roomusage-slot',
                        'data-status': status,
                      },
                        h('span', { className: 'hta-roomusage-time' },
                          `第${slot?.section ?? slotIndex + 1}-${(slot?.section ?? slotIndex + 1) + 1}节 ${String(slot?.timeRange ?? '')}`),
                        h('span', { className: 'hta-roomusage-badge', 'data-status': status },
                          roomUsageStatusLabel(status)),
                        detail.length > 0
                          ? h('span', { className: 'hta-roomusage-detail' }, detail.join(' · '))
                          : null);
                    })),
                String(room.reason ?? '') !== ''
                  ? h('div', { className: 'hta-roomusage-note' }, String(room.message ?? room.reason))
                  : null);
            })));
    }

    /**
     * 「更多功能 → 教室使用状况」页。
     *
     * 只读：只调 GET /api/hita/room-usage，不写 state.json、不写快照、不导入；
     * 缓存由宿主维护，页面只负责展示 source / stale / dataFrom。
     */
    function RoomUsagePage({ snapshot, onLogin }) {
      const today = String(snapshot?.today?.now ?? '');
      const termCampus = String(snapshot?.state?.term?.campus ?? 'benbu');
      const [date, setDate] = useState(today);
      const [beginSection, setBeginSection] = useState(1);
      const [endSection, setEndSection] = useState(12);
      const [campus, setCampus] = useState(CAMPUS_KEYS.includes(termCampus) ? termCampus : 'benbu');
      const [rooms, setRooms] = useState('');
      const [busy, setBusy] = useState(false);
      const [result, setResult] = useState(null);
      const [transportError, setTransportError] = useState('');
      const [inlineError, setInlineError] = useState('');

      const run = () => {
        if (busy) return;
        const problem = roomUsageFormError({ date, beginSection, endSection, campus, rooms });
        if (problem !== '') {
          setInlineError(problem);
          return;
        }
        setInlineError('');
        setTransportError('');
        setResult(null);
        setBusy(true);
        const params = new URLSearchParams({
          date: String(date).trim(),
          rooms: String(rooms).split(/[,，、;；\n\r]+/).map((item) => item.trim()).filter((item) => item !== '').join(','),
          begin: String(beginSection),
          end: String(endSection),
          campus,
        });
        api(`/room-usage?${params.toString()}`)
          .then((payload) => { setResult(payload); })
          .catch((failure) => {
            setResult(null);
            setTransportError(String(failure?.message ?? failure));
          })
          .finally(() => { setBusy(false); });
      };

      const sections = Array.from({ length: 12 }, (_, i) => i + 1);
      const sectionField = (value, onChange, label) => h(Field, { label },
        h('select', {
          className: 'hta-select', value,
          onChange: (event) => onChange(Number(event.target.value)),
        }, sections.map((n) => h('option', { key: n, value: n }, String(n)))));

      const unsupportedCampus = campus !== 'benbu';
      const form = h('div', { className: 'hta-emptyrooms-form hta-roomusage-form' },
        h(Field, { label: T('label.emptyRoomsDate') },
          h('input', {
            className: 'hta-input', type: 'date', value: date,
            onChange: (event) => setDate(event.target.value),
          })),
        sectionField(beginSection, setBeginSection, T('label.emptyRoomsBegin')),
        sectionField(endSection, setEndSection, T('label.emptyRoomsEnd')),
        h(Field, { label: T('label.emptyRoomsCampus') },
          h('select', {
            className: 'hta-select', value: campus,
            onChange: (event) => setCampus(event.target.value),
          }, CAMPUS_KEYS.map((id) => h('option', { key: id, value: id }, campusLabelOf(id))))),
        h('label', { className: 'hta-field hta-roomusage-rooms' },
          h('span', { className: 'hta-field-label' }, T('label.roomUsageRooms')),
          h('input', {
            className: 'hta-input', value: rooms,
            placeholder: T('label.roomUsageRoomsPlaceholder'),
            onChange: (event) => setRooms(event.target.value),
          })),
        h('div', { className: 'hta-emptyrooms-actions' },
          h('button', {
            type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
            disabled: busy || unsupportedCampus, onClick: run,
          }, busy ? T('label.emptyRoomsBusy') : T('label.emptyRoomsQuery'))));

      return h('div', { className: 'hta-roomusage-page' },
        h('div', { className: 'hta-more-head' },
          h('span', { className: 'hta-more-title' }, T('label.moreRoomUsage')),
          h('span', { className: 'hta-more-sub' }, T('label.roomUsagePageSub'))),
        h(Card, null,
          form,
          h('div', { className: 'hta-emptyrooms-field-hint', style: { marginTop: 6 } },
            T('label.roomUsageRoomsHint')),
          h('div', { className: 'hta-emptyrooms-field-hint', style: { marginTop: 2 } },
            T('label.roomUsageBlockHint')),
          inlineError !== ''
            ? h('div', { className: 'hta-emptyrooms-error' }, inlineError)
            : null,
          unsupportedCampus
            ? h('div', { className: 'hta-emptyrooms-warning', style: { marginTop: 8, marginBottom: 0 } },
              T('label.roomUsageUnsupportedCampus').replace('{campus}', campusLabelOf(campus)))
            : null,
          busy
            ? h('div', { className: 'hta-emptyrooms-note', style: { marginTop: 10 } },
              T('label.roomUsageBusyHint'))
            : null,
          transportError !== ''
            ? h('div', { className: 'hta-emptyrooms-status', 'data-tone': 'error' },
              h('div', { className: 'hta-emptyrooms-status-title' }, T('label.emptyRoomsNetwork')),
              h('div', { className: 'hta-emptyrooms-note', style: { marginBottom: 0 } }, transportError),
              h('div', { className: 'hta-emptyrooms-status-actions' },
                h('button', {
                  type: 'button', className: 'hta-btn', 'data-size': 'sm', onClick: run,
                }, T('label.emptyRoomsRetry'))))
            : (result !== null ? h(RoomUsageResult, { result, onLogin, onRetry: run }) : null)));
    }

    function TodayPage({ snapshot, onEdit, onPreviewReady, update, updateBusy, onCheckUpdate, onOpenUpdate, onOpenMore }) {
      const today = snapshot.today;
      const state = snapshot.state;
      const [clock, setClock] = useState(today.clock);
      useEffect(() => {
        const timer = setInterval(() => setClock(hm()), 20000);
        return () => clearInterval(timer);
      }, []);

      /**
       * 联网确认登录状态。结果覆盖到页面显示的那一份：
       * 本地判断只是「文件看起来还在」，联网能看见网关与教务的真实答复。
       *
       * **初始值来自后端缓存**：`snapshot.login.lastProbe` 是上一次探测的结果。
       * 以前这里写成 `useState(null)`，一切页签组件卸载、结果就没了，
       * 回来还得手动再点一次「联网确认」—— 用户报的正是这个。
       * 现在重挂载时直接用后端记住的那一份，并标明探测时间与来源。
       */
      const [probeBusy, setProbeBusy] = useState(false);
      const [probeResult, setProbeResult] = useState(snapshot.login?.lastProbe ?? null);
      const onProbeLogin = () => {
        if (probeBusy) return;
        setProbeBusy(true);
        api('/login/live')
          .then((result) => { setProbeResult(result); })
          .catch((problem) => { setProbeResult({ state: 'unknown', summary: `联网探测失败：${String(problem?.message ?? problem)}`, evidence: [], probedAt: new Date().toISOString() }); })
          .finally(() => { setProbeBusy(false); });
      };
      // 探测过一次就以它为准；没探过才用开页面时的本地判断。
      const loginView = probeResult ?? snapshot.login;

      const plans = today.plans;
      const doneCount = plans.filter((plan) => plan.status === 'done').length;
      const percent = plans.length === 0 ? 0 : Math.round((doneCount / plans.length) * 100);
      const goals = today.goalProgress;
      const weekTotal = today.weekDays.reduce((n, day) => n + day.courses.length, 0);

      const toggle = (id) => { hita.mutate('/plan/toggle', { id }).catch(() => { }); };

      const hero = h('div', { className: 'hta-hero', style: { marginBottom: 14 } },
        h('div', { className: 'hta-clock' }, clock),
        h('div', { className: 'hta-hero-meta' },
          h('span', { className: 'hta-hero-date' }, `${today.now}　${today.weekdayLabel}`),
          h('span', { className: 'hta-hero-week' },
            `${state.term.label || state.term.code || T('label.term')} · ${T('label.week').replace('{week}', String(today.week))}`)),
        h('div', { className: 'hta-hero-stats' },
          h('div', { className: 'hta-stat' },
            h('span', { className: 'hta-stat-value' }, String(today.courses.length)),
            h('span', { className: 'hta-stat-label' }, T('label.todayCourse'))),
          h('div', { className: 'hta-stat' },
            h('span', { className: 'hta-stat-value' }, `${doneCount}/${plans.length}`),
            h('span', { className: 'hta-stat-label' }, T('label.todayPlan'))),
          h('div', { className: 'hta-stat' },
            h('span', { className: 'hta-stat-value' }, `${goals.progress}%`),
            h('span', { className: 'hta-stat-label' }, T('label.goalProgress')))));

      const examsToday = today.exams ?? [];
      const courseCard = h(Card, {
        title: T('label.todayCourse'),
        sub: today.next
          ? `${T('label.nextCourse')} ${today.next.start} ${today.next.name}`
          : (today.courses.length > 0 ? T('label.noMoreCourse') : ''),
      },
        examsToday.length > 0
          ? h('div', { style: { marginBottom: 8 } },
            examsToday.map((exam) => h('div', {
              key: `x-${exam.id}`,
              style: {
                display: 'flex', gap: 10, alignItems: 'baseline',
                padding: '7px 9px', marginBottom: 5, borderRadius: 8,
                border: '1px solid var(--dsw-alias-state-warn-primary)',
                background: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent)',
              },
            },
              h('span', { style: { fontSize: 12.5, fontWeight: 700 } }, `🎯 ${exam.name}`),
              h('span', { className: 'hta-tag' }, exam.type),
              h('span', { className: 'hta-row-meta', style: { marginLeft: 'auto' } },
                `${exam.start}${exam.end ? `-${exam.end}` : ''} · ${exam.room}`))))
          : null,
        today.courses.length === 0 && examsToday.length === 0
          ? h(Empty, null, T('label.noCourse'))
          : (today.courses.length === 0 ? null : h('div', { className: 'hta-timeline' },
            today.courses.map((course, index) => h(CourseRow, {
              key: `${course.id}-${index}`,
              course,
              dim: course.end < clock,
            })))));

      const planCard = h(Card, {
        title: T('label.todayPlan'),
        sub: [
          T('label.planDone').replace('{done}', String(doneCount)).replace('{total}', String(plans.length)),
          // 逾期项不在今日清单里，但要让用户知道它们还在（去计划页处理）。
          (today.overduePlans ?? []).length === 0
            ? null
            : T('label.planOverdueCount').replace('{n}', String(today.overduePlans.length)),
        ].filter(Boolean).join(' · '),
        actions: h('button', {
          type: 'button', className: 'hta-btn', 'data-size': 'sm',
          onClick: () => onEdit({ kind: 'plan', plan: null }),
        }, '+ ' + T('btn.add')),
      },
        plans.length > 0 ? h(Progress, { value: percent }) : null,
        (today.overduePlans ?? []).length === 0
          ? null
          : h('div', {
            style: {
              marginTop: 8, padding: '6px 9px', borderRadius: 8, fontSize: 11.5,
              border: '1px solid var(--dsw-alias-state-warn-primary)',
              background: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent)',
            },
          }, T('label.planOverdueHint')),
        plans.length === 0
          ? h(Empty, null, T('label.noPlan'))
          : h('div', { className: 'hta-timeline', style: { marginTop: 8 } },
            plans.map((plan) => h(PlanRow, {
              key: plan.id,
              plan,
              onToggle: toggle,
              onEdit: (target) => onEdit({ kind: 'plan', plan: target }),
            }))));

      const weekCard = today.weekDays.length > 0
        ? h(Card, {
          title: T('label.weekOverview'),
          sub: T('label.courses').replace('{n}', String(weekTotal)),
        }, h(WeekStrip, { days: today.weekDays }))
        : null;

      const goalsCard = h(Card, {
        title: T('label.goals'),
        sub: `${goals.active} ${T('label.activeGoals')} · ${goals.done} ${T('label.doneGoals')}`,
      },
        h(Progress, { value: goals.progress }),
        goals.goals.length === 0
          ? h(Empty, null, T('label.empty'))
          : h('div', { style: { marginTop: 10 } },
            goals.goals.slice(0, 6).map((goal) => h('div', {
              key: goal.id,
              style: { padding: '6px 0', borderTop: '1px solid var(--dsw-alias-border-l1)' },
            },
              h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline' } },
                h('span', { style: { flex: '1 1 auto', fontSize: 12.5 } }, goal.title),
                h('span', { className: 'hta-mono hta-muted' }, `${goal.progress}%`)),
              h('div', { style: { marginTop: 4 } }, h(Progress, { value: goal.progress }))))));

      const examCard = h(Card, { title: T('label.exams') },
        today.examCountdown.length === 0
          ? h(Empty, null, T('label.noExam'))
          : h('div', null,
            today.examCountdown.map((exam) => h('div', {
              key: exam.id,
              style: { padding: '7px 0', borderTop: '1px solid var(--dsw-alias-border-l1)' },
            },
              h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline' } },
                h('span', { style: { flex: '1 1 auto', fontSize: 12.5 } }, `${exam.name} ${exam.type}`),
                h(Chip, { tone: exam.daysLeft <= 3 ? 'warn' : undefined },
                  exam.daysLeft === 0
                    ? T('label.examToday')
                    : T('label.examDays').replace('{n}', String(exam.daysLeft)))),
              h('div', { className: 'hta-row-meta' }, `${exam.time} ${exam.room}`)))));

      const importCard = h(Card, {
        title: T('label.importStatus'),
        sub: T('label.importStatusSub'),
        actions: h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          snapshot.snapshots?.length > 0
            ? h('button', {
              type: 'button', className: 'hta-btn', 'data-size': 'sm',
              onClick: () => onEdit({ kind: 'rollback' }),
            }, T('label.importRollback'))
            : null,
          h('a', {
            className: 'hta-btn hta-link', 'data-size': 'sm',
            href: exportIcsHref(state),
            download: '',
            title: T('btn.exportIcs'),
          }, T('btn.exportIcs')),
          h('button', {
            type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
            onClick: () => onEdit({ kind: 'import' }),
          }, T('label.import'))),
      }, h(ImportStatus, {
        login: loginView,
        info: snapshot.info,
        snapshots: snapshot.snapshots,
        probing: probeBusy,
        onProbe: onProbeLogin,
        /** 读到待确认的结果 → 交给页面顶层弹确认窗，不在这里渲染。 */
        onPreviewReady: onPreviewReady,
      }));

      /**
       * 今日页只留一个轻量入口。
       *
       * 完整的查询表单与结果区在「更多功能 → 空教室查询」里只有一份，
       * 这里不重复一套查询逻辑，避免两处结果口径不一致。
       */
      const emptyRoomEntry = h(Card, {
        title: T('label.emptyRooms'),
        sub: T('label.emptyRoomsSub'),
        actions: h('button', {
          type: 'button', className: 'hta-btn', 'data-size': 'sm',
          onClick: onOpenMore,
        }, T('label.emptyRoomsOpen')),
      }, h('div', { className: 'hta-muted', style: { fontSize: 11.5, lineHeight: 1.6 } },
        T('label.emptyRoomsShortcut')));

      const versionCard = h(VersionCard, {
        version: snapshot.version,
        update,
        busy: updateBusy,
        onCheck: onCheckUpdate,
        onOpen: onOpenUpdate,
      });

      const left = h('div', { className: 'hta-grid', style: { gap: 14 } }, courseCard, planCard, weekCard);
      const right = h('div', { className: 'hta-grid', style: { gap: 14 } }, emptyRoomEntry, goalsCard, examCard, importCard, versionCard);

      return h('div', { className: 'hta-scroll' },
        hero,
        h('div', { className: 'hta-grid hta-col-2' }, left, right));
    }

    /* -------------------------------------------------------------- 课表 */

    function WeekPage({ snapshot, onEdit }) {
      const state = snapshot.state;
      const todayWeek = Math.max(1, snapshot.today.week);
      const total = Math.max(1, state.term.totalWeeks);
      const [week, setWeek] = useState(todayWeek);

      const startDay = useMemo(() => {
        const start = parseDay(state.term.startDate);
        start.setDate(start.getDate() + (week - 1) * 7);
        return ymd(start);
      }, [state.term.startDate, week]);

      const days = useMemo(() => WEEKDAYS.map((label, index) => {
        const day = addDays(startDay, index);
        return { label, day, date: parseDay(day).getDate(), isToday: day === snapshot.today.now };
      }), [startDay, snapshot.today.now]);

      /**
       * 本周要显示的课程 —— **只取当前课表那一份**。
       *
       * 这里必须按 `activeTimetableId` 过滤。早期版本直接遍历 `state.courses`
       * （全部课表的课），于是切换课表后下拉框变了、网格内容却还是原来那份，
       * 用户看到的就是「显示自定义课表 1 但内容是旧的」。
       *
       * 规则与服务端 `lib/schedule.js` 的 `activeCourses` 逐字一致：
       * - 有 `activeTimetableId` 就只取该课表的课，**空就是空**；
       * - 只有「所有课都没有 timetableId」（v3 之前的老数据）才退回全部。
       *
       * 「当前课表没课就退回全部」是错的：那会让切到空课表看起来像没切换。
       */
      const activeCourses = useMemo(() => {
        const all = state.courses ?? [];
        const id = state.activeTimetableId ?? '';
        if (id === '') return all;
        const scoped = all.filter((course) => course.timetableId === id);
        if (scoped.length > 0) return scoped;
        const hasAssignment = all.some((course) => String(course.timetableId ?? '') !== '');
        return hasAssignment ? [] : all;
      }, [state.courses, state.activeTimetableId]);

      /**
       * 本周要显示的考试 —— 和课程一样，只取当前课表那一份。
       *
       * 这里曾经漏了过滤：课程做了 `activeCourses`，考试却直接遍历
       * `state.exams` 全表。后端的 `weekView` 确实按课表过滤过，但课表页
       * 并不走 `/week` —— 它拿 `snapshot.state` 在浏览器里自己算格子，
       * 于是后端修好了、界面照样把别的课表的考试画进来。
       */
      const activeExams = useMemo(
        () => examsOfActiveTimetable(state),
        [state.exams, state.courses, state.activeTimetableId],
      );

      /**
       * 一周的格子模型：每天一个 Map<起始节, 课程[]>，再加一个「被跨节课程占住的行」集合。
       * 两件事都在 useMemo 里算完，渲染阶段只读 —— 渲染时改 memo 会让第二次渲染少画格子
       * （早期版本就是这么少画了周末那两列）。
       * 同一节撞课时保留多门：第一门画满格子，其余进 title 与角标，不静默丢课。
       */
      const model = useMemo(() => {
        const byDay = WEEKDAYS.map(() => new Map());
        for (const course of activeCourses) {
          const index = Number(course.dayOfWeek) - 1;
          if (index < 0 || index > 6) continue;
          if (course.weeks.length > 0 && !course.weeks.includes(week)) continue;
          const begin = Math.max(1, Math.min(12, Number(course.beginSection) || 1));
          const list = byDay[index].get(begin);
          if (list === undefined) byDay[index].set(begin, [course]);
          else list.push(course);
        }

        /**
         * 考试按「这周的日期」落格，而不是按星期几 —— 考试是一次性的，
         * 只有日期没有每周重复。日期不在本周、或日期没解析出来的都不进网格
         * （后者仍在考试页列出）。
         */
        const examsByDay = WEEKDAYS.map(() => new Map());
        for (const exam of activeExams) {
          if (!exam.date) continue;
          const offset = Math.round((parseDay(exam.date).getTime() - parseDay(startDay).getTime()) / 86400000);
          if (offset < 0 || offset > 6) continue;
          const begin = Math.max(1, Math.min(12, Number(exam.beginSection) || 1));
          const list = examsByDay[offset].get(begin);
          const row = { ...exam, beginSection: begin };
          if (list === undefined) examsByDay[offset].set(begin, [row]);
          else list.push(row);
        }

        const covered = byDay.map((map, index) => {
          const set = new Set();
          const claim = (begin, count) => {
            const span = Math.max(1, Math.min(13 - begin, Number(count) || 1));
            for (let s = begin + 1; s < begin + span; s++) set.add(s);
          };
          for (const [begin, list] of map) claim(begin, list[0].sectionCount);
          for (const [begin, list] of examsByDay[index]) claim(begin, list[0].sectionCount);
          return set;
        });
        return { byDay, examsByDay, covered };
      }, [activeCourses, activeExams, week, startDay]);

      const cells = [];
      for (let dayIndex = 0; dayIndex < 7; dayIndex++) {
        const col = dayIndex + 2;
        for (let section = 1; section <= 12; section++) {
          if (model.covered[dayIndex].has(section)) continue;

          // 同一格既有考试又有课时先画考试：考试是硬约束，改不了时间。
          const examList = model.examsByDay[dayIndex].get(section);
          if (examList !== undefined) {
            const exam = examList[0];
            const span = Math.max(1, Math.min(13 - section, Number(exam.sectionCount) || 1));
            cells.push(h('button', {
              key: `e-${dayIndex}-${section}`,
              type: 'button',
              className: 'hta-exam-cell',
              style: { gridColumn: col, gridRow: `${section + 1} / span ${span}` },
              onClick: () => onEdit({ kind: 'exam', exam }),
              title: `${exam.start}${exam.end ? `-${exam.end}` : ''} ${exam.name} ${exam.type} ${exam.room}`,
            },
              h('span', { className: 'hta-exam-name' }, `🎯 ${exam.name}`),
              h('span', { className: 'hta-exam-meta' }, `${exam.type} ${exam.room}`),
              h('span', { className: 'hta-exam-meta' }, `${exam.start}${exam.end ? `-${exam.end}` : ''}`)));
            continue;
          }

          const list = model.byDay[dayIndex].get(section);
          if (list === undefined) {
            cells.push(h('div', {
              key: `c-${dayIndex}-${section}`,
              className: 'hta-tt-cell',
              style: { gridColumn: col, gridRow: String(section + 1) },
              'data-weekend': dayIndex >= 5 ? '1' : '0',
            }));
            continue;
          }
          const course = list[0];
          const span = Math.max(1, Math.min(13 - section, Number(course.sectionCount) || 1));
          const extra = list.slice(1);
          cells.push(h('button', {
            key: `l-${dayIndex}-${section}`,
            type: 'button',
            className: 'hta-lesson',
            style: { gridColumn: col, gridRow: `${section + 1} / span ${span}`, '--hta-course': course.color },
            onClick: () => onEdit({ kind: 'course', course }),
            title: [
              `${course.start ?? ''} ${course.name} ${course.classroom} ${course.weeksText}`,
              ...extra.map((item) => `${T('label.conflict')}: ${item.name} ${item.classroom}`),
            ].join('\n'),
          },
            h('span', { className: 'hta-lesson-name' }, course.name),
            extra.length > 0
              ? h('span', { className: 'hta-lesson-name', style: { opacity: .7 } },
                `+${extra.length} ${extra[0].name}`)
              : null,
            h('span', { className: 'hta-lesson-meta' }, course.classroom),
            h('span', { className: 'hta-lesson-meta' }, course.teacher)));
        }
      }

      const axis = [];
      for (let section = 1; section <= 12; section++) {
        /**
         * 每行统一显示「节号 + 该节的起止时间」。
         *
         * 之前是奇偶行不同格式（奇数行 `1-2 / 08:00-09:45`、偶数行 `2 / 08:55`），
         * 视觉上很乱：同一列里一半两节一组、一半单节，对不齐也读不顺。
         *
         * 现在每行都是同一结构：上面节号、下面该节的起止时刻。
         * 12 行读下来节奏一致，也不会出现「2 为什么没有结束时间」的疑问。
         */
        const [startClock, endClock] = SECTION_TIMES[section - 1] ?? ['', ''];
        axis.push(h('div', {
          key: `axis-${section}`,
          className: 'hta-tt-slot',
          style: { gridColumn: 1, gridRow: String(section + 1) },
        },
          h('div', { style: { fontWeight: 600 } }, String(section)),
          h('div', { style: { opacity: .7, fontSize: 10, whiteSpace: 'nowrap' } },
            startClock === '' ? '' : `${startClock}-${endClock}`)));
      }

      const toolbar = h('div', {
        style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' },
      },
        h('button', {
          type: 'button', className: 'hta-btn', 'data-size': 'sm',
          onClick: () => setWeek((w) => Math.max(1, w - 1)),
          disabled: week <= 1, 'aria-label': T('btn.prevWeek'),
        }, '‹'),
        h('button', {
          type: 'button', className: 'hta-btn', 'data-size': 'sm',
          onClick: () => setWeek((w) => Math.min(total, w + 1)),
          disabled: week >= total, 'aria-label': T('btn.nextWeek'),
        }, '›'),
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8 } },
          h('span', { style: { fontSize: 15, fontWeight: 600 } },
            T('label.week').replace('{week}', String(week))),
          h('span', { className: 'hta-muted', style: { fontSize: 11 } },
            `${startDay} ~ ${addDays(startDay, 6)}`)),
        h('button', {
          type: 'button', className: 'hta-btn', 'data-size': 'sm',
          onClick: () => setWeek(todayWeek),
          disabled: week === todayWeek,
        }, T('btn.today')),
        // 课表切换：多份课表共存时用来选当前看哪一份。
        h('select', {
          className: 'hta-select', style: { maxWidth: 190, height: 26, fontSize: 12 },
          value: state.activeTimetableId ?? '',
          title: T('label.timetableSwitchHint'),
          onChange: (event) => {
            const id = event.target.value;
            if (id === '__manage__') { onEdit({ kind: 'timetables' }); return; }
            hita.mutate('/timetable/active', { id }).catch(() => { });
          },
        },
          (state.timetables ?? []).map((tt) => h('option', { key: tt.id, value: tt.id },
            `${tt.kind === 'imported' ? '📥' : '✎'} ${tt.name}`)),
          h('option', { key: '__manage__', value: '__manage__' }, T('label.timetableManage'))),
        h('div', { style: { flex: '1 1 auto' } }),
        h('span', { className: 'hta-muted', style: { fontSize: 11 } },
          `${state.term.label || state.term.code || T('label.term')} · ${T('label.startDate')} ${state.term.startDate} · ${T('label.totalWeeks')} ${total}`),
        h('a', {
          className: 'hta-btn hta-link', 'data-size': 'sm',
          href: exportIcsHref(state),
          download: '',
          title: T('btn.exportIcs'),
        }, T('btn.exportIcs')),
        h('button', {
          type: 'button', className: 'hta-btn', 'data-size': 'sm',
          onClick: () => onEdit({ kind: 'exam', exam: null, date: startDay }),
        }, '+ ' + T('label.newExam')),
        h('button', {
          type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
          onClick: () => onEdit({ kind: 'course', course: null, dayOfWeek: 1, beginSection: 1 }),
        }, '+ ' + T('label.newCourse')));

      const grid = h('div', { style: { overflowX: 'auto', paddingBottom: 8 } },
        h('div', { className: 'hta-timetable' },
          h('div', { className: 'hta-tt-corner', style: { gridColumn: 1, gridRow: 1 } }),
          days.map((day, index) => h('div', {
            key: `head-${day.day}`,
            className: 'hta-tt-head',
            style: { gridColumn: index + 2, gridRow: 1 },
            'data-today': day.isToday ? '1' : '0',
          },
            h('div', null, day.label),
            h('div', { className: 'hta-tt-head-date' }, String(day.date)))),
          axis,
          cells));

      /**
       * 空状态提示按**当前课表**判断，不是全部课表。
       *
       * 用 `state.courses.length` 的话，新建一份空的自定义课表后，
       * 网格明明是空的、提示却不出来，用户会以为页面坏了。
       */
      const emptyHint = activeCourses.length === 0
        ? h('div', { className: 'hta-card', style: { marginTop: 14 } },
          h('div', { className: 'hta-empty' },
            T('label.empty'),
            h('br'),
            T('label.importHint'),
            h('div', { style: { marginTop: 10 } },
              h('button', {
                type: 'button', className: 'hta-btn', 'data-variant': 'primary',
                onClick: () => onEdit({ kind: 'import' }),
              }, T('label.import')))))
        : null;

      return h('div', { className: 'hta-scroll' }, toolbar, grid, emptyHint);
    }

    /* -------------------------------------------------------------- 考试 */

    /** 倒计时天数 → 一个能看懂的短语 + 语气。 */
    function countdown(daysLeft) {
      if (daysLeft === null || daysLeft === undefined) return { text: '—', tone: undefined };
      if (daysLeft < 0) return { text: T('label.examPassed'), tone: undefined };
      if (daysLeft === 0) return { text: T('label.examToday'), tone: 'today' };
      if (daysLeft === 1) return { text: T('label.examTomorrow'), tone: 'soon' };
      return {
        text: T('label.examDays').replace('{n}', String(daysLeft)),
        tone: daysLeft <= 7 ? 'soon' : undefined,
      };
    }

    function ExamRow({ exam, onEdit }) {
      const { text, tone } = countdown(exam.daysLeft);
      return h('div', { className: 'hta-exam-row', 'data-past': exam.past ? '1' : '0' },
        h('div', { className: 'hta-exam-when' },
          h('div', { className: 'hta-exam-date' }, exam.date ? exam.date.slice(5) : '—'),
          h('div', null, exam.start ? `${exam.start}${exam.end ? `-${exam.end}` : ''}` : '')),
        h('div', { className: 'hta-exam-body' },
          h('div', { className: 'hta-exam-title' }, exam.name),
          h('div', { className: 'hta-exam-info' },
            [exam.type, exam.room, exam.seat ? `${exam.seat} 号` : ''].filter((x) => x !== '').join(' · ') || '—'),
          exam.time && exam.date === '' ? h('div', { className: 'hta-exam-info' }, exam.time) : null),
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          h('span', { className: 'hta-countdown', 'data-tone': tone }, text),
          h('button', {
            type: 'button', className: 'hta-btn', 'data-variant': 'ghost', 'data-size': 'sm',
            onClick: () => onEdit(exam),
          }, T('btn.edit'))));
    }

    /**
     * 成绩表。
     *
     * 三件事必须同时成立，否则「列出期中期末」就只是摆设：
     * 1. 期中 / 期末是**独立两列**，不是塞进成绩里；
     * 2. 教务没给分项的课显示「—」，不显示 0、不拿总评顶替；
     * 3. 有分项的课可以展开看完整权重构成（教务明细页给的就是这个）。
     *
     * 分项展开状态放在组件内（哪一行展开是纯界面状态，不进 state.json）。
     */
    function ScoreTable({ rows, onEdit, onRemove, showTerm }) {
      const [openId, setOpenId] = useState('');

      return h('table', { className: 'hta-scores' },
        h('thead', null, h('tr', null,
          showTerm ? h('th', null, T('label.scoreTerm')) : null,
          h('th', null, T('label.scoreName')),
          h('th', { style: { textAlign: 'right' } }, T('label.scoreMidterm')),
          h('th', { style: { textAlign: 'right' } }, T('label.scoreFinal')),
          h('th', { style: { textAlign: 'right' } }, T('label.scoreValue')),
          h('th', { style: { textAlign: 'right' } }, T('label.scoreCredit')),
          h('th', null, ''),
        )),
        h('tbody', null, rows.flatMap((row) => {
          const numeric = row.scoreValue;
          const failed = numeric !== null && numeric < 60;
          const parts = Array.isArray(row.components) ? row.components : [];
          const open = openId === row.id;

          const main = h('tr', { key: row.id },
            showTerm ? h('td', { className: 'hta-muted' }, row.termLabel || row.term || '—') : null,
            h('td', null,
              h('div', null, row.name),
              row.inGpa === false
                ? h('div', { className: 'hta-exam-info' }, T('label.scoreOnlyOfficial'))
                : null),
            h('td', { 'data-num': '1', style: { textAlign: 'right' } }, row.midterm || '—'),
            h('td', { 'data-num': '1', style: { textAlign: 'right' } }, row.final || '—'),
            h('td', { 'data-num': '1', style: { textAlign: 'right' } },
              h('span', { className: failed ? 'hta-score-fail' : undefined }, row.score || T('label.notProvided')),
              row.estimated ? h('span', { className: 'hta-score-est' }, ' (估)') : null),
            h('td', { 'data-num': '1', style: { textAlign: 'right' } }, row.credit || '—'),
            h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
              parts.length > 0
                ? h('button', {
                  type: 'button', className: 'hta-btn', 'data-variant': 'ghost', 'data-size': 'sm',
                  onClick: () => setOpenId(open ? '' : row.id),
                  title: T('label.scoreComponents'),
                }, open ? T('label.closeDetail') : T('label.openDetail'))
                : null,
              h('button', {
                type: 'button', className: 'hta-btn', 'data-variant': 'ghost', 'data-size': 'sm',
                onClick: () => onEdit(row),
              }, T('btn.edit')),
              h('button', {
                type: 'button', className: 'hta-btn', 'data-variant': 'ghost', 'data-size': 'sm',
                onClick: () => onRemove(row.id),
                title: T('label.delete'),
              }, '×')));

          if (!open) return [main];

          /** 展开行：一列到底列出「项目 / 权重 / 得分 / 折算」，跨所有列。 */
          const cols = 5 + (showTerm ? 1 : 0) + 1;
          const partRows = parts.map((part, index) => h('div', {
            key: `${row.id}-p${index}`,
            className: 'hta-score-part',
          },
            h('span', { className: 'hta-score-part-name' }, part.name),
            h('span', { className: 'hta-muted' }, `${part.weight}%`),
            h('span', { 'data-num': '1' }, part.score || '—'),
            part.weighted !== ''
              ? h('span', { className: 'hta-muted' }, `→ ${part.weighted}`)
              : null));

          const detailCell = parts.length === 0
            ? h('div', { className: 'hta-exam-info' }, T('label.notProvidedHint'))
            : h('div', { className: 'hta-score-parts' }, partRows);

          return [main, h('tr', { key: `${row.id}-parts`, className: 'hta-score-parts-row' },
            h('td', { colSpan: cols }, detailCell))];
        })));
    }

    /**
     * 学分进度卡片。数据在 `snapshot.state.curriculum`，只读；
     * 「读取学分进度」走 POST /curriculum/refresh，失败保留上一次结果并给出原因。
     */
    function CurriculumCard({ curriculum, busy, message, onRefresh }) {
      const numText = (value) => (typeof value === 'number' ? String(value) : '—');
      const totalRequired = typeof curriculum?.totalRequired === 'number' ? curriculum.totalRequired : null;
      const totalCompleted = typeof curriculum?.totalCompleted === 'number' ? curriculum.totalCompleted : null;
      const totalRemaining = typeof curriculum?.totalRemaining === 'number'
        ? curriculum.totalRemaining
        : (totalRequired !== null && totalCompleted !== null ? Math.max(0, totalRequired - totalCompleted) : null);
      const percent = totalRequired !== null && totalRequired > 0 && totalCompleted !== null
        ? Math.round((totalCompleted / totalRequired) * 100)
        : 0;
      const hasData = curriculum !== null && curriculum !== undefined && String(curriculum.fetchedAt ?? '') !== '';
      // 卡片上标完整日期（YYYY-MM-DD HH:mm），与 #18 的数据来源标注语义一致。
      const fetchedStamp = String(curriculum?.fetchedAt ?? '').replace('T', ' ').slice(0, 16);

      const refreshButton = h('button', {
        type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
        disabled: busy === true,
        onClick: onRefresh,
      }, busy === true ? T('label.curriculumRefreshing') : T('label.curriculumRefresh'));

      if (!hasData) {
        return h(Card, {
          title: T('label.curriculum'),
          sub: T('label.curriculumSub'),
          actions: refreshButton,
        },
          message ? h('div', { className: 'hta-exam-info', style: { color: 'var(--dsw-alias-state-warn-primary)', marginBottom: 8 } }, message) : null,
          h('div', { className: 'hta-empty' }, T('label.curriculumEmpty')));
      }

      const categoryRows = (curriculum.categories ?? []).map((category) => {
        const required = typeof category.required === 'number' ? category.required : null;
        const completed = typeof category.completed === 'number' ? category.completed : null;
        const remaining = typeof category.remaining === 'number'
          ? category.remaining
          : (required !== null && completed !== null ? Math.max(0, required - completed) : null);
        const value = required !== null && required > 0 && completed !== null ? Math.round((completed / required) * 100) : 0;
        return h('div', { key: category.id || category.name, style: { padding: '6px 0', borderTop: '1px solid var(--dsw-alias-border-l1)' } },
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline' } },
            h('span', { style: { flex: '1 1 auto', fontSize: 12.5 } }, category.name),
            h('span', { className: 'hta-mono hta-muted' }, `${numText(completed)} / ${numText(required)}`),
            category.passed === true
              ? h(Chip, { tone: 'ok' }, T('label.curriculumPassed'))
              : (remaining !== null
                ? h(Chip, { tone: 'warn' }, T('label.curriculumRemaining').replace('{n}', String(remaining)))
                : h(Chip, null, T('label.curriculumUnknown')))),
          h('div', { style: { marginTop: 4 } }, h(Progress, { value })));
      });

      const groupRows = (curriculum.groups ?? []).map((group) => {
        const required = typeof group.required === 'number' ? group.required : null;
        const completed = typeof group.completed === 'number' ? group.completed : null;
        const remaining = required !== null && completed !== null ? Math.max(0, required - completed) : null;
        const unfinished = group.passed !== true;
        return h('div', {
          key: group.id,
          style: {
            padding: '5px 0',
            borderTop: '1px solid var(--dsw-alias-border-l1)',
            paddingLeft: Math.min(6, group.depth) * 14,
            borderLeft: unfinished && remaining !== null && remaining > 0
              ? '2px solid var(--dsw-alias-state-warn-primary)'
              : undefined,
          },
        },
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline' } },
            h('span', { style: { flex: '1 1 auto', fontSize: 12.5 } }, group.name),
            h('span', { className: 'hta-mono hta-muted' },
              `${numText(completed)} / ${numText(required)} ${T('label.curriculumCredits')}`
              + (typeof group.requiredCourses === 'number'
                ? ` · ${T('label.curriculumCourses').replace('{a}', numText(group.completedCourses)).replace('{b}', String(group.requiredCourses))}`
                : '')),
            group.passed === true
              ? h(Chip, { tone: 'ok' }, T('label.curriculumPassed'))
              : (remaining !== null && remaining > 0
                ? h(Chip, { tone: 'warn' }, T('label.curriculumRemaining').replace('{n}', String(remaining)))
                : (group.passed === null ? h(Chip, null, T('label.curriculumUnknown')) : null))),
          group.courses.length > 0
            ? h('div', { className: 'hta-exam-info', style: { marginTop: 2 } },
              group.courses.map((course) => `${course.name}${course.completed ? ' ✓' : ''}`).join(' · '))
            : null);
      });

      return h(Card, {
        title: T('label.curriculum'),
        sub: T('label.curriculumSub'),
        actions: refreshButton,
      },
        message
          ? h('div', { className: 'hta-exam-info', style: { color: 'var(--dsw-alias-state-warn-primary)', marginBottom: 8 } },
            `${T('label.curriculumKeepLast')}：${message}`)
          : null,
        h('div', { className: 'hta-metrics' },
          h('div', { className: 'hta-metric' },
            h('span', { className: 'hta-metric-value' }, numText(totalCompleted)),
            h('span', { className: 'hta-metric-label' }, T('label.curriculumCompleted'))),
          h('div', { className: 'hta-metric' },
            h('span', { className: 'hta-metric-value' }, numText(totalRequired)),
            h('span', { className: 'hta-metric-label' }, T('label.curriculumTotal'))),
          h('div', { className: 'hta-metric' },
            h('span', { className: 'hta-metric-value' }, numText(totalRemaining)),
            h('span', { className: 'hta-metric-label' }, T('label.curriculumRemainingLabel'))),
        ),
        totalRequired !== null ? h('div', { style: { margin: '4px 0 10px' } }, h(Progress, { value: percent })) : null,
        h('div', { className: 'hta-ws-head' }, T('label.curriculumCategories')),
        categoryRows.length === 0 ? h('div', { className: 'hta-empty' }, '—') : h('div', null, categoryRows),
        h('div', { className: 'hta-ws-head', style: { marginTop: 10 } }, T('label.curriculumGroups')),
        groupRows.length === 0 ? h('div', { className: 'hta-empty' }, '—') : h('div', null, groupRows),
        (curriculum.notices ?? []).length > 0
          ? h('div', { className: 'hta-exam-info', style: { marginTop: 8 } }, curriculum.notices.map((notice) => `注意：${notice}`).join(' '))
          : null,
        h('div', { className: 'hta-exam-info', style: { marginTop: 6 } },
          `${T('label.curriculumSource')} ${fetchedStamp} · ${curriculum.sourceLabel || '教务培养方案查询'}（只读）`));
    }

    function ExamsPage({ snapshot, onEdit }) {
      const state = snapshot.state;
      const stats = snapshot.today.scoreStats ?? { count: 0, counted: 0, groups: [], buckets: {} };
      const [curriculumBusy, setCurriculumBusy] = useState(false);
      const [curriculumMessage, setCurriculumMessage] = useState('');
      const refreshCurriculum = () => {
        if (curriculumBusy) return;
        setCurriculumBusy(true);
        setCurriculumMessage('');
        api('/curriculum/refresh', {})
          .then((result) => {
            if (result?.ok !== true) {
              setCurriculumMessage(`[${String(result?.reason ?? 'failed')}] ${String(result?.message ?? '')}`.trim());
            }
            return hita.load();
          })
          .catch((problem) => setCurriculumMessage(String(problem?.message ?? problem)))
          .finally(() => setCurriculumBusy(false));
      };

      /* 考试按「未来 / 已考 / 日期未识别」三段，成绩按学期分组。
         考试同样只取当前课表那一份 —— 否则切课表后考试页还是旧数据。 */
      const now = snapshot.today.now;
      const rows = examsOfActiveTimetable(state).map((exam) => {
        const daysLeft = exam.date === ''
          ? null
          : Math.round((parseDay(exam.date).getTime() - parseDay(now).getTime()) / 86400000);
        return { ...exam, daysLeft, past: daysLeft !== null && daysLeft < 0 };
      });
      const upcoming = rows
        .filter((exam) => !exam.past && exam.daysLeft !== null)
        .sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`));
      const undated = rows.filter((exam) => exam.daysLeft === null);
      const past = rows
        .filter((exam) => exam.past)
        .sort((a, b) => `${b.date}${b.start}`.localeCompare(`${a.date}${a.start}`));

      const removeExam = (id) => { hita.mutate('/exam/delete', { id }).catch(() => { }); };
      const removeScore = (id) => { hita.mutate('/score/delete', { id }).catch(() => { }); };

      const examCard = h(Card, {
        title: T('label.exams'),
        sub: `${upcoming.length} ${T('label.examsUpcoming')}${past.length > 0 ? ` · ${past.length} ${T('label.examsPast')}` : ''}`,
        actions: h('button', {
          type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
          onClick: () => onEdit({ kind: 'exam', exam: null, date: now }),
        }, '+ ' + T('label.newExam')),
      },
        rows.length === 0
          ? h('div', { className: 'hta-empty' },
            T('label.noExams'), h('br'), T('label.noExamsHint'))
          : h('div', null,
            upcoming.map((exam) => h(ExamRow, {
              key: exam.id, exam, onEdit: (target) => onEdit({ kind: 'exam', exam: target }),
            })),
            undated.length > 0
              ? h('div', null,
                h('div', { className: 'hta-ws-head' }, T('label.examsUndated')),
                undated.map((exam) => h(ExamRow, {
                  key: exam.id, exam, onEdit: (target) => onEdit({ kind: 'exam', exam: target }),
                })))
              : null,
            past.length > 0
              ? h('div', null,
                h('div', { className: 'hta-ws-head' }, T('label.examsPast')),
                past.map((exam) => h(ExamRow, {
                  key: exam.id, exam, onEdit: (target) => onEdit({ kind: 'exam', exam: target }),
                })))
              : null));

      /**
       * 成绩卡片。
       *
       * 用户要求三件事，这里逐条落实：
       * 1. 「列出当前学期的所有课程的期中、期末成绩」→ 表格有独立两列；
       * 2. 「直接读取显示总学分绩和排名」→ 顶部大字显示教务原值；
       * 3. 「可以切换学期查看不同学期的成绩」→ 下拉切换，切到某学期时
       *    顶部同时显示该学期自己的学分绩与排名（教务逐学期算的那份）。
       *
       * 关键原则：学分绩与排名**只回显教务原值**。教务没算（课程太少、
       * 成绩未齐）就显示「教务未提供」，绝不拿本地加权平均冒充官方值 ——
       * 两个数不一样，混着显示会让用户以为学校算错了。
       */
      const official = stats.official ?? {};
      const officialTerms = Array.isArray(official.terms) ? official.terms : [];
      const [termPick, setTermPick] = useState('__all__');

      /** 可选学期：成绩表里出现过的学期 ∪ 教务给了汇总的学期。 */
      const termOptions = useMemo(() => {
        const seen = new Map();
        for (const group of stats.groups ?? []) {
          seen.set(group.term, group.label || group.term);
        }
        for (const row of officialTerms) {
          if (!seen.has(row.label)) seen.set(row.label, row.label);
        }
        return [...seen.entries()].sort((a, b) => b[0].localeCompare(a[0]));
      }, [stats.groups, officialTerms]);

      const pickedTerm = termPick === '__all__' ? null : termPick;
      const termOfficial = pickedTerm === null
        ? official
        : (officialTerms.find((row) => row.label === pickedTerm) ?? null);

      const shownGroups = pickedTerm === null
        ? (stats.groups ?? [])
        : (stats.groups ?? []).filter((group) => group.term === pickedTerm || group.label === pickedTerm);

      const shownCount = shownGroups.reduce((sum, group) => sum + group.rows.length, 0);
      const hasBuckets = Object.values(stats.buckets ?? {}).some((n) => n > 0);

      /** 一个「标签 + 值」的统计块；值为空就显示教务未提供。 */
      const metric = (label, value, hint) => h('div', { className: 'hta-metric' },
        h('span', { className: 'hta-metric-value' }, value === '' || value === null || value === undefined ? '—' : String(value)),
        h('span', { className: 'hta-metric-label' }, value === '' || value === null || value === undefined ? `${label} · ${T('label.notProvided')}` : label),
        hint ? h('span', { className: 'hta-metric-hint' }, hint) : null);

      const rankText = termOfficial === null
        ? ''
        : (termOfficial.rankPosition && termOfficial.rankTotal
          ? T('label.rankOf').replace('{a}', String(termOfficial.rankPosition)).replace('{b}', String(termOfficial.rankTotal))
          : (termOfficial.rank ?? ''));

      const gpaBlock = stats.count === 0 ? null : h('div', null,
        h('div', { className: 'hta-metrics' },
          metric(pickedTerm === null ? T('label.officialGpa') : T('label.termGpa'),
            termOfficial?.weightedAverage ?? ''),
          metric(pickedTerm === null ? T('label.officialRank') : T('label.termRank'),
            rankText),
          metric(T('label.gpaAll'), termOfficial?.gpaAll ?? ''),
          metric(T('label.gpaExam'), termOfficial?.gpaExam ?? '')),
        h('div', { className: 'hta-exam-info', style: { marginTop: 6 } },
          [T('label.scored').replace('{n}', String(pickedTerm === null ? stats.counted : shownCount)),
            pickedTerm === null && stats.estimated > 0
              ? T('label.estimatedHint').replace('{n}', String(stats.estimated))
              : '',
            pickedTerm === null && stats.failed > 0
              ? T('label.failedCount').replace('{n}', String(stats.failed))
              : '']
            .filter((x) => x !== '').join(' · ')),
        h('div', { className: 'hta-exam-info', style: { marginTop: 2 } }, T('label.officialHint')),
        /** 本地加权平均只作为参考值，明确标「本地估算」，绝不与官方值混排。 */
        pickedTerm === null && stats.weightedAverage !== null
          ? h('div', { className: 'hta-exam-info', style: { marginTop: 2 } },
            `本地加权平均（参考）：${stats.weightedAverage} · ${stats.credits} ${T('label.creditsTotal')}`)
          : null,
        hasBuckets && pickedTerm === null
          ? h('div', { className: 'hta-buckets' },
            Object.entries(stats.buckets)
              .filter(([, n]) => n > 0)
              .map(([label, n]) => h('span', { key: label, className: 'hta-tag' }, `${label} ${n}`)))
          : null);

      /** 学期切换条：全部学期 + 每个学期。 */
      const termBar = termOptions.length <= 1 ? null : h('div', { className: 'hta-termbar' },
        h('button', {
          type: 'button',
          className: 'hta-term-chip',
          'data-active': pickedTerm === null ? '1' : undefined,
          onClick: () => setTermPick('__all__'),
        }, T('label.scoreTermAll')),
        termOptions.map(([code, label]) => h('button', {
          type: 'button',
          key: code,
          className: 'hta-term-chip',
          'data-active': pickedTerm === code ? '1' : undefined,
          onClick: () => setTermPick(code),
        }, label)));

      /** 一个学期的成绩块：标题行 + 表格。 */
      const groupBlock = (group) => h('div', { key: group.term, style: { marginBottom: 14 } },
        h('div', { className: 'hta-ws-head' },
          `${group.label}（${group.rows.length} 门${group.scorable > 0 ? ` · 均分 ${group.average}` : ''}${group.official?.weightedAverage ? ` · ${T('label.termGpa')} ${group.official.weightedAverage}` : ''}）`),
        h(ScoreTable, {
          rows: group.rows,
          showTerm: false,
          onEdit: (row) => onEdit({ kind: 'score', score: row }),
          onRemove: removeScore,
        }));

      let scoreBody;
      if (stats.count === 0) {
        scoreBody = h('div', { className: 'hta-empty' },
          T('label.noScores'), h('br'), T('label.noScoresHint'));
      } else if (shownGroups.length === 0) {
        scoreBody = h('div', { className: 'hta-empty' }, T('label.noScores'));
      } else {
        scoreBody = h('div', null, shownGroups.map(groupBlock));
      }

      const scoreCard = h(Card, {
        title: T('label.scores'),
        sub: pickedTerm === null
          ? `${stats.count} 门 · ${T('label.scoreTermCount').replace('{n}', String(termOptions.length))}`
          : `${shownCount} 门`,
        actions: h('button', {
          type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
          onClick: () => onEdit({ kind: 'score', score: null }),
        }, '+ ' + T('label.addScore')),
      },
        gpaBlock === null ? null : h('div', { style: { marginBottom: 12 } }, gpaBlock),
        termBar,
        scoreBody);

      const curriculumCard = h(CurriculumCard, {
        curriculum: state.curriculum ?? null,
        busy: curriculumBusy,
        message: curriculumMessage,
        onRefresh: refreshCurriculum,
      });

      return h('div', { className: 'hta-scroll' },
        h('div', { className: 'hta-grid hta-col-2' },
          h('div', { className: 'hta-grid', style: { gap: 14 } }, examCard),
          h('div', { className: 'hta-grid', style: { gap: 14 } }, scoreCard)),
        h('div', { style: { marginTop: 14 } }, curriculumCard));
    }

    /* -------------------------------------------------------------- 计划 */

    const PLAN_FILTERS = [
      ['all', 'label.newsAll'],
      ['today', 'tab.today'],
      ['todo', 'label.todo'],
      ['done', 'label.done'],
      ['overdue', 'label.planOverdue'],
    ];

    /**
     * 一条计划是否「已截止但未完成」。
     *
     * 宿主侧的 `isPlanOverdue` 用同一套规则；页面自己算一遍是为了让筛选、
     * 标注与排序不必每行都问一次服务端。两处必须一致 —— 都以 `date < today`
     * 且 `status !== 'done'` 且 `scope === 'daily'` 为准。
     */
    function planOverdue(plan, today) {
      if (plan.status === 'done') return false;
      if (plan.scope === 'weekly') return false;
      const date = String(plan.date ?? '').slice(0, 10);
      return date !== '' && date < today;
    }

    function PlansPage({ snapshot, onEdit }) {
      const state = snapshot.state;
      const goals = snapshot.today.goalProgress;
      const [filter, setFilter] = useState('all');
      const today = snapshot.today.now;
      const todayDow = snapshot.today.weekday - 1;

      const matches = useCallback((plan) => {
        if (filter === 'today') {
          // 今日筛选与今日清单一致：逾期未完成的不算今天的事。
          if (planOverdue(plan, today)) return false;
          return plan.scope === 'daily' ? plan.date === today : plan.weekday === todayDow;
        }
        if (filter === 'overdue') return planOverdue(plan, today);
        if (filter === 'todo') return plan.status === 'todo';
        if (filter === 'done') return plan.status === 'done';
        return true;
      }, [filter, today, todayDow]);

      const grouped = useMemo(() => {
        const map = new Map();
        for (const plan of state.plans) {
          if (!matches(plan)) continue;
          const key = plan.scope === 'weekly' ? `${T('label.scopeWeekly')} ${WEEKDAYS[plan.weekday] ?? ''}` : plan.date;
          if (!map.has(key)) map.set(key, []);
          map.get(key).push(plan);
        }
        for (const rows of map.values()) {
          rows.sort((a, b) => (a.start || '99:99').localeCompare(b.start || '99:99'));
        }
        return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
      }, [state.plans, matches]);

      const doneAll = state.plans.filter((plan) => plan.status === 'done').length;
      const toggle = (id) => { hita.mutate('/plan/toggle', { id }).catch(() => { }); };
      const remove = (id) => { hita.mutate('/plan/delete', { id }).catch(() => { }); };
      /**
       * 目标完成 / 重新打开：走轻量接口，不打开编辑弹窗。
       *
       * `/goal/status` 只改 status 一个字段，其余（标题、周期、截止、
       * 关键结果）原样保留 —— 所以点一下不会误伤别的设置。
       */
      const onGoalToggle = (id) => { hita.mutate('/goal/status', { id }).catch(() => { }); };

      const planList = grouped.length === 0
        ? h(Empty, null, T('label.empty'))
        : h('div', null, grouped.map(([key, rows]) => h('div', { key },
          h('div', { className: 'hta-ws-head' }, key),
          rows.map((plan) => h('div', { key: plan.id, style: { display: 'flex', gap: 4, alignItems: 'flex-start' } },
            h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
              h(PlanRow, {
                plan,
                onToggle: toggle,
                onEdit: (target) => onEdit({ kind: 'plan', plan: target }),
                overdue: planOverdue(plan, today),
              })),
            h('button', {
              type: 'button', className: 'hta-btn', 'data-variant': 'ghost', 'data-size': 'sm',
              style: { marginTop: 8 },
              onClick: () => remove(plan.id),
              title: T('btn.delete'),
            }, '×'))))));

      const overdueAll = state.plans.filter((plan) => planOverdue(plan, today)).length;

      const planCard = h(Card, {
        title: T('label.todayPlan'),
        sub: [
          T('label.planDone').replace('{done}', String(doneAll)).replace('{total}', String(state.plans.length)),
          overdueAll === 0 ? null : T('label.planOverdueCount').replace('{n}', String(overdueAll)),
        ].filter(Boolean).join(' · '),
        actions: h('div', { style: { display: 'flex', gap: 6 } },
          h('select', {
            className: 'hta-select',
            style: { width: 'auto', padding: '3px 6px', fontSize: 11 },
            value: filter,
            onChange: (event) => setFilter(event.target.value),
          }, PLAN_FILTERS.map(([value, key]) => h('option', { key: value, value }, T(key)))),
          h('button', {
            type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
            onClick: () => onEdit({ kind: 'plan', plan: null }),
          }, '+ ' + T('btn.add'))),
      }, planList);

      const krProgress = (goal) => (goal.keyResults.length === 0
        ? Number(goal.progress) || 0
        : Math.round((goal.keyResults.filter((kr) => kr.done).length / goal.keyResults.length) * 100));

      const goalList = state.goals.length === 0
        ? h(Empty, null, T('label.empty'))
        : h('div', null, state.goals.map((goal) => {
          const isDone = goal.status === 'done';
          return h('div', {
          key: goal.id,
          className: 'hta-goal',
          'data-done': isDone ? '1' : '0',
        },
          h('div', { className: 'hta-goal-head' },
            h('span', { className: 'hta-goal-title' }, goal.title),
            h('span', { className: 'hta-tag' },
              T(HORIZONS.find(([id]) => id === goal.horizon)?.[1] ?? 'label.horizon.month')),
            goal.due ? h('span', { className: 'hta-tag' }, goal.due) : null,
            /**
             * 完成按钮就放在这里，不进编辑弹窗。
             *
             * 「把这个目标标成完成」是目标页最高频的动作，之前只能
             * 点「编辑」进弹窗改状态下拉框再保存 —— 为了打个勾要开整份表单，
             * 还容易顺手改坏别的字段。用户明确要求给页面上一个完成选项。
             */
            h('button', {
              type: 'button', className: 'hta-btn', 'data-variant': isDone ? 'ghost' : 'primary', 'data-size': 'sm',
              style: { marginLeft: 'auto' },
              title: isDone ? T('label.reopenGoal') : T('label.markGoalDone'),
              onClick: () => onGoalToggle(goal.id),
            }, isDone ? T('label.reopenGoal') : T('label.markGoalDone')),
            h('button', {
              type: 'button', className: 'hta-btn', 'data-variant': 'ghost', 'data-size': 'sm',
              onClick: () => onEdit({ kind: 'goal', goal }),
            }, T('btn.edit'))),
          goal.detail ? h('div', { className: 'hta-row-meta', style: { marginBottom: 6 } }, goal.detail) : null,
          h(Progress, { value: krProgress(goal) }),
          goal.keyResults.length === 0
            ? null
            : h('div', { style: { marginTop: 7 } },
              goal.keyResults.map((kr) => h('div', {
                key: kr.id,
                className: 'hta-kr',
                'data-done': kr.done ? '1' : '0',
              },
                h('span', { style: { opacity: .6 } }, kr.done ? '✓' : '○'),
                h('span', null, kr.title)))));
        }));

      const goalCard = h(Card, {
        title: T('label.goals'),
        sub: `${goals.active} ${T('label.activeGoals')} · ${goals.done} ${T('label.doneGoals')}`,
        actions: h('button', {
          type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
          onClick: () => onEdit({ kind: 'goal', goal: null }),
        }, '+ ' + T('btn.add')),
      }, goalList);

      const examCard = h(Card, { title: T('label.exams') },
        snapshot.today.examCountdown.length === 0
          ? h(Empty, null, T('label.noExam'))
          : h('div', null, snapshot.today.examCountdown.map((exam) => h('div', {
            key: exam.id,
            style: { padding: '7px 0', borderTop: '1px solid var(--dsw-alias-border-l1)' },
          },
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline' } },
              h('span', { style: { flex: '1 1 auto', fontSize: 12.5 } }, `${exam.name} ${exam.type}`),
              h(Chip, { tone: exam.daysLeft <= 3 ? 'warn' : undefined },
                exam.daysLeft === 0
                  ? T('label.examToday')
                  : T('label.examDays').replace('{n}', String(exam.daysLeft)))),
            h('div', { className: 'hta-row-meta' }, `${exam.time} ${exam.room}`)))));

      return h('div', { className: 'hta-scroll' },
        h('div', { className: 'hta-grid hta-col-2' },
          h('div', { className: 'hta-grid', style: { gap: 14 } }, planCard),
          h('div', { className: 'hta-grid', style: { gap: 14 } }, goalCard, examCard)));
    }

    /* -------------------------------------------------------------- 资讯 */

    function NewsPage({ snapshot, busy, onRefresh }) {
      const news = snapshot.state.news ?? { items: [], groups: [], fetchedAt: '', error: '' };
      const [group, setGroup] = useState('all');
      const [keyword, setKeyword] = useState('');

      const groups = news.groups ?? [];
      const rows = useMemo(() => {
        let items = news.items ?? [];
        if (group !== 'all') items = items.filter((item) => item.category === group);
        if (keyword.trim() !== '') items = items.filter((item) => `${item.title}${item.dept}`.includes(keyword.trim()));
        return items;
      }, [news.items, group, keyword]);

      const tagLabel = (category) => {
        const map = {
          notice: T('label.tagNotice'), news: T('label.tagNews'),
          top: T('label.tagTop'), general: T('label.tagGeneral'),
          media: T('label.tagMedia'), topic: T('label.tagTopic'),
        };
        return map[category] ?? category;
      };

      return h('div', { className: 'hta-scroll' },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' } },
          h('div', { className: 'hta-tabs' },
            h('button', {
              type: 'button', className: 'hta-tab', 'data-on': group === 'all' ? '1' : '0',
              onClick: () => setGroup('all'),
            }, `${T('label.newsAll')} (${(news.items ?? []).length})`),
            groups.map((item) => h('button', {
              key: item.id, type: 'button', className: 'hta-tab',
              'data-on': group === item.id ? '1' : '0',
              onClick: () => setGroup(item.id),
            }, `${item.label} (${item.count})`))),
          h('input', {
            className: 'hta-input', style: { width: 190 }, placeholder: T('label.filter'),
            value: keyword, onChange: (event) => setKeyword(event.target.value),
          }),
          h('div', { style: { flex: '1 1 auto' } }),
          h('span', { className: 'hta-muted', style: { fontSize: 11 } },
            T('label.newsStale').replace('{time}', fmtStamp(news.fetchedAt))),
          h('button', {
            type: 'button', className: 'hta-btn', 'data-size': 'sm', disabled: busy,
            onClick: onRefresh,
          }, busy ? T('label.loading') : T('label.newsRefresh'))),

        news.error ? h('div', { className: 'hta-empty', style: { color: 'var(--dsw-alias-state-warn-primary)', textAlign: 'left' } }, news.error) : null,

        rows.length === 0
          ? h(Empty, null, T('label.newsEmpty'))
          : groups.filter((item) => group === 'all' || item.id === group).map((item) => {
            const list = rows.filter((row) => row.category === item.id);
            if (list.length === 0) return null;
            return h('section', { key: item.id, className: 'hta-card', style: { marginBottom: 12 } },
              h('div', { className: 'hta-news-group-head' },
                h('span', { className: 'hta-card-title' }, item.label),
                h('span', { className: 'hta-tag' }, tagLabel(item.id)),
                h('span', { className: 'hta-card-sub', style: { marginLeft: 'auto' } }, `${list.length}`)),
              list.map((row) => h('div', { key: row.id, className: 'hta-news-item' },
                h('span', { className: 'hta-news-time' }, row.when || '—'),
                h('div', { className: 'hta-news-body' },
                  h('a', {
                    className: 'hta-news-title', href: row.url, target: '_blank', rel: 'noreferrer noopener',
                    title: row.title,
                  }, row.title),
                  h('div', { className: 'hta-news-meta' },
                    row.dept ? h('span', null, row.dept) : null,
                    h('span', { className: 'hta-tag' }, tagLabel(row.category)))))));
          }));
    }

    /* ------------------------------------------------------------ 智能体 */

    function AgentPage({ useSessions, useWorkspaces, onOpenSession, onNewSession }) {
      const sessions = useSessions((state) => state);
      const workspaces = useWorkspaces((state) => state);

      /**
       * 工作区 → 会话。
       *
       * `workspace.sessionIds` 只包含**被显式归到该工作区**的会话；侧栏里
       * 没归组的会话落在 `Ungrouped` 里，它们同样该出现在这一页 ——
       * 用户看到侧栏有会话、智能体页却说「没有工作区/会话」，只会以为坏了。
       *
       * 因此这里合并两个来源：工作区自己的成员 + 所有 `workspaceId` 不属于
       * 任何已知工作区的会话（作为「未分组」一行）。顺序稳定：工作区按
       * `workspaces.items` 的顺序，未分组排最后。
       */
      const rows = useMemo(() => {
        const list = workspaces?.items ?? [];
        const known = new Set(list.map((workspace) => String(workspace.workspaceId)));
        const all = Object.values(sessions.byId ?? {});
        const visible = all.filter((row) => row !== undefined && row !== null && row.origin !== 'subagent');

        const grouped = list.map((workspace) => {
          const members = (workspace.sessionIds ?? [])
            .map((id) => sessions.byId[id])
            .filter((row) => row !== undefined && row !== null && row.origin !== 'subagent');
          return { key: String(workspace.workspaceId), title: workspace.title || workspace.path, workspace, members };
        });

        const orphans = visible.filter((row) => !known.has(String(row.workspaceId ?? '')));
        if (orphans.length > 0) {
          grouped.push({
            key: '__ungrouped__',
            title: T('label.ungrouped'),
            workspace: null,
            members: orphans.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))),
          });
        }
        return grouped;
      }, [workspaces, sessions]);

      return h('div', { className: 'hta-scroll' },
        h(Card, {
          title: T('tab.agent'),
          sub: T('label.agentHint'),
          actions: h('button', {
            type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
            onClick: onNewSession,
          }, '+ ' + T('btn.newAgent')),
        },
          rows.length === 0
            ? h(Empty, null, T('label.noAgent'))
            : rows.map(({ key, title, members }) => h('div', { key },
              h('div', { className: 'hta-ws-head' },
                `${title} · ${members.length === 0 ? T('label.noSession') : T('label.sessions').replace('{n}', String(members.length))}`),
              members.length === 0
                ? null
                : members.map((row) => h('button', {
                  key: row.id, type: 'button', className: 'hta-agent-row',
                  // 跳转必须带上 sessionId：uiWorkspace.openSession(target)
                  // 的参数是会话 id（或子智能体地址），不是「打开面板」。
                  onClick: () => onOpenSession(row.id),
                },
                  h('span', { className: 'hta-agent-dot', 'data-running': row.running ? '1' : '0' }),
                  h('span', { style: { flex: '1 1 auto', minWidth: 0 } },
                    h('div', { className: 'hta-agent-title' }, row.displayTitle || row.id),
                    h('div', { className: 'hta-agent-meta' },
                      [row.running ? T('label.running') : null, row.cwd, fmtStamp(new Date(row.updatedAt).toISOString())]
                        .filter(Boolean).join(' · ')))))))));
    }

    /* ------------------------------------------------------------ 编辑器 */

    function CourseEditor({ draft, state, onClose, onSaved }) {
      const prev = draft.course;
      const [form, setForm] = useState(() => ({
        id: prev?.id ?? '',
        name: prev?.name ?? '',
        teacher: prev?.teacher ?? '',
        classroom: prev?.classroom ?? '',
        dayOfWeek: prev?.dayOfWeek ?? draft.dayOfWeek ?? 1,
        beginSection: prev?.beginSection ?? draft.beginSection ?? 1,
        sectionCount: prev?.sectionCount ?? 2,
        weeks: prev?.weeks ?? Array.from({ length: 16 }, (_, i) => i + 1),
        color: prev?.color ?? PALETTE[0],
        note: prev?.note ?? '',
      }));
      const [weeksText, setWeeksText] = useState(() => prev ? compactWeeks(prev.weeks) : '1-16');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');

      /**
       * 节次的两种录法。
       *
       * - `section`：按「第 x–y 节」选。课表网格是按节排的，这是常规做法。
       * - `custom`：直接填起止时刻。有些课（实验、讲座、跨节连上）教务给的
       *   就是具体时间而不是节次，硬套节次会画错位置。
       *
       * 初始值按课程数据猜：原来有自定义时间且与节次表对不上 → 用 custom。
       */
      const [timeMode, setTimeMode] = useState(() => {
        if (prev === undefined || prev === null) return 'section';
        const hasCustom = String(prev.startTime ?? '') !== '' && String(prev.endTime ?? '') !== '';
        if (!hasCustom) return 'section';
        // 与节次表完全一致说明只是从节次推出来的，仍按 section 处理。
        const fromSection = SECTION_TIMES[Math.max(0, (prev.beginSection ?? 1) - 1)] ?? [];
        return (prev.startTime === fromSection[0] && prev.endTime === fromSection[1]) ? 'section' : 'custom';
      });
      /** 自定义时间的起止时刻，与 form.startTime/endTime 同步。 */
      const [clock, setClock] = useState(() => ({
        start: prev?.startTime ?? (SECTION_TIMES[0]?.[0] ?? '08:00'),
        end: prev?.endTime ?? (SECTION_TIMES[0]?.[1] ?? '08:50'),
      }));

      const set = (key) => (event) => setForm((value) => ({ ...value, [key]: event.target.value }));

      /** 切到自定义时间时，用当前节次推出起止时刻当默认值。 */
      const switchMode = (mode) => {
        setTimeMode(mode);
        if (mode === 'custom') {
          const fromSection = SECTION_TIMES[Math.max(0, Number(form.beginSection) - 1)] ?? [];
          setClock((value) => ({
            start: value.start || fromSection[0] || '08:00',
            end: value.end || fromSection[1] || '08:50',
          }));
        }
      };

      async function save() {
        setBusy(true);
        setError('');
        try {
          /**
           * 两种模式写回的字段不同：
           * - section：只给 beginSection/sectionCount，startTime/endTime 清空，
           *   由后端按节次表推时间（避免两处说法不一致）。
           * - custom：给 startTime/endTime，同时把 beginSection 按开始时刻反推，
           *   这样课表网格仍能画在正确位置。
           */
          const payload = {
            ...form,
            dayOfWeek: Number(form.dayOfWeek),
            beginSection: Number(form.beginSection),
            sectionCount: Number(form.sectionCount),
            weeksText,
            weeks: undefined,
          };
          if (timeMode === 'custom') {
            payload.startTime = clock.start;
            payload.endTime = clock.end;
            payload.beginSection = sectionOfClock(clock.start);
            const fromSection = SECTION_TIMES[Math.max(0, payload.beginSection - 1)] ?? [];
            const startIdx = SECTION_TIMES.findIndex((row) => row[0] === clock.start);
            const endIdx = SECTION_TIMES.findIndex((row) => row[1] === clock.end);
            payload.sectionCount = (startIdx >= 0 && endIdx >= startIdx)
              ? endIdx - startIdx + 1
              : (Number(form.sectionCount) || 1);
            void fromSection;
          } else {
            payload.startTime = '';
            payload.endTime = '';
          }
          await hita.mutate('/course', payload);
          onSaved();
          onClose();
        } catch (problem) {
          setError(String(problem?.message ?? problem));
        } finally {
          setBusy(false);
        }
      }

      async function remove() {
        if (!prev) return;
        setBusy(true);
        try {
          await hita.mutate('/course/delete', { id: prev.id });
          onSaved();
          onClose();
        } catch (problem) {
          setError(String(problem?.message ?? problem));
        } finally {
          setBusy(false);
        }
      }

      return h(Modal, {
        title: prev ? T('label.editCourse') : T('label.newCourse'),
        onClose,
        footer: [
          prev ? h('button', {
            key: 'del', type: 'button', className: 'hta-btn', 'data-variant': 'danger',
            onClick: remove, disabled: busy,
          }, T('btn.delete')) : null,
          h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
          h('button', { key: 'c', type: 'button', className: 'hta-btn', onClick: onClose }, T('btn.cancel')),
          h('button', {
            key: 's', type: 'button', className: 'hta-btn', 'data-variant': 'primary',
            onClick: save, disabled: busy,
          }, T('btn.save')),
        ],
      },
        h('div', { className: 'hta-form' },
          error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, error) : null,
          h(Field, { label: T('label.courseName') },
            h('input', { className: 'hta-input', value: form.name, onChange: set('name'), placeholder: '高等数学' })),
          h('div', { className: 'hta-field-row' },
            h(Field, { label: T('label.teacher') },
              h('input', { className: 'hta-input', value: form.teacher, onChange: set('teacher') })),
            h(Field, { label: T('label.classroom') },
              h('input', { className: 'hta-input', value: form.classroom, onChange: set('classroom') }))),
          h('div', { className: 'hta-field-row' },
            h(Field, { label: T('label.dayOfWeek') },
              h('select', { className: 'hta-select', value: form.dayOfWeek, onChange: set('dayOfWeek') },
                WEEKDAYS.map((label, index) => h('option', { key: label, value: index + 1 }, label)))),
            // 节次：两种录法二选一。用分段按钮切换，比下拉更直观。
            h(Field, { label: T('label.section') },
              h('div', { className: 'hta-tabs', style: { marginBottom: 6 } },
                [['section', T('label.timeModeSection')], ['custom', T('label.timeModeCustom')]]
                  .map(([id, label]) => h('button', {
                    key: id, type: 'button', className: 'hta-tab',
                    'data-on': timeMode === id ? '1' : '0',
                    onClick: () => switchMode(id),
                  }, label))),
              timeMode === 'section'
                ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                  h('span', { style: { fontSize: 12, opacity: .7 } }, T('label.sectionFrom')),
                  h('select', { className: 'hta-select', value: form.beginSection, onChange: set('beginSection') },
                    Array.from({ length: 12 }, (_, i) => h('option', { key: i + 1, value: i + 1 }, `${i + 1}`))),
                  h('span', { style: { fontSize: 12, opacity: .7 } }, T('label.sectionTo')),
                  h('select', {
                    className: 'hta-select',
                    // 结束节 = 起始节 + 节数 - 1；改结束节就反推节数，比「×N」直观。
                    value: Math.min(12, Number(form.beginSection) + Number(form.sectionCount) - 1),
                    onChange: (event) => setForm((value) => ({
                      ...value,
                      sectionCount: Math.max(1, Number(event.target.value) - Number(value.beginSection) + 1),
                    })),
                  }, Array.from({ length: 12 }, (_, i) => i + 1)
                    .filter((n) => n >= Number(form.beginSection))
                    .map((n) => h('option', { key: n, value: n }, `${n}`))))
                : h('div', null,
                  h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                    h('input', {
                      className: 'hta-input', type: 'time', value: clock.start,
                      onChange: (event) => setClock((value) => ({ ...value, start: event.target.value })),
                    }),
                    h('span', { style: { fontSize: 12, opacity: .7 } }, '–'),
                    h('input', {
                      className: 'hta-input', type: 'time', value: clock.end,
                      onChange: (event) => setClock((value) => ({ ...value, end: event.target.value })),
                    })),
                  // 自定义时间也要能落进网格，所以实时告诉他会被画到第几节。
                  h('div', { className: 'hta-import-sub', style: { marginTop: 4 } },
                    T('label.timeModeHint').replace('{section}', `第 ${sectionOfClock(clock.start)} 节`))))),
          h(Field, { label: `${T('label.weeks')}（${T('label.weeksHint')}）` },
            h('input', {
              className: 'hta-input', value: weeksText,
              onChange: (event) => {
                setWeeksText(event.target.value);
                setForm((value) => ({ ...value, weeks: [] }));
              },
            }),
            h('div', { className: 'hta-weekpicker', style: { marginTop: 6 } },
              Array.from({ length: Math.min(24, state.term.totalWeeks) }, (_, i) => i + 1).map((week) => {
                const on = parseWeeks(weeksText).includes(week);
                return h('button', {
                  key: week, type: 'button', className: 'hta-week-toggle', 'data-on': on ? '1' : '0',
                  onClick: () => {
                    const current = new Set(parseWeeks(weeksText));
                    if (current.has(week)) current.delete(week); else current.add(week);
                    setWeeksText(compactWeeks([...current]));
                    setForm((value) => ({ ...value, weeks: [] }));
                  },
                }, String(week));
              }))),
          h(Field, { label: T('label.color') },
            h('div', { className: 'hta-swatches' },
              PALETTE.map((color) => h('button', {
                key: color, type: 'button', className: 'hta-swatch',
                style: { background: color }, 'data-on': form.color === color ? '1' : '0',
                'aria-label': color,
                onClick: () => setForm((value) => ({ ...value, color })),
              })))),
          h(Field, { label: T('label.note') },
            h('textarea', { className: 'hta-textarea', value: form.note, onChange: set('note') }))));
    }

    /* ---------------------------------------------------------- 导入状态栏 */

    /**
     * 「导入状态」栏：教务登录状态 + 数据来源 + 上次导入时间 + 快照数量。
     *
     * 替换掉原来的「数据位置」卡片 —— 那个只在调试时有用，而登录状态是每天
     * 都要看一眼的东西（会话失效意味着导入会失败，得先去 HITA 重新登录）。
     * 落盘路径没有丢：卡片标题右边仍然带着命中规则，展开「检测依据」能看到文件。
     */
    function ImportStatus({ login, info, snapshots, onProbe, probing, onPreviewReady }) {
      const [open, setOpen] = useState(false);
      // 可观测登录：自己轮询 /login/progress，用户能看着它一步步走。
      const [run, setRun] = useState(null);
      const [runBusy, setRunBusy] = useState(false);
      /** 确认导入后的结果，用来显示一条成功提示。 */
      const [confirmedMsg, setConfirmedMsg] = useState('');

      useEffect(() => {
        let alive = true;
        let timer = null;
        const tick = () => {
          api('/login/progress')
            .then((data) => {
              if (!alive) return;
              setRun(data);
              // 还在跑就继续轮询；结束了停一次，避免白刷。
              if (data?.active === true) timer = setTimeout(tick, 2000);
            })
            .catch(() => { /* 没有会话时接口也正常返回，忽略瞬时错误 */ });
        };
        tick();
        return () => { alive = false; if (timer !== null) clearTimeout(timer); };
      }, []);

      const startRun = () => {
        if (runBusy) return;
        setRunBusy(true);
        api('/login/start', { campus: login?.campus ?? 'benbu' })
          .then((data) => { setRun(data); })
          .catch(() => { })
          .finally(() => { setRunBusy(false); });
      };
      const nudge = () => {
        if (runBusy) return;
        setRunBusy(true);
        /**
         * `{}` 不能省：`api()` 不传 body 时发 GET，而 `/login/nudge` 是 POST-only，
         * GET 会 404。以前这里还 `.catch(() => {})` 把错误吞了，
         * 表现就是「点了推一把完全没反应」。
         */
        api('/login/nudge', {})
          .then(() => api('/login/progress'))
          .then((data) => { setRun(data); })
          .catch(() => { })
          .finally(() => { setRunBusy(false); });
      };
      const cancelRun = () => {
        setRunBusy(true);
        // 同 nudge：`/login/cancel` 也是 POST-only。
        api('/login/cancel', {})
          .then(() => api('/login/progress'))
          .then((data) => { setRun(data); })
          .catch(() => { })
          .finally(() => { setRunBusy(false); });
      };

      const state = login?.state ?? 'unknown';
      const label = {
        'logged-in': T('label.loginLoggedIn'),
        expired: T('label.loginExpired'),
        stale: T('label.loginStale'),
        unknown: T('label.loginUnknown'),
      }[state] ?? T('label.loginUnknown');

      const evidence = login?.evidence ?? [];
      const snapRows = snapshots ?? [];

      // 登录进度面板：只在「有会话」或「刚结束」时出现。
      // 显示阶段、当前页面、最近事件，并给「推一把 / 取消」两个手动入口 ——
      // 登录卡住时用户能自己推，不用干等 5 分钟。
      const stageText = (probe) => {
        if (probe === null || probe === undefined) return T('label.stageUnknown');
        const map = {
          0: T('label.stageUnknown'),
          1: T('label.stageCas'),
          2: T('label.stagePortal'),
          3: T('label.stageRegistrarLogin'),
          4: T('label.stageRegistrar'),
        };
        return map[probe.stage] ?? T('label.stageUnknown');
      };

      /**
       * 读到数据后通知页面顶层弹确认窗。
       *
       * 这里只上报，不自己渲染 —— 渲染在 `HitaPage` 里做，
       * 这样弹窗不会随本组件卸载而消失。
       * 只在「从无到有」时叫一次，避免每次轮询都重置用户已关掉的弹窗。
       */
      const notified = useRef(false);
      useEffect(() => {
        if (run?.hasPreview === true && !notified.current) {
          notified.current = true;
          onPreviewReady?.();
        }
        if (run?.hasPreview !== true) notified.current = false;
      }, [run?.hasPreview]);

      const runPanel = (run !== null && (run.active === true || run.result !== null))
        ? h('div', { className: 'hta-import-detail', style: { marginTop: 8 } },
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('span', { className: 'hta-tag', 'data-state': run.active === true ? 'on' : 'off' },
              run.active === true ? T('label.loginRunning') : T('label.loginFinished')),
            h('span', { style: { fontSize: 12 } }, stageText(run.probe)),
            run.probe?.url
              ? h('code', { style: { fontSize: 11, opacity: .75, wordBreak: 'break-all' } },
                String(run.probe.url).slice(0, 90))
              : null),
          run.events !== undefined && run.events.length > 0
            ? h('ol', { style: { margin: '6px 0 0', paddingLeft: 18, fontSize: 11.5, opacity: .85 } },
              run.events.slice(-6).map((row, index) => h('li', { key: index },
                `${new Date(row.at).toLocaleTimeString()} · ${row.reason}${row.detail ? ` · ${String(row.detail).slice(0, 60)}` : ''}`)))
            : null,
          run.result !== null && run.result !== undefined && run.result.ok === false
            ? h('div', { style: { marginTop: 6, color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } },
              run.result.message ?? run.result.reason ?? '')
            : null,
          run.result !== null && run.result !== undefined && run.result.ok === true
            ? h('div', { style: { marginTop: 6, color: 'var(--dsw-alias-state-success-primary)', fontSize: 12 } },
              T('label.loginOk'))
            : null,
          h('div', { style: { display: 'flex', gap: 6, marginTop: 8 } },
            run.active === true
              ? h('button', {
                type: 'button', className: 'hta-btn', 'data-size': 'sm', disabled: runBusy, onClick: nudge,
                title: T('label.loginNudgeHint'),
                // stage 3（教务登录中 / 页面停在 loginCAS）时，这个按钮的实际动作
                // 是「直接去读课表」而不是「再等一下」—— 文案要说实话，
                // 否则用户以为点它只是重试等待，不会期待有数据出来。
              }, runBusy
                ? T('label.loading')
                : (run.probe?.stage === 3 ? T('label.readTimetable') : T('label.loginNudge')))
              : h('button', {
                type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
                disabled: runBusy, onClick: startRun,
              }, runBusy ? T('label.loading') : T('label.loginStart')),
            run.active === true
              ? h('button', {
                type: 'button', className: 'hta-btn', 'data-size': 'sm', disabled: runBusy, onClick: cancelRun,
              }, T('label.cancel'))
              : null))
        : null;

      return h('div', null,
        h('div', { className: 'hta-import' },
          h('span', { className: 'hta-login-dot', 'data-state': state }),
          h('div', { className: 'hta-import-text' },
            h('div', null,
              label,
              // 「本地判断」和「联网确认」的可信度差很多，必须标出来，
              // 否则用户会以为灰点就是最终结论。
              login?.live
                ? h('span', { className: 'hta-tag', style: { marginLeft: 6 } }, T('label.loginLive'))
                : h('span', { className: 'hta-tag', style: { marginLeft: 6, opacity: .7 } }, T('label.loginLocal'))),
            h('div', { className: 'hta-import-sub' },
              login?.summary ?? '—',
              /**
               * 探测时间要写在界面上。
               *
               * 只显示「联网确认」四个字，用户没法判断这个结论是刚取的还是
               * 十分钟前的 —— 而会话是会过期的。带上时刻才对得上账。
               */
              login?.probedAt
                ? h('span', { style: { opacity: .6, marginLeft: 6 } },
                  `${T('label.probedAt')} ${String(login.probedAt).slice(11, 19)}`)
                : null)),
          h('div', { className: 'hta-import-actions' },
            h('button', {
              type: 'button', className: 'hta-btn', 'data-variant': 'ghost', 'data-size': 'sm',
              disabled: probing, onClick: onProbe,
              title: T('label.loginProbeHint'),
            }, probing ? T('label.loading') : T('label.loginProbe')),
            h('button', {
              type: 'button', className: 'hta-btn', 'data-variant': 'ghost', 'data-size': 'sm',
              onClick: () => setOpen((value) => !value),
            }, open ? T('label.hide') : T('label.detail')))),
        runPanel,
        open
          ? h('div', { className: 'hta-import-detail' },
            h('div', null, T('label.importEvidence')),
            evidence.length === 0
              ? h('div', null, '—')
              : h('ul', { style: { margin: '4px 0 0', paddingLeft: 16 } },
                evidence.map((line, index) => h('li', { key: index }, line))),
            h('div', { style: { marginTop: 6 } },
              h('code', null, info?.file ?? '—')),
            login?.checkedAt
              ? h('div', { style: { marginTop: 4 } },
                `${T('label.loginCheckedAt')}：${fmtStamp(login.checkedAt)}`)
              : null,
            snapRows.length > 0
              ? h('div', { style: { marginTop: 6 } },
                T('label.snapshotSummary')
                  .replace('{n}', String(snapRows.length))
                  .replace('{at}', fmtStamp(snapRows[0].at))
                  .replace('{label}', snapRows[0].label))
              : null)
          : null,
        // 确认导入后的一句话结果。
        confirmedMsg !== ''
          ? h('div', { className: 'hta-import-sub', style: { marginTop: 6, color: 'var(--dsw-alias-state-success-primary)' } }, confirmedMsg)
          : null);
      /**
       * 确认弹窗**不在这里**渲染。
       *
       * 它以前挂在这个组件里，结果导入对话框一关、或用户切页签，
       * 组件卸载就把弹窗一起带走了 —— 表现为「确认界面消失，必须切换页面
       * 才能显示」。现在由页面顶层的 `HitaPage` 统一渲染，见那边。
       */
    }

    /* -------------------------------------------------------------- 导入 */

    /** 教务导入 / 日历导入两个来源 + 回退入口，合成一个对话框。 */
    function ImportDialog({ onClose, onSaved, onPreviewReady }) {
      const [tab, setTab] = useState('jwts');
      const [rows, setRows] = useState(null);
      const [icsRows, setIcsRows] = useState(null);
      const [localRows, setLocalRows] = useState(null);
      const [snapRows, setSnapRows] = useState(null);
      const [manualPath, setManualPath] = useState('');
      const [localPath, setLocalPath] = useState('');
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      /** 当前登录阶段文案（来自宿主对页面的归类）。 */
      const [stage, setStage] = useState('');
      const fileInputRef = useRef(null);

      useEffect(() => {
        api('/imports').then((data) => setRows(data.rows ?? [])).catch((problem) => setError(String(problem?.message ?? problem)));
        api('/imports/ics').then((data) => setIcsRows(data.rows ?? [])).catch(() => setIcsRows([]));
        api('/imports/local').then((data) => setLocalRows(data.rows ?? [])).catch(() => setLocalRows([]));
        api('/snapshots').then((data) => setSnapRows(data.rows ?? [])).catch(() => setSnapRows([]));
      }, []);

      /**
       * 「登录并导入」的实际行为：**先试已有会话，不行才拉浏览器**。
       *
       * 用户的心智模型是「导入」，不是「登录」。既然上次登录的会话还在
       * 有效期内，就不该让他再登一次 —— 那一步对用户是纯负担。
       *
       * 所以顺序是：
       *   1. `/import/session` 用存着的会话直接读；
       *   2. 读到了 → 弹确认窗（和登录那条路一致）；
       *   3. 读不到（no-session / gateway-login / session-expired）→ 才开浏览器。
       *
       * 只有「浏览器都打不开」这类硬失败才报错，会话失效属于正常分支。
       */
      async function runJwts(campus) {
        setBusy(true);
        setError('');
        setStage('');
        try {
          // 第一段：先试会话。
          setStage(T('label.trySession'));
          const quick = await api('/import/session', { campus }).catch(() => null);

          if (quick !== null && quick.ok === true) {
            /**
             * 读到了：交给确认窗。用户点确认才真正写库。
             *
             * **先叫确认窗、再关自己**。顺序反了的话，对话框先卸载，
             * 中间这一帧没有任何组件持有「有结果待确认」这个事实，
             * 弹窗就不出现 —— 用户得切一下页面（重新挂载）才看到。
             */
            setBusy(false);
            setStage('');
            await hita.load();
            onPreviewReady?.();
            return;
          }

          /**
           * 会话不可用时该不该去拉浏览器？
           *
           * 分三类：
           * - **会话类**（`no-session` / `no-cookie` / `gateway-login` /
           *   `session-expired`）：登录确实没了，拉浏览器是对的。
           * - **网络类**（`network-error` / `http-error`）：连不上教务。
           *   会话可能还是好的，只是网络/VPN 此刻不通 —— 这时开浏览器
           *   也登不进去，只会白开一个窗口让用户手动关。
           *
           * 探测完全走网站直连：发一个 HTTP 请求看能不能通，
           * 不查网卡、不看 VPN 客户端进程。
           */
          /**
           * 会话属于别的校区（`campus-mismatch`）**不拉浏览器**：
           * 那会让用户在当前校区的入口上重登一次，登完还是读不出来。
           * 正确做法是把「该点哪一行」说清楚。
           */
          const SESSION_GONE = ['no-session', 'no-cookie', 'gateway-login', 'session-expired'];
          const needLogin = quick === null || SESSION_GONE.includes(quick.reason);

          if (!needLogin) {
            setError(quick.message || `读取失败：${quick.reason ?? '未知原因'}`);
            setBusy(false);
            return;
          }

          // 第二段：开浏览器登录。
          setStage(T('label.needLogin'));
          const started = await api('/login/start', { campus });
          if (started.ok === false) {
            setError(started.message || `打不开浏览器：${started.reason ?? '未知原因'}`);
            setBusy(false);
            return;
          }

          // 轮询到结束。阶段文案来自宿主对页面的归类，用户能看见走到哪一步。
          const deadline = Date.now() + 6 * 60 * 1000;
          let final = null;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            const progress = await api('/login/progress').catch(() => null);
            if (progress === null) continue;
            const probe = progress.probe;
            setStage(probe === null || probe === undefined ? '' : T(`label.stage${probe.stage === 4 ? 'Registrar' : probe.stage === 3 ? 'RegistrarLogin' : probe.stage === 2 ? 'Portal' : probe.stage === 1 ? 'Cas' : 'Unknown'}`));
            if (progress.done === true) { final = progress; break; }
          }

          if (final === null) {
            setError(T('label.loginTimeout'));
            setBusy(false);
            return;
          }
          if (final.result?.ok !== true) {
            setError(final.result?.message ?? `登录失败：${final.result?.reason ?? '未知原因'}`);
            setBusy(false);
            return;
          }

          // 登录成功：宿主已经把结果放进 pending。
          // 同样「先叫确认窗、再关自己」，避免中间出现没有弹窗的一帧。
          setBusy(false);
          setStage('');
          await hita.load();
          onPreviewReady?.();
        } catch (problem) {
          setError(String(problem?.message ?? problem));
          setBusy(false);
        }
      }

      /** 用已保存的会话直接抓，不重新登录。 */
      /**
       * 「用已保存的会话读取」—— 与 runJwts 的第一段是同一条路。
       *
       * 读到之后不直接写库：宿主的 `/import/session` 默认是 preview 模式，
       * 结果进 pending，由页面顶层的确认窗让用户过目。
       */
      async function runSession(campus) {
        setBusy(true);
        setError('');
        try {
          const result = await api('/import/session', { campus });
          if (result.ok === false) {
            setError(result.message || `读取失败：${result.reason ?? '未知原因'}`);
            setBusy(false);
            return;
          }
          await hita.load();
          setBusy(false);
          onPreviewReady?.();
        } catch (problem) {
          setError(String(problem?.message ?? problem));
          setBusy(false);
        }
      }

      async function runIcs(path) {
        const target = String(path ?? '').trim();
        if (target === '') { setError(T('label.icsPath')); return; }
        setBusy(true);
        setError('');
        try {
          const result = await api('/import/ics', { path: target });
          await hita.load();
          setBusy(false);
          onSaved(T('label.importDoneIcs')
            .replace('{courses}', String(result.imported?.courses ?? 0))
            .replace('{exams}', String(result.imported?.exams ?? 0)));
          onClose();
        } catch (problem) {
          setError(String(problem?.message ?? problem));
          setBusy(false);
        }
      }

      /** 浏览器里读文件 → base64；不用路径，页面和宿主不在同一台机器时也能导。 */
      function readAsBase64(file) {
        return new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error(T('label.importFileReadFailed')));
          reader.onload = () => {
            const text = String(reader.result ?? '');
            const comma = text.indexOf(',');
            resolve(comma < 0 ? '' : text.slice(comma + 1));
          };
          reader.readAsDataURL(file);
        });
      }

      async function runLocal(input) {
        setBusy(true);
        setError('');
        try {
          const result = await api('/import/file', input);
          await hita.load();
          setBusy(false);
          const skipped = Number(result.skipped ?? 0);
          onSaved((skipped > 0 ? T('label.importDoneFileSkipped') : T('label.importDoneFile'))
            .replace('{courses}', String(result.imported?.courses ?? 0))
            .replace('{skipped}', String(skipped)));
          onClose();
        } catch (problem) {
          setError(String(problem?.message ?? problem));
          setBusy(false);
        }
      }

      function runLocalPath(path) {
        const target = String(path ?? '').trim();
        if (target === '') { setError(T('label.importFilePath')); return; }
        void runLocal({ path: target });
      }

      async function onPickFile(event) {
        const file = event.target?.files?.[0];
        if (event.target !== undefined && event.target !== null) event.target.value = '';
        if (!file) return;
        setBusy(true);
        setError('');
        try {
          const data = await readAsBase64(file);
          if (data === '') throw new Error(T('label.importFileReadFailed'));
          await runLocal({ name: file.name, data });
        } catch (problem) {
          setError(String(problem?.message ?? problem));
          setBusy(false);
        }
      }

      async function restore(name) {
        setBusy(true);
        setError('');
        try {
          const result = await api('/snapshot/restore', { name });
          await hita.load();
          setBusy(false);
          onSaved(T('label.importRestored').replace('{at}', fmtStamp(result.at)));
          onClose();
        } catch (problem) {
          setError(String(problem?.message ?? problem));
          setBusy(false);
        }
      }

      const jwtsPanel = h('div', { className: 'hta-source' },
        h('div', { className: 'hta-source-head' },
          h('span', { className: 'hta-source-title' }, T('label.importJwts'))),
        h('div', { className: 'hta-source-desc' }, T('label.importJwtsDesc')),
        rows === null
          ? h(Empty, null, T('label.loading'))
          : rows.length === 0
            ? h(Empty, null, T('label.importNone'))
            /**
             * 每个校区一行。**四个校区都列**（宿主 listImports 返回全部），
             * 用户换了校区不必先去改学期设置 —— 直接在这里点对应那一行。
             *
             * 行首的圆点看的是**这个校区自己的**会话：会话文件只有一份，
             * 所以别的校区登录过、这里没有，就应该显示灰点，而不是骗人说有。
             */
            : rows.map((row) => h('div', { key: row.campus, style: { paddingTop: 4 } },
              h('div', { className: 'hta-source-row', style: { borderTop: 0 } },
                h('span', { className: 'hta-login-dot', 'data-state': row.hasSession ? 'logged-in' : 'unknown' }),
                h('span', { style: { flex: '0 0 auto', fontWeight: row.current ? 600 : 400 } },
                  row.label || row.campus),
                row.current
                  ? h('span', { className: 'hta-badge' }, T('label.campusCurrent'))
                  : null,
                h('span', { className: 'hta-source-path' },
                  row.hasSession
                    ? T('label.sessionSaved')
                      .replace('{n}', String(row.cookieCount))
                      .replace('{at}', fmtStamp(row.sessionSavedAt))
                    : (row.otherSessionCampus !== ''
                      ? T('label.sessionOtherCampus').replace('{campus}', row.otherSessionCampus)
                      : T('label.noSession'))),
                row.hasSession
                  ? h('button', {
                    type: 'button', className: 'hta-btn', 'data-size': 'sm',
                    disabled: busy, onClick: () => runSession(row.campus),
                  }, T('label.importUseSession'))
                  : null),
              h('div', { className: 'hta-source-row' },
                h('span', { style: { flex: '1 1 auto', fontSize: 11, color: 'var(--dsw-alias-label-secondary)' } },
                  row.browser === '' ? T('label.noBrowser') : T('label.loginFlowHint')),
                h('button', {
                  type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
                  disabled: busy || row.browser === '',
                  onClick: () => runJwts(row.campus),
                }, busy ? T('label.loading') : T('label.loginAndImport'))),
              // 登录入口：不同校区的入口差异很大（本部网关门户 / 深圳 aTrust / 威海 WebVPN），
              // 直接显示出来，用户能一眼看出点下去会打开哪一页。
              h('div', { className: 'hta-import-sub', style: { marginTop: 2 } }, row.loginUrl))),
        // 登录流程要用户手动操作，可能等好几分钟；说清楚现在在等什么。
        busy
          ? h('div', { className: 'hta-import-sub', style: { marginTop: 8 } },
            stage !== '' ? `${stage} · ${T('label.waitingLogin')}` : T('label.waitingLogin'))
          : null);

      const icsPanel = h('div', { className: 'hta-source' },
        h('div', { className: 'hta-source-head' },
          h('span', { className: 'hta-source-title' }, T('label.importIcs'))),
        h('div', { className: 'hta-source-desc' }, T('label.importIcsDesc')),
        icsRows === null
          ? h(Empty, null, T('label.loading'))
          : icsRows.length === 0
            ? h(Empty, null, T('label.noIcs'))
            : icsRows.map((row) => h('div', { key: row.path, className: 'hta-source-row' },
              h('span', { style: { flex: '0 0 auto' } }, row.where),
              h('span', { className: 'hta-source-path' }, row.path),
              h('span', { className: 'hta-snap-counts' }, `${Math.round(row.size / 1024)} KB`),
              h('button', {
                type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
                disabled: busy, onClick: () => runIcs(row.path),
              }, T('label.import')))),
        h('div', { style: { display: 'flex', gap: 6, marginTop: 8 } },
          h('input', {
            className: 'hta-input', value: manualPath,
            placeholder: T('label.icsPath'),
            onChange: (event) => setManualPath(event.target.value),
          }),
          h('button', {
            type: 'button', className: 'hta-btn', disabled: busy,
            onClick: () => runIcs(manualPath),
          }, T('label.import'))));

      const templateExample = [
        ['第1,2节', '高等数学\n张老师[1-16]周正心101', '—', '—'],
        ['第3,4节', '—', '—', '大学物理\n李老师[1-9]周致知201'],
        ['第5,6节', '—', '程序设计\n王老师[2-8]周计算中心302', '—'],
      ];
      const filePanel = h('div', { className: 'hta-source' },
        h('div', { className: 'hta-source-head' },
          h('span', { className: 'hta-source-title' }, T('label.importFile'))),
        h('div', { className: 'hta-source-desc' }, T('label.importFileDesc')),
        h('div', { className: 'hta-template' },
          h('div', { className: 'hta-template-title' }, T('label.importFileTemplate')),
          h('div', { className: 'hta-source-desc', style: { marginBottom: 6 } }, T('label.importFileTemplateDesc')),
          h('div', { className: 'hta-import-sub', style: { marginBottom: 4 } }, T('label.importFileExample')),
          h('table', { className: 'hta-template-grid' },
            h('thead', null,
              h('tr', null, ['节次', '星期一', '星期二', '星期三'].map((label) => h('th', { key: label }, label)))),
            h('tbody', null, templateExample.map((row, rowIndex) => h('tr', { key: rowIndex },
              row.map((cell, cellIndex) => h('td', { key: cellIndex }, cell)))))),
          h('div', { className: 'hta-file-actions' },
            [['xls', 'label.templateXls'], ['xlsx', 'label.templateXlsx'], ['csv', 'label.templateCsv'], ['txt', 'label.templateTxt']]
              .map(([format, labelKey]) => h('a', {
                key: format, className: 'hta-btn', 'data-size': 'sm',
                href: `${API}/import/template?format=${format}`,
                download: `hita-timetable-template.${format}`,
              }, T(labelKey))))),
        localRows === null
          ? h(Empty, null, T('label.importFileScanning'))
          : localRows.length === 0
            ? h(Empty, null, T('label.noLocalFiles'))
            : h('div', null,
              h('div', { className: 'hta-import-sub', style: { marginBottom: 2 } }, T('label.importFileFound')),
              localRows.map((row) => h('div', { key: row.path, className: 'hta-source-row' },
                h('span', { className: 'hta-badge' }, `.${row.ext}`),
                h('span', { className: 'hta-source-path' }, row.path),
                h('span', { className: 'hta-snap-counts' }, `${Math.round(row.size / 1024)} KB`),
                h('button', {
                  type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
                  disabled: busy, onClick: () => runLocal({ path: row.path }),
                }, T('label.import'))))),
        h('div', { style: { display: 'flex', gap: 6, marginTop: 8 } },
          h('input', {
            ref: fileInputRef, className: 'hta-file-input', type: 'file',
            accept: '.xls,.xlsx,.csv,.txt', onChange: onPickFile,
          }),
          h('button', {
            type: 'button', className: 'hta-btn', 'data-variant': 'primary', disabled: busy,
            onClick: () => fileInputRef.current?.click(),
          }, T('label.importFilePick')),
          h('input', {
            className: 'hta-input', value: localPath,
            placeholder: T('label.importFilePath'),
            onChange: (event) => setLocalPath(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') runLocalPath(localPath); },
          }),
          h('button', {
            type: 'button', className: 'hta-btn', disabled: busy,
            onClick: () => runLocalPath(localPath),
          }, T('label.import'))));

      const snapPanel = h('div', { className: 'hta-source' },
        h('div', { className: 'hta-source-head' },
          h('span', { className: 'hta-source-title' }, T('label.importRollbackTitle'))),
        h('div', { className: 'hta-source-desc' }, T('label.importRollbackDesc')),
        snapRows === null
          ? h(Empty, null, T('label.loading'))
          : snapRows.length === 0
            ? h(Empty, null, T('label.noSnapshots'))
            : snapRows.map((row) => h('div', { key: row.name, className: 'hta-snap-row' },
              h('span', { className: 'hta-snap-at' }, fmtStamp(row.at)),
              h('span', { className: 'hta-snap-label' }, row.label || row.kind),
              h('span', { className: 'hta-snap-counts' },
                T('label.importCounts')
                  .replace('{courses}', String(row.counts?.courses ?? 0))
                  .replace('{exams}', String(row.counts?.exams ?? 0))),
              h('button', {
                type: 'button', className: 'hta-btn', 'data-size': 'sm',
                disabled: busy, onClick: () => restore(row.name),
              }, T('label.importRollback')))));

      const panel = tab === 'jwts'
        ? jwtsPanel
        : (tab === 'file' ? filePanel : (tab === 'ics' ? icsPanel : snapPanel));

      return h(Modal, {
        title: T('label.importTitle'),
        onClose,
        footer: h('button', { type: 'button', className: 'hta-btn', onClick: onClose }, T('btn.cancel')),
      },
        h('div', { className: 'hta-form' },
          error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, error) : null,
          h('div', { className: 'hta-tabs', style: { marginBottom: 10 } },
            [['jwts', T('label.importJwts')], ['file', T('label.importFile')], ['ics', T('label.importIcs')], ['rollback', T('label.importRollback')]]
              .map(([id, label]) => h('button', {
                key: id, type: 'button', className: 'hta-tab',
                'data-on': tab === id ? '1' : '0',
                onClick: () => setTab(id),
              }, label))),
          panel));
    }

    /**
     * 课表管理：多份课表共存时的新增 / 改名 / 删除 / 切换。
     *
     * 为什么要多份：一个人可能同时需要本学期的课表、上学期的、帮人查的、
     * 或者手工排的「理想课表」。全都平铺在一起会互相干扰，所以课表本身
     * 成了实体，课程挂在某一份下面。
     */
    function TimetableDialog({ state, onClose, onSaved }) {
      const [rows, setRows] = useState(state.timetables ?? []);
      /** 当前课表 id 也放进本地 state：改名/切换后要靠它更新勾选标记。 */
      const [activeId, setActiveId] = useState(state.activeTimetableId ?? '');
      const [draft, setDraft] = useState({ id: '', name: '' });
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);

      /**
       * 从宿主重新拉一份课表列表。
       *
       * 为什么不能只依赖 `state` prop：弹窗是挂在主组件下的，主组件重渲染时
       * 传进来的 `state` 确实会变，但 `useState(state.timetables)` 只在**首次**
       * 取初值 —— 之后 prop 再变也不会同步。所以每次写完都要自己拉一次。
       */
      const refresh = () => hita.load().then(() => {
        const latest = hita.get();
        const next = latest?.snapshot?.state;
        if (Array.isArray(next?.timetables)) setRows(next.timetables);
        if (typeof next?.activeTimetableId === 'string') setActiveId(next.activeTimetableId);
      }).catch(() => { });

      const create = (kind) => {
        setBusy(true);
        setError('');
        hita.mutate('/timetable', { kind })
          .then(async () => { await onSaved(); onClose(); })
          .catch((problem) => { setError(String(problem?.message ?? problem)); })
          .finally(() => { setBusy(false); });
      };

      const rename = (tt) => {
        setError('');
        setDraft({ id: tt.id, name: tt.name });
      };

      const commitRename = () => {
        const name = draft.name.trim();
        if (draft.id === '') return;
        if (name === '') { setError(T('label.timetableNameEmpty')); return; }
        setBusy(true);
        hita.mutate('/timetable/update', { id: draft.id, name })
          // 本地先改，避免依赖第二次请求才看到变化。
          .then(async () => {
            setRows((list) => list.map((row) => (row.id === draft.id ? { ...row, name } : row)));
            setDraft({ id: '', name: '' });
            await onSaved();
            await refresh();
          })
          .catch((problem) => { setError(String(problem?.message ?? problem)); })
          .finally(() => { setBusy(false); });
      };

      const activate = (id) => {
        setBusy(true);
        hita.mutate('/timetable/active', { id })
          .then(async () => { setActiveId(id); await onSaved(); await refresh(); })
          .catch((problem) => { setError(String(problem?.message ?? problem)); })
          .finally(() => { setBusy(false); });
      };

      const remove = (tt) => {
        if (rows.length <= 1) { setError(T('label.timetableLast')); return; }
        setBusy(true);
        hita.mutate('/timetable/delete', { id: tt.id })
          .then(async () => { await onSaved(); await refresh(); })
          .catch((problem) => { setError(String(problem?.message ?? problem)); })
          .finally(() => { setBusy(false); });
      };

      return h(Modal, {
        title: T('label.timetableManage'),
        onClose,
        footer: h('button', { type: 'button', className: 'hta-btn', onClick: onClose }, T('btn.close')),
      },
        h('div', { className: 'hta-form' },
          error !== '' ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, error) : null,
          h('div', { className: 'hta-import-sub', style: { marginBottom: 8 } }, T('label.timetableHint')),

          rows.length === 0
            ? h('div', { className: 'hta-empty' }, T('label.timetableNone'))
            : null,

          rows.map((tt) => h('div', {
            key: tt.id, className: 'hta-source-row',
            style: { alignItems: 'center', gap: 8 },
          },
            // 当前课表打个勾，用户一眼知道在看哪份。
            h('span', {
              style: { flex: '0 0 auto', width: 16, fontSize: 13 },
              title: T('label.timetableActive'),
            }, activeId === tt.id ? '✓' : ''),
            draft.id === tt.id
              ? h('input', {
                className: 'hta-input', style: { flex: '1 1 auto' }, value: draft.name, autoFocus: true,
                onChange: (event) => setDraft({ id: tt.id, name: event.target.value }),
                onKeyDown: (event) => { if (event.key === 'Enter') commitRename(); if (event.key === 'Escape') setDraft({ id: '', name: '' }); },
              })
              : h('span', { style: { flex: '1 1 auto', fontSize: 13 } },
                `${tt.kind === 'imported' ? '📥' : '✎'} ${tt.name}`,
                h('span', { className: 'hta-muted', style: { fontSize: 11, marginLeft: 6 } },
                  tt.kind === 'imported' ? T('label.timetableImported') : T('label.timetableCustom'))),
            draft.id === tt.id
              ? h('button', { type: 'button', className: 'hta-btn', 'data-size': 'sm', onClick: commitRename, disabled: busy }, T('btn.save'))
              : h('button', {
                type: 'button', className: 'hta-btn', 'data-size': 'sm', disabled: busy,
                onClick: () => rename(tt),
              }, T('label.rename')),
            activeId === tt.id
              ? null
              : h('button', {
                type: 'button', className: 'hta-btn', 'data-size': 'sm', disabled: busy,
                onClick: () => activate(tt.id),
              }, T('label.timetableUse')),
            h('button', {
              type: 'button', className: 'hta-btn', 'data-size': 'sm', 'data-variant': 'danger',
              disabled: busy || rows.length <= 1, onClick: () => remove(tt),
            }, T('btn.delete')))),

          h('div', { style: { display: 'flex', gap: 8, marginTop: 12 } },
            h('button', {
              type: 'button', className: 'hta-btn', 'data-variant': 'primary', disabled: busy,
              onClick: () => create('custom'),
            }, '+ ' + T('label.timetableNewCustom')),
            h('button', {
              type: 'button', className: 'hta-btn', disabled: busy,
              onClick: () => create('imported'),
            }, '+ ' + T('label.timetableNewImported')))));
    }

    /**
     * 读取结果确认弹窗。
     *
     * 流程：登录 → 读取 → **这里** → 确认后才写入。
     * 目的是让用户在落库前看到「到底读到了什么」：
     * 学期对不对、实验课有没有、考试和成绩是否齐全。
     *
     * 分四段列：理论课 / 实验课 / 考试 / 成绩。实验课单独列，
     * 因为它来自另外两套系统，最容易读不到 —— 混在一起看不出来。
     */
    function PreviewDialog({ onClose, onConfirmed }) {
      const [data, setData] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      /**
       * 各段的折叠状态：默认全展开，用户可以收起来只看关心的。
       *
       * 实验课分三组，键名要跟着 `labGroups` 走（`labs-physics` 等），
       * 所以初始值里先给三个已知分组，其余在渲染时按需补。
       */
      const [open, setOpen] = useState({
        theory: true,
        labs: true,
        'labs-physics': true,
        'labs-optoelectronics': true,
        'labs-practice3d': true,
        exams: true,
        scores: true,
      });

      useEffect(() => {
        api('/import/preview')
          .then((result) => {
            if (result.ok === false) { setError(result.message ?? '没有可确认的读取结果。'); return; }
            setData(result);
          })
          .catch((problem) => setError(String(problem?.message ?? problem)));
      }, []);

      const confirm = () => {
        if (busy) return;
        setBusy(true);
        /**
         * 必须传 body（哪怕是 `{}`）。
         *
         * `api()` 只有在**给了 body** 时才发 POST，否则发 GET ——
         * 而 `/import/confirm` 在服务端只注册在 POST 分支里，
         * GET 会命中 404 兜底，返回「没有这个接口：GET /import/confirm」。
         * 用户点了「确认导入」就卡在这里，数据一条也写不进去。
         */
        api('/import/confirm', {})
          .then(async (result) => {
            if (result.ok === false) { setError(result.message ?? '导入失败'); setBusy(false); return; }
            await hita.load();
            setBusy(false);
            onConfirmed(result);
          })
          .catch((problem) => { setError(String(problem?.message ?? problem)); setBusy(false); });
      };

      const discard = () => {
        if (busy) return;
        setBusy(true);
        // 同上：`/import/discard` 也是 POST-only，不传 body 会发成 GET 并 404。
        api('/import/discard', {})
          .catch(() => { })
          .finally(() => { setBusy(false); onClose(); });
      };

      if (data === null) {
        return h(Modal, {
          title: T('label.previewTitle'),
          onClose: discard,
          footer: h('button', { type: 'button', className: 'hta-btn', onClick: discard }, T('btn.cancel')),
        }, h('div', { className: 'hta-form' },
          error !== '' ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, error) : h(Empty, null, T('label.loading'))));
      }

      const p = data.preview;
      const section = (key, title, count, renderRows) => h('div', { style: { marginBottom: 10 } },
        h('div', {
          className: 'hta-source-head', style: { cursor: 'pointer' },
          onClick: () => setOpen((prev) => ({ ...prev, [key]: prev[key] !== true })),
        },
          h('span', { className: 'hta-source-title' }, `${open[key] === true ? '▾' : '▸'} ${title}`),
          h('span', { className: 'hta-snap-counts' }, String(count))),
        open[key] === true
          ? (count === 0
            ? h('div', { className: 'hta-import-sub', style: { padding: '4px 0' } }, T('label.previewNone'))
            : h('div', { style: { maxHeight: 190, overflowY: 'auto' } }, renderRows()))
          : null);

      const weekText = (weeks) => {
        if (!Array.isArray(weeks) || weeks.length === 0) return '—';
        return weeks.length <= 3 ? weeks.join(',') : `${weeks[0]}-${weeks[weeks.length - 1]}（${weeks.length} 周）`;
      };

      return h(Modal, {
        title: T('label.previewTitle'),
        onClose: discard,
        footer: h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
          h('button', { type: 'button', className: 'hta-btn', disabled: busy, onClick: discard }, T('label.previewDiscard')),
          h('button', {
            type: 'button', className: 'hta-btn', 'data-variant': 'primary', disabled: busy, onClick: confirm,
          }, busy ? T('label.loading') : T('label.previewConfirm'))),
      },
        h('div', { className: 'hta-form' },
          error !== '' ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, marginBottom: 8 } }, error) : null,

          // 摘要：**校区** + 学期 + 四项计数。用户第一眼要看的就是这个。
          //
          // 校区必须显式写出来：三个校区的学期代码格式相近（2026-20271 /
          // 2025-20262），只看学期根本分不清这次读的是哪个校区。
          h('div', { className: 'hta-import', style: { marginBottom: 10 } },
            h('div', { className: 'hta-import-text' },
              h('div', null, `${p.campusLabel || p.campus || '—'} · ${p.termLabel || p.term || '—'}${p.term ? ` · ${p.term}` : ''}`),
              h('div', { className: 'hta-import-sub' },
                `${T('label.previewTheory')} ${p.counts.theory} · ${T('label.previewLabs')} ${p.counts.labs} · ${T('label.previewExams')} ${p.counts.exams} · ${T('label.previewScores')} ${p.counts.scores}`))),

          // 实验课读不到时，原因要显眼 —— 这是最容易出问题的一环。
          p.warnings !== undefined && p.warnings.length > 0
            ? h('div', {
              style: {
                marginBottom: 10, padding: '6px 8px', fontSize: 12,
                color: 'var(--dsw-alias-state-warning-primary)',
                borderLeft: '2px solid var(--dsw-alias-state-warning-primary)',
              },
            }, p.warnings.map((line, index) => h('div', { key: index }, line)))
            : null,

          section('theory', T('label.previewTheory'), p.counts.theory, () => p.theory.map((c, index) => h('div', {
            key: index, className: 'hta-source-row',
          },
            h('span', { style: { flex: '0 0 92px', fontSize: 12 } }, `周${c.dayOfWeek} 第${c.beginSection}节`),
            h('span', { style: { flex: '1 1 auto', fontSize: 12.5 } }, c.name),
            h('span', { className: 'hta-source-path' }, `${c.teacher} ${c.classroom}`.trim()),
            h('span', { className: 'hta-snap-counts' }, weekText(c.weeks))))),

          /**
           * 实验课：按课程分三组列。
           *
           * sjjx 一张表里混了三门课，混着列会让人以为「物理实验有 25 门」。
           * 拆开后标题直接写清「18 门 · 大学物理实验」，用户不用自己数。
           */
          (p.labGroups !== undefined && p.labGroups.length > 0
            ? p.labGroups.map((group) => section(
              `labs-${group.key}`,
              `${T('label.previewLabs')} · ${LAB_KIND_LABELS[group.key] ?? group.key}`,
              group.rows.length,
              () => group.rows.map((c, index) => h('div', {
                key: index, className: 'hta-source-row',
              },
                h('span', { style: { flex: '0 0 92px', fontSize: 12 } }, `周${c.dayOfWeek} 第${c.beginSection}节`),
                h('span', { style: { flex: '1 1 auto', fontSize: 12.5 } }, c.name),
                h('span', { className: 'hta-source-path' }, `${c.teacher} ${c.classroom}`.trim()),
                h('span', { className: 'hta-snap-counts' },
                  c.source === 'eelab' ? (c.note || 'eelab') : weekText(c.weeks))))))
            : section('labs', T('label.previewLabs'), p.counts.labs, () => p.labs.map((c, index) => h('div', {
              key: index, className: 'hta-source-row',
            },
              h('span', { style: { flex: '0 0 92px', fontSize: 12 } }, `周${c.dayOfWeek} 第${c.beginSection}节`),
              h('span', { style: { flex: '1 1 auto', fontSize: 12.5 } }, c.name),
              h('span', { className: 'hta-source-path' }, `${c.teacher} ${c.classroom}`.trim()),
              h('span', { className: 'hta-snap-counts' },
                c.source === 'eelab' ? (c.note || 'eelab') : weekText(c.weeks)))))),

          section('exams', T('label.previewExams'), p.counts.exams, () => p.exams.map((e, index) => h('div', {
            key: index, className: 'hta-source-row',
          },
            h('span', { style: { flex: '0 0 88px', fontSize: 12 } }, e.date || '—'),
            h('span', { style: { flex: '1 1 auto', fontSize: 12.5 } }, `${e.name} ${e.type}`.trim()),
            h('span', { className: 'hta-source-path' }, `${e.start}-${e.end} ${e.room}`.trim())))),

          section('scores', T('label.previewScores'), p.counts.scores, () => p.scores.map((s, index) => h('div', {
            key: index, className: 'hta-source-row',
          },
            h('span', { style: { flex: '0 0 56px', fontSize: 12.5, fontWeight: 600 } }, s.score || '—'),
            h('span', { style: { flex: '1 1 auto', fontSize: 12.5 } }, s.name),
            h('span', { className: 'hta-source-path' }, `${s.credit} 学分`),
            h('span', { className: 'hta-snap-counts' }, s.inGpa ? T('label.previewInGpa') : T('label.previewNotInGpa')))))));
    }

    /** 单独的回退对话框（今日页那个「回退」按钮直接开到这里）。 */
    function RollbackDialog({ onClose, onSaved }) {
      const [rows, setRows] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);

      useEffect(() => {
        api('/snapshots').then((data) => setRows(data.rows ?? [])).catch((problem) => setError(String(problem?.message ?? problem)));
      }, []);

      async function restore(name) {
        setBusy(true);
        setError('');
        try {
          const result = await api('/snapshot/restore', { name });
          await hita.load();
          setBusy(false);
          onSaved(T('label.importRestored').replace('{at}', fmtStamp(result.at)));
          onClose();
        } catch (problem) {
          setError(String(problem?.message ?? problem));
          setBusy(false);
        }
      }

      return h(Modal, {
        title: T('label.importRollbackTitle'),
        onClose,
        footer: h('button', { type: 'button', className: 'hta-btn', onClick: onClose }, T('btn.cancel')),
      },
        h('div', { className: 'hta-form' },
          h('div', { className: 'hta-source-desc' }, T('label.importRollbackDesc')),
          error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, error) : null,
          rows === null
            ? h(Empty, null, T('label.loading'))
            : rows.length === 0
              ? h(Empty, null, T('label.noSnapshots'))
              : rows.map((row) => h('div', { key: row.name, className: 'hta-snap-row' },
                h('span', { className: 'hta-snap-at' }, fmtStamp(row.at)),
                h('span', { className: 'hta-snap-label' }, row.label || row.kind),
                h('span', { className: 'hta-snap-counts' },
                  T('label.importCounts')
                    .replace('{courses}', String(row.counts?.courses ?? 0))
                    .replace('{exams}', String(row.counts?.exams ?? 0))),
                h('button', {
                  type: 'button', className: 'hta-btn', 'data-variant': 'primary', 'data-size': 'sm',
                  disabled: busy, onClick: () => restore(row.name),
                }, T('label.importRollback'))))));
    }

    /* ---------------------------------------------------------- 考试编辑器 */

    function ExamEditor({ draft, state, onClose, onSaved }) {
      const prev = draft.exam;
      const [form, setForm] = useState(() => ({
        id: prev?.id ?? '',
        name: prev?.name ?? '',
        type: prev?.type ?? '期末',
        date: prev?.date ?? draft.date ?? snapshotDay(),
        start: prev?.start ?? '10:00',
        end: prev?.end ?? '12:00',
        room: prev?.room ?? '',
        seat: prev?.seat ?? '',
      }));
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const set = (key) => (event) => setForm((value) => ({ ...value, [key]: event.target.value }));

      /** 预览这场考试会落到课表第几节 —— 让「画不画得出来」在保存前就可见。 */
      /**
       * 预览这场考试会落到课表第几节。
       *
       * 必须与服务端 lib/schedule.js 的 sectionOfClock + examSpan 逐字一致 ——
       * 这里给用户看的「将落在第 3-4 节」和保存后网格上的位置必须是同一个答案，
       * 否则用户会看到提示说第 3 节、网格却画在第 3-4 节。两处规则改动必须同步。
       */
      const preview = useMemo(() => {
        const span = examSpanOf(form.start, form.end);
        if (span.sectionCount <= 0) return '';
        const last = span.beginSection + span.sectionCount - 1;
        return span.sectionCount > 1
          ? `第 ${span.beginSection}-${last} 节`
          : `第 ${span.beginSection} 节`;
      }, [form.start, form.end]);

      async function save() {
        if (form.name.trim() === '') { setError(T('label.examName')); return; }
        setBusy(true);
        setError('');
        try {
          await hita.mutate('/exam', {
            ...form,
            type: form.type.trim() === '' ? '期末' : form.type,
          });
          onSaved();
          onClose();
        } catch (problem) {
          setError(String(problem?.message ?? problem));
        } finally { setBusy(false); }
      }

      async function remove() {
        if (!prev) return;
        setBusy(true);
        try {
          await hita.mutate('/exam/delete', { id: prev.id });
          onSaved();
          onClose();
        } finally { setBusy(false); }
      }

      return h(Modal, {
        title: prev ? T('label.editExam') : T('label.newExam'),
        onClose,
        footer: [
          prev ? h('button', {
            key: 'd', type: 'button', className: 'hta-btn', 'data-variant': 'danger',
            onClick: remove, disabled: busy,
          }, T('btn.delete')) : null,
          h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
          h('button', { key: 'c', type: 'button', className: 'hta-btn', onClick: onClose }, T('btn.cancel')),
          h('button', {
            key: 's', type: 'button', className: 'hta-btn', 'data-variant': 'primary',
            onClick: save, disabled: busy,
          }, T('btn.save')),
        ],
      },
        h('div', { className: 'hta-form' },
          error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, error) : null,
          h(Field, { label: T('label.examName') },
            h('input', { className: 'hta-input', value: form.name, onChange: set('name'), placeholder: '加速器物理导论' })),
          h('div', { className: 'hta-field-row' },
            h(Field, { label: T('label.examType') },
              h('input', { className: 'hta-input', value: form.type, onChange: set('type'), list: 'hta-exam-types' })),
            h(Field, { label: T('label.examDate') },
              h('input', { className: 'hta-input', type: 'date', value: form.date, onChange: set('date') }))),
          h('datalist', { id: 'hta-exam-types' },
            ['期末', '期中', '补考', '小测'].map((type) => h('option', { key: type, value: type }))),
          h('div', { className: 'hta-field-row' },
            h(Field, { label: T('label.start') },
              h('input', { className: 'hta-input', type: 'time', value: form.start, onChange: set('start') })),
            h(Field, { label: T('label.end') },
              h('input', { className: 'hta-input', type: 'time', value: form.end, onChange: set('end') }))),
          h('div', { className: 'hta-exam-info' },
            preview === '' ? T('label.examTimeHint') : `${T('label.examTimeHint')} 将落在${preview}。`),
          h('div', { className: 'hta-field-row' },
            h(Field, { label: T('label.examRoom') },
              h('input', { className: 'hta-input', value: form.room, onChange: set('room'), placeholder: '一校区-正心楼-正心217' })),
            h(Field, { label: T('label.examSeat') },
              h('input', { className: 'hta-input', value: form.seat, onChange: set('seat') })))));
    }

    /* ---------------------------------------------------------- 成绩编辑器 */

    function ScoreEditor({ draft, state, onClose, onSaved }) {
      const prev = draft.score;
      const [form, setForm] = useState(() => ({
        id: prev?.id ?? '',
        name: prev?.name ?? '',
        score: prev?.score ?? '',
        credit: prev?.credit ?? '3',
        inGpa: prev?.inGpa !== false,
        note: prev?.note ?? '',
      }));
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const set = (key) => (event) => setForm((value) => ({ ...value, [key]: event.target.value }));

      async function save() {
        if (form.name.trim() === '') { setError(T('label.scoreName')); return; }
        setBusy(true);
        setError('');
        try {
          await hita.mutate('/score', form);
          onSaved();
          onClose();
        } catch (problem) {
          setError(String(problem?.message ?? problem));
        } finally { setBusy(false); }
      }

      async function remove() {
        if (!prev) return;
        setBusy(true);
        try {
          await hita.mutate('/score/delete', { id: prev.id });
          onSaved();
          onClose();
        } finally { setBusy(false); }
      }

      return h(Modal, {
        title: prev ? T('label.editScore') : T('label.addScore'),
        onClose,
        footer: [
          prev ? h('button', {
            key: 'd', type: 'button', className: 'hta-btn', 'data-variant': 'danger',
            onClick: remove, disabled: busy,
          }, T('btn.delete')) : null,
          h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
          h('button', { key: 'c', type: 'button', className: 'hta-btn', onClick: onClose }, T('btn.cancel')),
          h('button', {
            key: 's', type: 'button', className: 'hta-btn', 'data-variant': 'primary',
            onClick: save, disabled: busy,
          }, T('btn.save')),
        ],
      },
        h('div', { className: 'hta-form' },
          error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, error) : null,
          h(Field, { label: T('label.scoreName') },
            h('input', { className: 'hta-input', value: form.name, onChange: set('name'), placeholder: '等离子体物理' })),
          h('div', { className: 'hta-field-row' },
            h(Field, { label: T('label.scoreValue') },
              h('input', { className: 'hta-input', value: form.score, onChange: set('score'), placeholder: '92 / 优秀 / A' })),
            h(Field, { label: T('label.scoreCredit') },
              h('input', { className: 'hta-input', value: form.credit, onChange: set('credit'), placeholder: '3' }))),
          h('label', { style: { display: 'flex', alignItems: 'center', gap: 7, fontSize: 12 } },
            h('input', {
              type: 'checkbox', checked: form.inGpa,
              onChange: (event) => setForm((value) => ({ ...value, inGpa: event.target.checked })),
            }),
            T('label.scoreInGpa')),
          h('div', { className: 'hta-exam-info' },
            '等级制成绩（优秀 / A / 通过）会折算成区间中点参与学分绩计算，并在成绩表里标 (估)。')));
    }

    function PlanEditor({ draft, onClose, onSaved }) {
      const prev = draft.plan;
      const [form, setForm] = useState(() => ({
        id: prev?.id ?? '',
        title: prev?.title ?? '',
        detail: prev?.detail ?? '',
        scope: prev?.scope ?? 'daily',
        date: prev?.date ?? snapshotDay(),
        weekday: prev?.weekday ?? 0,
        start: prev?.start ?? '',
        end: prev?.end ?? '',
        kind: prev?.kind ?? 'task',
        status: prev?.status ?? 'todo',
        priority: prev?.priority ?? 0,
      }));
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const set = (key) => (event) => setForm((value) => ({ ...value, [key]: event.target.value }));

      async function save() {
        if (form.title.trim() === '') { setError(T('label.planTitle')); return; }
        setBusy(true);
        setError('');
        try {
          await hita.mutate('/plan', {
            ...form,
            weekday: Number(form.weekday),
            priority: Number(form.priority),
          });
          onSaved();
          onClose();
        } catch (problem) {
          setError(String(problem?.message ?? problem));
        } finally {
          setBusy(false);
        }
      }

      async function remove() {
        if (!prev) return;
        setBusy(true);
        try {
          await hita.mutate('/plan/delete', { id: prev.id });
          onSaved();
          onClose();
        } finally { setBusy(false); }
      }

      return h(Modal, {
        title: prev ? T('label.editPlan') : T('label.newPlan'),
        onClose,
        footer: [
          prev ? h('button', {
            key: 'd', type: 'button', className: 'hta-btn', 'data-variant': 'danger',
            onClick: remove, disabled: busy,
          }, T('btn.delete')) : null,
          h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
          h('button', { key: 'c', type: 'button', className: 'hta-btn', onClick: onClose }, T('btn.cancel')),
          h('button', {
            key: 's', type: 'button', className: 'hta-btn', 'data-variant': 'primary',
            onClick: save, disabled: busy,
          }, T('btn.save')),
        ],
      },
        h('div', { className: 'hta-form' },
          error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, error) : null,
          h(Field, { label: T('label.planTitle') },
            h('input', { className: 'hta-input', value: form.title, onChange: set('title'), placeholder: '复习第 5 章' })),
          h(Field, { label: T('label.planDetail') },
            h('textarea', { className: 'hta-textarea', value: form.detail, onChange: set('detail') })),
          h('div', { className: 'hta-field-row' },
            h(Field, { label: T('label.planScope') },
              h('select', { className: 'hta-select', value: form.scope, onChange: set('scope') },
                h('option', { value: 'daily' }, T('label.scopeDaily')),
                h('option', { value: 'weekly' }, T('label.scopeWeekly')))),
            form.scope === 'daily'
              ? h(Field, { label: T('label.planDate') },
                h('input', { className: 'hta-input', type: 'date', value: form.date, onChange: set('date') }))
              : h(Field, { label: T('label.dayOfWeek') },
                h('select', { className: 'hta-select', value: form.weekday, onChange: set('weekday') },
                  WEEKDAYS.map((label, index) => h('option', { key: label, value: index }, label))))),
          h('div', { className: 'hta-field-row' },
            h(Field, { label: T('label.start') },
              h('input', { className: 'hta-input', type: 'time', value: form.start, onChange: set('start') })),
            h(Field, { label: T('label.end') },
              h('input', { className: 'hta-input', type: 'time', value: form.end, onChange: set('end') }))),
          h('div', { className: 'hta-field-row' },
            h(Field, { label: T('label.kind') },
              h('select', { className: 'hta-select', value: form.kind, onChange: set('kind') },
                PLAN_KINDS.map(([value, label]) => h('option', { key: value, value }, label)))),
            h(Field, { label: T('label.priority') },
              h('select', { className: 'hta-select', value: form.priority, onChange: set('priority') },
                [0, 1, 2, 3].map((value) => h('option', { key: value, value }, T(`label.priority${value}`))))))));
    }

    function GoalEditor({ draft, onClose, onSaved }) {
      const prev = draft.goal;
      const [form, setForm] = useState(() => ({
        id: prev?.id ?? '',
        title: prev?.title ?? '',
        detail: prev?.detail ?? '',
        horizon: prev?.horizon ?? 'month',
        due: prev?.due ?? '',
        status: prev?.status ?? 'active',
      }));
      const [krs, setKrs] = useState(() => (prev?.keyResults ?? []).map((kr) => ({ id: kr.id, title: kr.title, done: kr.done })));
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const set = (key) => (event) => setForm((value) => ({ ...value, [key]: event.target.value }));

      async function save() {
        if (form.title.trim() === '') { setError(T('label.goalTitle')); return; }
        setBusy(true);
        setError('');
        try {
          await hita.mutate('/goal', { ...form, keyResults: krs.filter((kr) => kr.title.trim() !== '') });
          onSaved();
          onClose();
        } catch (problem) {
          setError(String(problem?.message ?? problem));
        } finally { setBusy(false); }
      }

      async function remove() {
        if (!prev) return;
        setBusy(true);
        try {
          await hita.mutate('/goal/delete', { id: prev.id });
          onSaved();
          onClose();
        } finally { setBusy(false); }
      }

      return h(Modal, {
        title: prev ? T('label.editGoal') : T('label.newGoal'),
        onClose,
        footer: [
          prev ? h('button', {
            key: 'd', type: 'button', className: 'hta-btn', 'data-variant': 'danger',
            onClick: remove, disabled: busy,
          }, T('btn.delete')) : null,
          h('div', { key: 'sp', style: { flex: '1 1 auto' } }),
          h('button', { key: 'c', type: 'button', className: 'hta-btn', onClick: onClose }, T('btn.cancel')),
          h('button', {
            key: 's', type: 'button', className: 'hta-btn', 'data-variant': 'primary',
            onClick: save, disabled: busy,
          }, T('btn.save')),
        ],
      },
        h('div', { className: 'hta-form' },
          error ? h('div', { style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, error) : null,
          h(Field, { label: T('label.goalTitle') },
            h('input', { className: 'hta-input', value: form.title, onChange: set('title'), placeholder: '本学期把高数稳在 90+' })),
          h(Field, { label: T('label.goalDetail') },
            h('textarea', { className: 'hta-textarea', value: form.detail, onChange: set('detail') })),
          h('div', { className: 'hta-field-row' },
            h(Field, { label: T('label.horizon') },
              h('select', { className: 'hta-select', value: form.horizon, onChange: set('horizon') },
                HORIZONS.map(([value, key]) => h('option', { key: value, value }, T(key))))),
            h(Field, { label: T('label.due') },
              h('input', { className: 'hta-input', type: 'date', value: form.due, onChange: set('due') }))),
          h(Field, { label: T('label.keyResults') },
            h('div', null,
              krs.map((kr, index) => h('div', { key: kr.id ?? index, style: { display: 'flex', gap: 6, marginBottom: 5 } },
                h('input', {
                  type: 'checkbox', checked: kr.done, style: { marginTop: 8 },
                  onChange: () => setKrs((list) => list.map((item, i) => i === index ? { ...item, done: !item.done } : item)),
                }),
                h('input', {
                  className: 'hta-input', value: kr.title,
                  onChange: (event) => setKrs((list) => list.map((item, i) => i === index ? { ...item, title: event.target.value } : item)),
                }),
                h('button', {
                  type: 'button', className: 'hta-btn', 'data-variant': 'ghost', 'data-size': 'sm',
                  onClick: () => setKrs((list) => list.filter((_, i) => i !== index)),
                }, '×'))),
              h('button', {
                type: 'button', className: 'hta-btn', 'data-size': 'sm',
                onClick: () => setKrs((list) => [...list, { id: `k${Date.now()}`, title: '', done: false }]),
              }, '+ ' + T('label.krAdd'))))));
    }

    /* ---------------------------------------------------------------- 应用 */

    function snapshotDay() {
      const now = new Date();
      return ymd(now);
    }

    /**
     * 「1-16」「1-4,7」「1-16单」「2-8双」→ 数组。
     * 只给编辑器里的周次按钮用；服务端 lib/schedule.js 的 parseWeeksText 会再算一遍，
     * 两边规则必须一致，否则点按钮的结果和保存后的结果对不上。
     * 单/双标记必须先读再剥：先剥掉再解析，1-6单 会变成全 6 周。
     */
    function parseWeeks(text) {
      const raw = String(text ?? '').trim();
      const odd = /单/.test(raw);
      const even = /双/.test(raw);
      const set = new Set();
      for (const part of raw.replace(/[单双周週\s]/g, '').split(/[,，、]/)) {
        if (part === '') continue;
        const range = part.match(/^(\d+)[-–~](\d+)$/);
        if (range) {
          const from = Number(range[1]);
          const to = Number(range[2]);
          for (let w = Math.min(from, to); w <= Math.max(from, to); w++) set.add(w);
          continue;
        }
        const single = Number(part);
        if (Number.isInteger(single) && single > 0) set.add(single);
      }
      const weeks = [...set].filter((w) => w > 0 && w <= 30).sort((a, b) => a - b);
      if (odd) return weeks.filter((w) => w % 2 === 1);
      if (even) return weeks.filter((w) => w % 2 === 0);
      return weeks;
    }

    /** 数组 → 「1-16」压缩文本。 */
    function compactWeeks(weeks) {
      const list = [...new Set(weeks ?? [])].sort((a, b) => a - b);
      if (list.length === 0) return '';
      if (list.length === 24) return '1-24';
      const parts = [];
      let from = list[0];
      let prev = list[0];
      for (const w of list.slice(1)) {
        if (w === prev + 1) { prev = w; continue; }
        parts.push(from === prev ? `${from}` : `${from}-${prev}`);
        from = w;
        prev = w;
      }
      parts.push(from === prev ? `${from}` : `${from}-${prev}`);
      return parts.join(',');
    }

    function HitaPage(props) {
      const state = useHita();
      const [tab, setTab] = useState('today');
      /**
       * 「更多功能」当前进入的功能 id；空串表示卡片列表。
       *
       * 放在页面顶层，而不是 MorePage 里：今日页的「查空教室 →」需要
       * 一次跳转同时切页签 + 进入指定功能；切走再切回来也保持原位。
       */
      const [moreView, setMoreView] = useState('');
      const openMore = useCallback((featureId = '') => {
        setMoreView(featureId);
        setTab('more');
      }, []);
      const [draft, setDraft] = useState(null);
      const [busy, setBusy] = useState(false);
      const [toast, setToast] = useState('');
      /**
       * 「读取结果确认」弹窗的开关，**放在页面顶层**。
       *
       * 它以前住在今日页的 `ImportStatus` 组件里，靠轮询 `hasPreview` 自动弹。
       * 问题是导入对话框关闭后，`ImportStatus` 所在的那块会重挂/收起，
       * 弹窗跟着消失 —— 用户必须先切一下页面（重新挂载组件）才看得到，
       * 表现为「确认界面消失，必须切换页面才能显示」。
       *
       * 提到顶层后，它不再依赖任何子组件的生命周期：导入流程只要把
       * `previewOpen` 置真，弹窗立刻出现，切页签也不会丢。
       */
      const [previewOpen, setPreviewOpen] = useState(false);

      /**
       * 版本更新：页面打开时问一次宿主（宿主自带 6 小时缓存），
       * 有更新就在顶栏下面放一条细横幅。失败只在那条横幅里说，
       * 不把今日页或侧栏拖红 —— 更新检查永远不是页面的主功能。
       */
      const [update, setUpdate] = useState(null);
      const [updateBusy, setUpdateBusy] = useState(false);
      const [updateOpen, setUpdateOpen] = useState(false);
      const [updateDismissed, setUpdateDismissed] = useState(() => readDismissedVersion());

      const loadUpdate = useCallback((force = false) => {
        setUpdateBusy(true);
        api(`/update-check${force ? '?force=1' : ''}`)
          .then((data) => {
            if (data !== null && typeof data === 'object') setUpdate(data);
          })
          .catch((problem) => {
            // 接口异常也走同一条横幅；不要让页面报错或抛出去。
            setUpdate({
              ok: false,
              reason: 'network-error',
              message: String(problem?.message ?? problem),
              checkedAt: new Date().toISOString(),
              cached: false,
            });
          })
          .finally(() => setUpdateBusy(false));
      }, []);

      useEffect(() => { loadUpdate(false); }, [loadUpdate]);

      /** 关掉同一版本后不再提示，直到出现更新的版本。 */
      const dismissUpdate = () => {
        if (typeof update?.latest === 'string' && update.latest !== '') {
          setUpdateDismissed(update.latest);
          writeDismissedVersion(update.latest);
        }
        setUpdateOpen(false);
      };

      const updateVisible = shouldShowUpdate(update, updateDismissed);

      /**
       * 兜底：登录流程也可能在后台读到数据（用户点了导入、关了对话框、
       * 浏览器里登录完成后才读到）。这时靠轮询 `hasPreview` 把弹窗叫出来。
       *
       * 只在「从无到有」时开一次，避免每次轮询都重置用户已经关掉的弹窗。
       */
      const hasPreview = state.snapshot?.login?.hasPreview === true;
      const previewSeen = useRef(false);
      useEffect(() => {
        if (hasPreview && !previewSeen.current) {
          previewSeen.current = true;
          setPreviewOpen(true);
        }
        if (!hasPreview) previewSeen.current = false;
      }, [hasPreview]);

      useEffect(() => {
        if (!toast) return undefined;
        const timer = setTimeout(() => setToast(''), 3600);
        return () => clearTimeout(timer);
      }, [toast]);

      const refresh = useCallback(async () => {
        setBusy(true);
        await hita.load();
        setBusy(false);
      }, []);

      const refreshNews = useCallback(async () => {
        setBusy(true);
        try {
          await api('/news/refresh', {});
          await hita.load();
        } catch (problem) {
          setToast(`${T('label.errPrefix')}: ${String(problem?.message ?? problem)}`);
        } finally {
          setBusy(false);
        }
      }, []);

      if (state.snapshot === null) {
        return h('div', { className: 'hta-root' },
          h('div', { className: 'hta-scroll' },
            h(Empty, null, state.error ? `${T('label.errPrefix')}: ${state.error}` : T('label.loading'))));
      }

      const snapshot = state.snapshot;

      return h('div', { className: 'hta-root' },
        h(TopBar, { tab, setTab, snapshot, onRefresh: refresh, busy }),
        updateVisible ? h(UpdateBanner, {
          update,
          busy: updateBusy,
          onOpen: () => setUpdateOpen(true),
          onDismiss: dismissUpdate,
          onRetry: () => loadUpdate(true),
        }) : null,
        state.error ? h('div', {
          style: {
            padding: '6px 18px', fontSize: 11,
            color: 'var(--dsw-alias-state-warn-primary)',
            background: 'var(--dsw-alias-bg-layer-2)',
          },
        }, `${T('label.errPrefix')}: ${state.error}`) : null,

        tab === 'today' ? h(TodayPage, {
          snapshot,
          onEdit: setDraft,
          onPreviewReady: () => setPreviewOpen(true),
          update,
          updateBusy,
          onCheckUpdate: () => loadUpdate(true),
          onOpenUpdate: () => setUpdateOpen(true),
          onOpenMore: () => openMore('empty-rooms'),
        }) : null,
        tab === 'week' ? h(WeekPage, { snapshot, onEdit: setDraft }) : null,
        tab === 'exams' ? h(ExamsPage, { snapshot, onEdit: setDraft }) : null,
        tab === 'plans' ? h(PlansPage, { snapshot, onEdit: setDraft }) : null,
        tab === 'news' ? h(NewsPage, { snapshot, busy, onRefresh: refreshNews }) : null,
        tab === 'more' ? h(MorePage, {
          snapshot,
          view: moreView,
          onSelect: (featureId) => setMoreView(featureId),
          onBack: () => setMoreView(''),
          onLogin: () => setDraft({ kind: 'import' }),
        }) : null,
        tab === 'agent' ? h(AgentPage, {
          useSessions: props.useSessions,
          useWorkspaces: props.useWorkspaces,
          onOpenSession: props.onOpenSession,
          onNewSession: props.onNewSession,
        }) : null,

        draft?.kind === 'course' ? h(CourseEditor, {
          draft, state: snapshot.state,
          onClose: () => setDraft(null),
          onSaved: () => { hita.load(); },
        }) : null,
        draft?.kind === 'exam' ? h(ExamEditor, {
          draft, state: snapshot.state,
          onClose: () => setDraft(null),
          onSaved: () => { hita.load(); },
        }) : null,
        draft?.kind === 'score' ? h(ScoreEditor, {
          draft, state: snapshot.state,
          onClose: () => setDraft(null),
          onSaved: () => { hita.load(); },
        }) : null,
        draft?.kind === 'plan' ? h(PlanEditor, {
          draft,
          onClose: () => setDraft(null),
          onSaved: () => { hita.load(); },
        }) : null,
        draft?.kind === 'goal' ? h(GoalEditor, {
          draft,
          onClose: () => setDraft(null),
          onSaved: () => { hita.load(); },
        }) : null,
        draft?.kind === 'import' ? h(ImportDialog, {
          onClose: () => setDraft(null),
          onSaved: (message) => { hita.load(); setToast(message); },
          /**
           * 读到待确认的结果时，把导入对话框**换成**确认对话框。
           *
           * 这里直接 `setDraft({kind:'preview'})`，而不是「先 onClose 再另开」：
           * 后者是两次独立的状态更新，中间必然出现「两个对话框都不存在」的一帧。
           * 如果这一帧恰好赶上组件重渲染，确认窗就再也不出现 ——
           * 用户必须切页签（重新挂载）才看得到，正是被报上来的那个现象。
           *
           * 配套约定：`ImportDialog` 调完 `onPreviewReady` 后**不再调 `onClose`**，
           * 由这里一次性把 draft 换成 preview。谁负责切换，只有一处。
           */
          onPreviewReady: () => setPreviewOpen(true),
        }) : null,
        draft?.kind === 'rollback' ? h(RollbackDialog, {
          onClose: () => setDraft(null),
          onSaved: (message) => { hita.load(); setToast(message); },
        }) : null,
        draft?.kind === 'timetables' ? h(TimetableDialog, {
          /**
           * 这里必须是 `snapshot.state`，不是外层的 `state`。
           *
           * 外层的 `state` 是 `useHita()` 的返回值 `{snapshot, error, loading}`，
           * 传它进去 `state.timetables` 就是 undefined → `rows` 是空数组 →
           * 弹窗里一行都不渲染，改名与删除按钮全部消失（用户看到的就是
           * 「管理课表页面没办法改名和删除」）。其他几个弹窗传的都是
           * `snapshot.state`，只有这一个传错了。
           */
          state: snapshot.state,
          onClose: () => setDraft(null),
          onSaved: async () => { await hita.load(); },
        }) : null,
        /**
         * 读取结果确认窗：**挂在页面顶层**，不挂在任何子组件里。
         *
         * 以前它在今日页的 `ImportStatus` 内部，靠轮询自动弹。问题是一旦
         * 那个组件卸载（导入对话框关闭、用户切页签），弹窗和它的状态一起消失，
         * 用户必须先切一下页面才看得到 —— 就是「确认界面消失，必须切换页面
         * 才能显示」。
         *
         * 放在这里之后，开关只剩 `previewOpen` 一个来源，
         * 与任何子组件的生命周期无关。导入对话框读到数据时把它置真，
         * 页面每 90 秒的常规刷新也能从 `login.hasPreview` 把它捞回来。
         */
        previewOpen ? h(PreviewDialog, {
          onClose: () => { setPreviewOpen(false); },
          onConfirmed: (result) => {
            setPreviewOpen(false);
            setToast(result?.message ?? T('label.loginOk'));
            hita.load();
          },
        }) : null,

        updateOpen && update?.ok === true ? h(UpdateDialog, {
          update,
          busy: updateBusy,
          onClose: () => setUpdateOpen(false),
          onRetry: () => loadUpdate(true),
        }) : null,

        toast ? h('div', {
          style: {
            position: 'absolute', bottom: 18, left: '50%', transform: 'translateX(-50%)',
            background: 'var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2))',
            border: '1px solid var(--dsw-alias-border-l1)',
            borderRadius: 8, padding: '8px 14px', fontSize: 12,
            boxShadow: '0 6px 22px rgba(0,0,0,.22)', zIndex: 70,
          },
        }, toast) : null);
    }

    /** 面板入口：错误边界，任何渲染异常都不该变成整块黑屏。 */
    class Boundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }

      static getDerivedStateFromError(error) {
        return { error };
      }

      render() {
        if (this.state.error !== null) {
          return h('div', { className: 'hta-root' },
            h('div', { className: 'hta-scroll' },
              h('div', { className: 'hta-empty' },
                'HITA 页面渲染出错：',
                h('div', { className: 'hta-mono', style: { marginTop: 8 } }, String(this.state.error?.message ?? this.state.error)))));
        }
        return this.props.children;
      }
    }

    function HitaSafe(props) {
      return h(Boundary, null, h(HitaPage, props));
    }

    function HitaButton({ active, size }) {
      // 槽位目录把 size 交给注册方：wide 时 16，收起后的 rail 是 18。
      return h('span', {
        style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'inherit' },
        title: T('title'),
      }, h(GlyphHita, { size: size ?? 16 }));
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-hita.client.locale');
      ctx.effect(() => {
        if (document.querySelector('style[data-plugin-css="dsh-hita/client"]') !== null) return () => { };
        const tag = document.createElement('style');
        tag.dataset.plugin = 'dsh-hita';
        tag.dataset.pluginCss = 'dsh-hita/client';
        tag.textContent = CSS;
        document.head.appendChild(tag);
        return () => tag.remove();
      }, 'dsh-hita.client.styles');

      T = ctx.locale.bind(NS);

      // 侧边栏条目的 id 必须与 main 的 key 一致，点按钮才会打开自己那一页。
      // label 传函数而不是字符串：thunk 每次投影都会重读，切语言后不会僵在旧语言。
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
        { name: 'sidebar.panellist', id: NS, order: 5, label: () => T('title') },
        HitaButton,
      ));

      ctx.slots.inject('main', () => ctx.slots.register(
        { name: 'main', key: NS },
        (props) => {
          const layout = ctx.get('layout');
          const uiWorkspace = ctx.get('uiWorkspace');
          return h(HitaSafe, {
            useSessions: props.useSessions,
            useWorkspaces: props.useWorkspaces,
            onOpenSession: (sessionId) => {
              if (uiWorkspace === undefined) return;
              // openSession 会把 main 面板切回 conversation —— 这正是「点进二级页」。
              uiWorkspace.openSession(sessionId);
            },
            onNewSession: () => {
              if (uiWorkspace === undefined) return;
              uiWorkspace.startSession();
              if (layout !== undefined) layout.selectPanel(null);
            },
          });
        },
      ));
    }

    return {
      inject: ['slots', 'locale'],
      apply,
      /**
       * 自检用：纯函数与页面组件都能在 Node 里直接调，不必挂载 React。
       * 页面也导出来 —— 只验「不抛错」会让「整页空白」也算过，
       * 自检要能断言树里真的出现了考试科目和学分绩。
       */
      __test: {
        parseWeeks, compactWeeks, api, hita, countdown,
        sectionOfClock, examSpanOf,
        pages: { TodayPage, WeekPage, ExamsPage, PlansPage, NewsPage, MorePage },
        /** 更多功能页与空教室查询页：自检要能断言卡片、表单与四种状态。 */
        MorePage, EmptyRoomsPage, EmptyRoomsResult, TopBar,
        MORE_FEATURES, emptyRoomsFormError, groupEmptyRooms,
        emptyRoomsSourceOf, emptyRoomsStampOf,
        /** 教室使用状况页：表单校验、三态结果与缓存横幅。 */
        RoomUsagePage, RoomUsageResult, roomUsageFormError, ROOM_USAGE_MAX_ROOMS,
        /** 弹层也导出：自检要能断言「改名 / 删除」按钮真的画出来了。 */
        dialogs: { TimetableDialog, PreviewDialog },
        /** 更新横幅：自检要能断言「有更新才出现」「兼容性文案」与「没有安装按钮」。 */
        UpdateBanner, UpdateDialog, VersionCard,
        shouldShowUpdate, severityLabel,
        /** 实验课分类的中文名，自检与界面共用一份。 */
        LAB_KIND_LABELS,
      },
    };
  },
});
