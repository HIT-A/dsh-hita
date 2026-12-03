/**
 * dsh-hita · 校区 / 教学楼映射
 *
 * 选课建议要说「这两节课的教室来不来得及」。要做这个判断，至少得知道
 * 两间教室是不是同一栋楼、是不是同一个校区；有坐标才能算距离。
 *
 * **本文件的坐标是有意留空的。** 仓库里没有任何可信的本部教学楼坐标，
 * 按维护者的要求：缺数据就标 `unknown`，**不用 0 或猜一个距离** ——
 * 猜出来的「衔接无压力」会让建议变成假话。
 *
 * 识别规则：
 * - 教室名以已知楼名开头（「正心603」「正心楼603」）→ 认出该楼；
 * - 认不出 → `known:false`，关系一律 `unknown`；
 * - 校区不同（有明确 campus 字段且不相等）→ `cross-campus`；
 * - 同楼 → `same-building`；同校区不同楼但无坐标 → `unknown`（附说明）。
 *
 * 以后补坐标：在 BUILDINGS 里填 `coords: { lat, lng }` 即可自动算球面距离；
 * 不需要改调用方。
 */

import { campusLabel } from './campuses.js';

/**
 * 本部主要教学楼。名称来自教务返回的教室字符串（正心 / 诚意 / 致知 / 格物 /
 * 明德等），坐标留空 —— 等维护者实测后再填，不猜。
 *
 * `aliases` 用于匹配不带「楼」的写法（正心603）。
 */
export const BUILDINGS = [
  { name: '正心楼', campus: 'benbu', aliases: ['正心'], coords: null },
  { name: '诚意楼', campus: 'benbu', aliases: ['诚意'], coords: null },
  { name: '致知楼', campus: 'benbu', aliases: ['致知'], coords: null },
  { name: '格物楼', campus: 'benbu', aliases: ['格物'], coords: null },
  { name: '明德楼', campus: 'benbu', aliases: ['明德'], coords: null },
  { name: '土木楼', campus: 'benbu', aliases: ['土木'], coords: null },
  { name: '主楼', campus: 'benbu', aliases: [], coords: null },
  { name: '行政楼', campus: 'benbu', aliases: [], coords: null },
  { name: '理学楼', campus: 'benbu', aliases: [], coords: null },
  { name: '化学楼', campus: 'benbu', aliases: [], coords: null },
  { name: '生命科学楼', campus: 'benbu', aliases: [], coords: null },
  { name: '体育馆', campus: 'benbu', aliases: [], coords: null },
  { name: '游泳馆', campus: 'benbu', aliases: [], coords: null },
  { name: '文体中心', campus: 'benbu', aliases: [], coords: null },
  { name: '图书馆', campus: 'benbu', aliases: [], coords: null },
];

/** 校区键归一：本部 / 深圳 / 威海 / benbu / shenzhen / weihai。 */
export function normalizeCampusKey(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (text === '') return '';
  if (text === 'benbu' || text.includes('本部') || text.includes('哈尔滨')) return 'benbu';
  if (text === 'shenzhen' || text.includes('深圳')) return 'shenzhen';
  if (text === 'weihai' || text.includes('威海')) return 'weihai';
  // 本部教务把哈尔滨校区叫「一校区 / 二校区 / 三校区」，不是「深圳」。
  if (/一校区|二校区|三校区/.test(text)) return 'benbu';
  return text;
}

/** 校区键 → 中文名；认不出原样返回。 */
export function campusName(value) {
  const key = normalizeCampusKey(value);
  if (key === '' || !['benbu', 'shenzhen', 'weihai'].includes(key)) return String(value ?? '');
  return campusLabel(key);
}

/**
 * 从教室字符串认出楼栋。只认已知楼名 / 别名，不做模糊猜测。
 * @param {string} room
 * @returns {{raw: string, name: string, campus: string, known: boolean}}
 */
export function buildingOf(room) {
  const raw = String(room ?? '').replace(/\u00a0/g, ' ').trim();
  if (raw === '') return { raw: '', name: '', campus: '', known: false };
  for (const building of BUILDINGS) {
    if (raw.startsWith(building.name)) {
      return { raw, name: building.name, campus: building.campus, known: true };
    }
    if (building.aliases.some((alias) => raw.startsWith(alias))) {
      return { raw, name: building.name, campus: building.campus, known: true };
    }
  }
  return { raw, name: '', campus: '', known: false };
}

/** 两栋楼之间的球面距离（米）；任一楼没坐标返回 null。 */
export function distanceMeters(left, right) {
  const a = BUILDINGS.find((building) => building.name === left);
  const b = BUILDINGS.find((building) => building.name === right);
  if (a === undefined || b === undefined || a.coords === null || b.coords === null) return null;
  if (a.coords === undefined || b.coords === undefined) return null;
  const toRad = (value) => (Number(value) * Math.PI) / 180;
  const dLat = toRad(b.coords.lat - a.coords.lat);
  const dLng = toRad(b.coords.lng - a.coords.lng);
  const lat1 = toRad(a.coords.lat);
  const lat2 = toRad(b.coords.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return Math.round(6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h))));
}

/**
 * 两间教室的关系。
 *
 * @param {{fromRoom?: string, toRoom?: string, fromCampus?: string, toCampus?: string}} input
 * @returns {{kind: 'same-building'|'same-campus'|'cross-campus'|'unknown', text: string,
 *   fromBuilding: string, toBuilding: string, meters: number|null}}
 */
export function locationRelation(input = {}) {
  const from = buildingOf(input.fromRoom);
  const to = buildingOf(input.toRoom);
  const fromCampus = normalizeCampusKey(input.fromCampus) || from.campus;
  const toCampus = normalizeCampusKey(input.toCampus) || to.campus;
  const fromName = from.name;
  const toName = to.name;
  const base = {
    kind: 'unknown',
    text: '楼栋信息未录入，无法判断衔接',
    fromBuilding: fromName,
    toBuilding: toName,
    meters: null,
  };

  if (fromCampus !== '' && toCampus !== '' && fromCampus !== toCampus) {
    return {
      ...base,
      kind: 'cross-campus',
      text: `跨校区（${campusName(fromCampus)} → ${campusName(toCampus)}），需要预留往返时间`,
    };
  }
  if (from.raw === '' || to.raw === '') return base;
  if (from.known && to.known && fromName === toName) {
    return { ...base, kind: 'same-building', text: `同楼（${fromName}），衔接无压力` };
  }
  if (from.known && to.known) {
    const meters = distanceMeters(fromName, toName);
    if (meters !== null) {
      return {
        ...base,
        kind: 'same-campus',
        meters,
        text: `同校区（${fromName} → ${toName}，约 ${meters} 米）`,
      };
    }
    return {
      ...base,
      kind: 'unknown',
      text: `同校区不同楼（${fromName} → ${toName}），楼栋间距未录入，按 unknown 处理`,
    };
  }
  return base;
}

/**
 * 两间教室是否「同一栋楼」——只有已知且同名才算。未知一律 false。
 * @param {string} a
 * @param {string} b
 */
export function sameBuilding(a, b) {
  const left = buildingOf(a);
  const right = buildingOf(b);
  return left.known && right.known && left.name === right.name;
}
