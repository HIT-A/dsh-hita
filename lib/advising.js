/**
 * dsh-hita · 选课建议（纯函数）
 *
 * 输入：培养方案缺口（lib/curriculum.js 的 gaps）、候选课程（lib/selection.js）、
 * 当前课表（state 里的课程与考试）。
 * 输出：按优先级排序的建议 + 被硬过滤掉的候选与原因。
 *
 * 排序依据（与 issue 的默认权重一致）：
 * 1. 补缺口：命中未修满课组 / 学分类别 → 最高权重；
 * 2. 不冲突：与已有课程、已选课程、考试时段重叠 → 硬过滤，理由里点名撞了谁；
 * 3. 地点可衔接：相邻两节课比较楼栋；同楼加分，楼栋未知不减分但要说清楚，
 *    跨校区明确标出；**楼栋信息缺失一律 unknown，不当作同楼**；
 * 4. 学分效率：credits / 每周节数；
 * 5. 余量：remaining / capacity 太低标「可能选不上」。
 *
 * 全部只读。这个文件不发起 HTTP，也不写 state；请求在 lib/selection.js。
 */

import { activeCourses, activeExams, weekOf } from './schedule.js';
import { gapsFromCurriculum } from './curriculum.js';
import { locationRelation, normalizeCampusKey, campusName } from './campus-map.js';

const WEEKDAY = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** 两个周次数组是否相交；空数组视为「不限制」。 */
export function weeksOverlap(left, right) {
  const a = Array.isArray(left) ? left : [];
  const b = Array.isArray(right) ? right : [];
  if (a.length === 0 || b.length === 0) return true;
  const set = new Set(a.map(Number));
  return b.some((week) => set.has(Number(week)));
}

function slotRange(begin, count) {
  const start = Math.max(1, Math.min(14, Number(begin) || 1));
  const span = Math.max(1, Math.min(14 - start + 1, Number(count) || 1));
  return { begin: start, end: start + span - 1 };
}

/**
 * 两个时间片是否冲突：同一天、节次区间相交、周次相交。
 * @returns {boolean}
 */
export function slotsConflict(left, right) {
  if (Number(left.dayOfWeek) !== Number(right.dayOfWeek)) return false;
  const a = slotRange(left.beginSection, left.sectionCount);
  const b = slotRange(right.beginSection, right.sectionCount);
  if (a.end < b.begin || b.end < a.begin) return false;
  return weeksOverlap(left.weeks, right.weeks);
}

function courseSlots(course) {
  return [{
    dayOfWeek: Number(course.dayOfWeek) || 1,
    beginSection: Number(course.beginSection) || 1,
    sectionCount: Number(course.sectionCount) || 1,
    weeks: Array.isArray(course.weeks) ? course.weeks : [],
    classroom: String(course.classroom ?? ''),
    campus: '',
  }];
}

function examSlot(exam, term) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(exam.date ?? ''))) return null;
  const week = weekOf(term, exam.date);
  if (week < 1) return null;
  const weekday = ((new Date(`${exam.date}T00:00:00`).getDay() + 6) % 7) + 1;
  const begin = Number(exam.beginSection) || 1;
  const count = Number(exam.sectionCount) || 1;
  return {
    dayOfWeek: weekday,
    beginSection: begin,
    sectionCount: count,
    weeks: [week],
    classroom: String(exam.room ?? ''),
    campus: '',
    exam: true,
  };
}

/** 当前课表与考试转成「被占用的时间段」。 */
export function occupiedSlots(state, timetableId = undefined) {
  const result = [];
  for (const course of activeCourses(state, timetableId)) {
    for (const slot of courseSlots(course)) {
      result.push({ name: course.name, kind: 'course', ...slot });
    }
  }
  for (const exam of activeExams(state, timetableId)) {
    const slot = examSlot(exam, state.term);
    if (slot === null) continue;
    result.push({ name: exam.name, kind: 'exam', ...slot });
  }
  return result;
}

/** 已选课程的 slots（来自选课模块的候选形状）。 */
export function selectedSlots(selected) {
  const result = [];
  for (const course of selected ?? []) {
    for (const slot of course.slots ?? []) {
      result.push({
        name: course.name,
        kind: 'selected',
        dayOfWeek: slot.dayOfWeek,
        beginSection: slot.beginSection,
        sectionCount: slot.sectionCount,
        weeks: slot.weeks,
        classroom: slot.classroom ?? course.classroom ?? '',
        campus: course.campus ?? '',
      });
    }
  }
  return result;
}

function timeLabel(slot) {
  const begin = Number(slot.beginSection) || 1;
  const count = Number(slot.sectionCount) || 1;
  return `${WEEKDAY[(Number(slot.dayOfWeek) || 1) - 1] ?? ''} ${begin}-${begin + count - 1}`;
}

/**
 * 与「已占用时段」冲突的列表。候选自带服务端冲突标记时优先用它。
 * @returns {Array<{name: string, detail: string}>}
 */
export function conflictsWith(candidate, occupied) {
  const conflicts = [];
  if (candidate.hasServerConflict === true) {
    conflicts.push({
      name: candidate.name,
      detail: candidate.serverConflict || '教务标记了与已选课程冲突',
    });
  }
  for (const slot of candidate.slots ?? []) {
    for (const other of occupied) {
      if (!slotsConflict(slot, other)) continue;
      conflicts.push({
        name: other.name,
        detail: `${timeLabel(slot)} 与 ${other.name}（${timeLabel(other)}）时间重叠`
          + (weeksOverlap(slot.weeks, other.weeks) ? `，周次相交` : ''),
      });
    }
  }
  // 同一个占用项可能被多个 slot 撞到，按名字去重。
  const seen = new Set();
  return conflicts.filter((conflict) => {
    const key = `${conflict.name}|${conflict.detail}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 某一周里已有课程之间的冲突（课表冲突检测共用这一份实现）。
 * 返回两两重叠的课程，而不是布尔值 —— 页面/工具要能说清楚撞了哪两门。
 * @param {object} state
 * @param {number} week
 * @param {string} [timetableId]
 */
export function conflictsInWeek(state, week, timetableId = undefined) {
  const items = [];
  for (const course of activeCourses(state, timetableId)) {
    if (Number(course.weeks?.length ?? 0) > 0 && !course.weeks.includes(Number(week))) continue;
    for (const slot of courseSlots(course)) items.push({ name: course.name, ...slot });
  }
  const conflicts = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (!slotsConflict(items[i], items[j])) continue;
      conflicts.push({
        week: Number(week),
        left: { name: items[i].name, time: timeLabel(items[i]) },
        right: { name: items[j].name, time: timeLabel(items[j]) },
      });
    }
  }
  return conflicts;
}

function candidateMatchesGroup(candidate, group) {
  const code = String(candidate.code ?? '').toUpperCase();
  const name = String(candidate.name ?? '');
  return (group.courses ?? []).some((course) => (
    (code !== '' && String(course.code ?? '').toUpperCase() === code)
    || (name !== '' && String(course.name ?? '') === name)
  ));
}

function hitGapText(candidate, curriculum) {
  if (curriculum === null || curriculum === undefined) return '';
  const groups = curriculum.groups ?? [];
  const hit = groups.filter((group) => group.passed !== true && candidateMatchesGroup(candidate, group));
  const unfinished = hit.filter((group) => {
    const remaining = typeof group.remaining === 'number'
      ? group.remaining
      : (typeof group.required === 'number' ? Math.max(0, group.required - (group.completed ?? 0)) : null);
    return remaining === null || remaining > 0.0001;
  });
  if (unfinished.length > 0) {
    const first = unfinished.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'))[0];
    const remaining = typeof first.remaining === 'number'
      ? first.remaining
      : (typeof first.required === 'number' ? Math.max(0, first.required - (first.completed ?? 0)) : null);
    return `命中：${first.name}${remaining === null ? '' : ` 还差 ${remaining} 学分`}`;
  }
  // 课组里没有课程清单时，退到学分类别的名称匹配。
  const categories = curriculum.categories ?? [];
  const category = categories.find((item) => (
    item.passed !== true
    && [item.name, item.nature].filter(Boolean).some((label) => String(candidate.category ?? '').includes(label) || String(candidate.nature ?? '').includes(label))
  ));
  if (category !== undefined) {
    const remaining = typeof category.remaining === 'number' ? category.remaining : null;
    return `命中：${category.name}${remaining === null ? '' : ` 还差 ${remaining} 学分`}`;
  }
  return '';
}

function locationHints(candidate, occupied, state) {
  const hints = [];
  const stateCampus = normalizeCampusKey(state?.term?.campus);
  const candidateCampus = normalizeCampusKey(candidate.campus);
  if (stateCampus !== '' && candidateCampus !== '' && stateCampus !== candidateCampus) {
    const text = `跨校区（${campusName(stateCampus)} ↔ ${campusName(candidateCampus)}），需要预留往返时间`;
    return { labels: [text], crossCampus: true, unknown: false };
  }
  for (const slot of candidate.slots ?? []) {
    for (const other of occupied) {
      if (Number(slot.dayOfWeek) !== Number(other.dayOfWeek)) continue;
      if (!weeksOverlap(slot.weeks, other.weeks)) continue;
      const a = slotRange(slot.beginSection, slot.sectionCount);
      const b = slotRange(other.beginSection, other.sectionCount);
      const adjacent = a.begin === b.end + 1 || b.begin === a.end + 1;
      if (!adjacent) continue;
      const relation = locationRelation({
        fromRoom: other.classroom,
        toRoom: slot.classroom,
        fromCampus: stateCampus,
        toCampus: candidateCampus,
      });
      hints.push(`${other.classroom || '教室未知'} → ${slot.classroom || '教室未知'}：${relation.text}`);
    }
  }
  const unique = [...new Set(hints)];
  const crossCampus = unique.some((hint) => hint.includes('跨校区'));
  return { labels: unique, crossCampus, unknown: unique.some((hint) => hint.includes('unknown') || hint.includes('未录入')) };
}

/** filters：department / nature / keyword / minCredits / maxCredits / campus。 */
export function filterCandidates(candidates, filters = {}) {
  const department = String(filters.department ?? '').trim().toLowerCase();
  const nature = String(filters.nature ?? '').trim().toLowerCase();
  const keyword = String(filters.keyword ?? '').trim().toLowerCase();
  const campus = normalizeCampusKey(filters.campus);
  const minCredits = Number(filters.minCredits);
  const maxCredits = Number(filters.maxCredits);
  return (candidates ?? []).filter((candidate) => {
    if (department !== '' && !String(candidate.department ?? '').toLowerCase().includes(department)) return false;
    if (nature !== '' && !String(candidate.nature ?? '').toLowerCase().includes(nature)) return false;
    if (keyword !== '') {
      const haystack = [candidate.name, candidate.code, candidate.teacher, candidate.category]
        .map((value) => String(value ?? '').toLowerCase()).join(' ');
      if (!haystack.includes(keyword)) return false;
    }
    if (Number.isFinite(minCredits) && Number(candidate.credits) < minCredits) return false;
    if (Number.isFinite(maxCredits) && Number(candidate.credits) > maxCredits) return false;
    if (campus !== '' && candidate.campus !== '' && normalizeCampusKey(candidate.campus) !== campus) return false;
    return true;
  });
}

/**
 * 生成建议。
 * @param {{state: object, curriculum?: object|null, candidates: Array<object>,
 *   selected?: Array<object>, filters?: object, limit?: number}} input
 * @returns {object}
 */
export function advise(input = {}) {
  const state = input.state;
  if (state === null || state === undefined) throw new Error('advise 需要 state');
  const filters = input.filters ?? {};
  const limit = Math.max(1, Math.min(30, Number(input.limit) || 10));
  const warnings = [];
  const candidates = filterCandidates(input.candidates, filters);
  if ((input.candidates ?? []).length === 0) {
    warnings.push('没有候选课程：可能不在选课时间，或选课模块没有返回数据。');
  }
  const curriculum = input.curriculum ?? state.curriculum ?? null;
  const gaps = gapsFromCurriculum(curriculum);
  if (curriculum === null || curriculum === undefined) {
    warnings.push('还没有读取培养方案，建议只能按时间、地点与余量排序；先调用 hita_curriculum 取 gaps。');
  }
  const occupied = [...occupiedSlots(state), ...selectedSlots(input.selected)];
  const suggestions = [];
  const excluded = [];

  for (const candidate of candidates) {
    const slots = candidate.slots ?? [];
    const conflicts = conflictsWith(candidate, occupied);
    if (conflicts.length > 0) {
      excluded.push({
        id: candidate.id,
        name: candidate.name,
        code: candidate.code,
        credits: candidate.credits,
        reason: 'conflict',
        detail: conflicts.map((conflict) => conflict.detail).join('；'),
        conflicts,
      });
      continue;
    }
    const gapText = hitGapText(candidate, curriculum);
    const location = locationHints(candidate, occupied, state);
    const weeklySections = slots.reduce((sum, slot) => sum + Math.max(1, Number(slot.sectionCount) || 1), 0);
    const efficiency = weeklySections > 0 ? (Number(candidate.credits) || 0) / weeklySections : null;
    const remaining = typeof candidate.remaining === 'number' ? candidate.remaining : null;
    const capacity = typeof candidate.capacity === 'number' ? candidate.capacity : null;
    const lowCapacity = remaining !== null
      && (remaining <= 0 || (capacity !== null && capacity > 0 && remaining / capacity < 0.1));
    const timeUnknown = slots.length === 0;

    const reasons = [];
    if (timeUnknown) reasons.push('时间：上课时间未解析，无法确认是否冲突');
    else reasons.push(`时间：${slots.map(timeLabel).join(' / ')}，不与已选冲突`);
    if (gapText !== '') reasons.push(gapText);
    else if (curriculum !== null && curriculum !== undefined) reasons.push('未命中未修满课组');
    if (location.crossCampus) reasons.push(`地点：${location.labels[0]}`);
    else if (location.labels.length > 0) reasons.push(`地点：${location.labels.join('；')}`);
    else reasons.push('地点：没有相邻课程，衔接不适用');
    if (lowCapacity) reasons.push('余量：可能选不上');
    if (timeUnknown) warnings.push(`「${candidate.name}」没有可解析的上课时间，冲突未确认。`);

    let score = 0;
    if (gapText !== '') score += 100;
    if (typeof candidate.remaining === 'number' && candidate.remaining > 0) score += 5;
    if (efficiency !== null) score += Math.min(10, efficiency * 5);
    if (location.crossCampus) score -= 25;
    else if (location.unknown) score -= 3;
    else if (location.labels.some((label) => label.includes('同楼'))) score += 5;
    if (lowCapacity) score -= 15;
    if (timeUnknown) score -= 10;

    suggestions.push({
      id: candidate.id,
      code: candidate.code,
      name: candidate.name,
      credits: candidate.credits,
      teacher: candidate.teacher,
      department: candidate.department,
      nature: candidate.nature,
      campus: candidate.campus,
      classroom: candidate.classroom,
      pool: candidate.pool,
      slots,
      timeLabel: timeUnknown ? '时间未知' : slots.map(timeLabel).join(' / '),
      groupIds: (curriculum?.groups ?? []).filter((group) => candidateMatchesGroup(candidate, group)).map((group) => group.id),
      hitGap: gapText !== '',
      gapText,
      location: location.labels,
      crossCampus: location.crossCampus,
      capacity: candidate.capacity,
      remaining,
      lowCapacity,
      weeklySections,
      efficiency,
      score,
      reasons,
    });
  }

  suggestions.sort((left, right) => right.score - left.score || String(left.name).localeCompare(String(right.name), 'zh-CN'));
  return {
    suggestions: suggestions.slice(0, limit),
    total: suggestions.length,
    excluded,
    warnings: [...new Set(warnings)],
    gaps,
    filters,
  };
}
