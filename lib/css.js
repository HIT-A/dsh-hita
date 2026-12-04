/**
 * dsh-hita · 客户端样式
 *
 * 颜色一律走宿主主题 token（--dsw-alias-*）。插件页面是 Harness UI 的一部分，
 * 写死颜色会在浅色/深色切换时变成一块看不懂的补丁。
 * 课程色是唯一的例外：课表要一眼区分科目，那属于内容着色而不是主题。
 */

export const CSS = `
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
