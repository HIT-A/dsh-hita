/**
 * 自检：三校区导入（深圳 JSON / 威海旧版 HTML / 本部回归）。
 *
 * 为什么要起一个**本地假教务**而不是只测解析函数：
 *
 * 这次改动的风险几乎全在「链路」上 —— 请求头对不对、302 是被当成会话失效
 * 还是被当成数据、Cookie 有没有按校区选对根地址。这些用纯函数测不出来。
 * 起一个 `http.createServer` 把整条 fetch → 判定 → 解析 → 重算时间跑通，
 * 才是「换校区不会崩」的真凭据。
 *
 * 假服务器的形状照上游抓到的真实响应写（见 lib/registrar-shenzhen.js 与
 * lib/registrar-weihai.js 的文件头），字段名逐字对齐，不自创。
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sandbox = await mkdtemp(join(tmpdir(), 'hita-campus-'));
process.env.DSH_PROFILE_DIR = sandbox;
delete process.env.DSH_PROFILE;

const { fetchRegistrar } = await import('../lib/registrar.js');
const {
  CAMPUS_PROFILES, CAMPUS_ORDER, normalizeCampus, campusLabel, sectionTimes,
  sectionIndexAt, sectionSpanAt, retime, resolveShenzhenBase, resolveWeihaiBase,
} = await import('../lib/campuses.js');
const sz = await import('../lib/registrar-shenzhen.js');
const wh = await import('../lib/registrar-weihai.js');

const results = [];
const ok = (name, detail = '') => results.push(`${name}${detail ? `  ${detail}` : ''}`);

/* ------------------------------------------------------- 1. 校区注册表 */

assert.equal(CAMPUS_ORDER.length, 4, '应有四个校区条目（本部本科/研究生 + 深圳 + 威海）');
for (const id of CAMPUS_ORDER) {
  const profile = CAMPUS_PROFILES[id];
  assert.ok(profile, `${id} 应有档案`);
  assert.equal(profile.sections.length, 12, `${id} 应有 12 节作息`);
  assert.ok(profile.hosts.length > 0, `${id} 应有域名清单`);
  assert.ok(typeof profile.base === 'string' && profile.base.startsWith('http'), `${id} 应有数据根地址`);
  assert.ok(typeof profile.login === 'string' && profile.login.startsWith('http'), `${id} 应有登录地址`);
}
ok('校区注册表', CAMPUS_ORDER.map((id) => `${id}·${CAMPUS_PROFILES[id].label}`).join(' / '));

// 三校区作息必须各不相同：抄错就会「导入了但时间不对」。
assert.notDeepEqual(sectionTimes('benbu'), sectionTimes('weihai'), '本部与威海作息必须不同');
assert.notDeepEqual(sectionTimes('benbu'), sectionTimes('shenzhen'), '本部与深圳作息必须不同');
assert.equal(sectionTimes('shenzhen')[0][0], '08:30', '深圳第 1 节 08:30 起');
assert.equal(sectionTimes('weihai')[2][0], '10:05', '威海第 3 节 10:05 起');
ok('三校区作息', '本部 08:00 / 深圳 08:30 / 威海 10:05（第 3 节）');

// 校区键归一化：用户/工具传中文或域名都要认。
assert.equal(normalizeCampus('深圳'), 'shenzhen');
assert.equal(normalizeCampus('jw.hitsz.edu.cn'), 'shenzhen');
assert.equal(normalizeCampus('威海校区'), 'weihai');
assert.equal(normalizeCampus('研究生'), 'benbu-grad');
assert.equal(normalizeCampus('随便什么'), 'benbu');
assert.equal(normalizeCampus(undefined), 'benbu');
assert.equal(campusLabel('weihai'), '威海校区');
ok('校区归一化', '深圳/威海/研究生/未知 → 正确键');

// 根地址按 Cookie 域推断。
assert.equal(resolveShenzhenBase([{ name: 'a', domain: 'jw.hitsz.edu.cn' }]), 'https://jw.hitsz.edu.cn');
assert.equal(resolveShenzhenBase([{ name: 'a', domain: 'jw-hitsz-edu-cn.hitsz.edu.cn' }]), 'https://jw-hitsz-edu-cn.hitsz.edu.cn');
assert.equal(resolveWeihaiBase([{ name: 'a', domain: 'webvpn.hitwh.edu.cn' }]), CAMPUS_PROFILES.weihai.base === 'http://jwts.hitwh.edu.cn'
  ? 'https://webvpn.hitwh.edu.cn/http/77726476706e69737468656265737421fae0558f693861446900c7a99c406d3667'
  : 'x');
assert.equal(resolveWeihaiBase([{ name: 'a', domain: 'jwts.hitwh.edu.cn' }]), 'http://jwts.hitwh.edu.cn');
ok('根地址推断', '深圳直连/代理、威海直连/反代 四种都对');

// 节次换算：11:45 结束不该把第 6 节算进来。
const benbu = sectionTimes('benbu');
assert.equal(sectionIndexAt(benbu, '10:00'), 3, '10:00 是第 3 节');
assert.equal(sectionSpanAt(benbu, '10:00', '11:45'), 2, '第 3-4 节，共 2 节');
assert.equal(sectionSpanAt(benbu, '10:00', '10:50'), 1, '10:50 结束只有第 3 节');
assert.equal(sectionIndexAt(benbu, '07:00'), 1, '早于第 1 节算第 1 节');
ok('节次换算', '区间/单节/课前 三种边界');

/* --------------------------------------------------- 2. 深圳：解析器 */

const szTermsBody = JSON.stringify({
  content: [
    { XN: '2026-2027', XQ: '1', XQMC: '秋季', SFDQXQ: '0' },
    { XN: '2025-2026', XQ: '2', XQMC: '春季', SFDQXQ: '1' },
    { XN: '2025-2026', XQ: '1', XQMC: '秋季', SFDQXQ: '0' },
  ],
});
const szTerms = sz.parseTerms(szTermsBody);
assert.equal(szTerms.length, 3, '深圳学期应解析出 3 条');
assert.equal(szTerms[1].code, '2025-20262', '学期代码是 学年+学期位');
assert.equal(szTerms[1].current, true, 'SFDQXQ=1 是当前学期');
assert.equal(szTerms[1].label, '2025-2026 春季');
ok('深圳 · 学期', szTerms.map((t) => `${t.code}${t.current ? '*' : ''}`).join(' / '));

// 课表：一行一个时间块，元数据从已选课程来。
const szSubjects = sz.parseSubjects(JSON.stringify({
  yxkcList: [{ rwh: '2025-2026-2-CS1001-001', kcdm: 'CS1001', kcmc: '数据结构', dgjsmc: '张老师', xf: '3.5', kcxzmc: '必修' }],
}));
assert.equal(szSubjects.length, 1, '已选课程 1 门');
assert.equal(szSubjects[0].teacher, '张老师');
assert.equal(szSubjects[0].credit, '3.5');
ok('深圳 · 已选课程', `${szSubjects[0].name} / ${szSubjects[0].teacher} / ${szSubjects[0].credit} 学分`);

const szTable = sz.parseTimetable(JSON.stringify({
  content: [
    { KSJC: 1, JSJC: 2, XQJ: 1, ZC: '0111111111110000', RWH: '2025-2026-2-CS1001-001', SKSJ: '数据结构<br>[张老师]<br>[1-11周]<br>[A309]' },
    { KSJC: 3, JSJC: 4, XQJ: 3, ZC: '0111111111110000', RWH: '2025-2026-2-MA2001-001', SKSJ: '高等数学<br>[李老师]<br>[1-11周]<br>[B201]' },
  ],
}), szSubjects, 'shenzhen');
assert.equal(szTable.length, 2, '两节课');
assert.equal(szTable[0].dayOfWeek, 1);
assert.equal(szTable[0].beginSection, 1);
assert.equal(szTable[0].sectionCount, 2, '第 1-2 节');
assert.equal(szTable[0].startTime, '08:30', '深圳第 1 节 08:30');
assert.equal(szTable[0].endTime, '10:15', '深圳第 2 节 10:15 结束');
assert.equal(szTable[0].teacher, '张老师');
assert.equal(szTable[0].classroom, 'A309');
assert.deepEqual(szTable[0].weeks.slice(0, 3), [1, 2, 3], '位串周次');
ok('深圳 · 课表', `${szTable.length} 节 · 08:30-10:15 · 第 ${szTable[0].weeks.length} 周`);

// 考试：ISO 日期 + 时段，节次按深圳作息算。
const szExams = sz.parseExams(JSON.stringify({
  content: [
    { KCMC: '高等数学', KSRQ: '2026-01-12T00:00:00+08:00', KSJTSJ: '09:25-11:25', KSSJDMC: '期末考试', JXLMC: '教学楼T2', JXCDMC: 'A309', ZWH: '37' },
    { KCMC: '数据结构', KSRQ: '2026-01-15', KSJTSJ: '14:00-16:00', JXLMC: '教学楼T3', JXCDMC: 'B101' },
  ],
}), '2025-20262', 'shenzhen');
assert.equal(szExams.length, 2);
assert.equal(szExams[0].date, '2026-01-12', 'ISO 时间戳取日期');
assert.equal(szExams[0].start, '09:25');
assert.equal(szExams[0].beginSection, 2, '09:25 落在深圳第 2 节');
assert.equal(szExams[0].room, '教学楼T2 A309');
assert.equal(szExams[0].seat, '37');
ok('深圳 · 考试', `${szExams[0].date} ${szExams[0].start} 第 ${szExams[0].beginSection} 节起 · ${szExams[0].room}`);

// 成绩：期末 + 期中两条接口，字段名对齐上游。
const szScores = sz.parseScores(JSON.stringify({
  code: 0,
  content: {
    list: [
      { kcdm: 'CS1001', kcmc: '数据结构', xf: '3.5', xscj: '88', kcxz: '必修', kclb: '专业基础', xnxqmc: '2025-2026 春季' },
      { kcdm: 'MA2001', kcmc: '高等数学', xf: '5', xscj: '未录入' },
    ],
  },
}), '2025-2026 春季');
assert.equal(szScores.length, 1, '「未录入」不算成绩');
assert.equal(szScores[0].score, '88');
assert.equal(szScores[0].credit, '3.5');
assert.equal(szScores[0].termLabel, '2025-2026 春季');
ok('深圳 · 成绩', `${szScores[0].name} ${szScores[0].score} / ${szScores[0].credit} 学分`);

// GPA：字段名与 ScoreSummaryParser.shenzhenKeys 一致。
const szGpa = sz.parseGpa(JSON.stringify({ content: { PJXFJ: '89.6', GPA: '3.62', PJXFJ_PM: '15', ZRS: '612', HDXF: '88' } }));
assert.equal(szGpa.weightedAverage, '89.6');
assert.equal(szGpa.gpa, '3.62');
assert.equal(szGpa.rank, '15');
assert.equal(szGpa.rankTotal, '612');
assert.equal(sz.parseGpa(JSON.stringify({ content: {} })), null, '全空时返回 null 而不是空对象');
ok('深圳 · GPA', `${szGpa.weightedAverage} / GPA ${szGpa.gpa} / 排名 ${szGpa.rank}/${szGpa.rankTotal}`);

// 会话失效的三种形状都要认出来。
assert.equal(sz.isExpiredBody(JSON.stringify({ code: 401 })), true, 'JSON code 401');
assert.equal(sz.isExpiredBody(JSON.stringify({ code: 2005, message: 'synthetic' })), true, 'JSON code 2005');
assert.equal(sz.isExpiredBody(JSON.stringify({ code: 0, content: [] })), false, '正常空结果不算失效');
assert.equal(sz.isExpiredBody('<html>未登录，请重新登录</html>'), true, 'HTML 登录页');
assert.equal(sz.isLoginLocation('/authentication/require'), true);
assert.equal(sz.isLoginLocation('https://ids.hitsz.edu.cn/authserver/login?x=1'), true);
assert.equal(sz.isLoginLocation('/xszykb/queryxszykb'), false, '业务路径不是登录页');
ok('深圳 · 会话判定', 'code 401/2005 · 登录页文案 · 认证落点');

/* --------------------------------------------------- 3. 威海：解析器 */

const whTermsHtml = `<select name="xnxq">
  <option value="2025-20262" selected>2025-2026学年第二学期</option>
  <option value="2025-20261">2025-2026学年第一学期</option>
  <option value="">春季学期</option>
  <option value="2024-20252">2024-2025学年第二学期</option>
</select>`;
const whTerms = wh.parseTerms(whTermsHtml);
/**
 * 三条，不是四条：`<option value="">春季学期</option>` 既没有学年也没有学期位，
 * **推不出**它属于哪一年。这里刻意保留这个行为 —— 猜一个年份会造出一条
 * 不存在的学期，用户选中后读到的是空课表，比「少一条」难排查得多。
 */
assert.equal(whTerms.length, 3, '无 value 且文案里没有学年的 option 应被跳过');
assert.equal(whTerms[0].code, '2025-20262');
assert.equal(whTerms[0].current, true);
assert.ok(whTerms.every((t) => /^\d{4}-\d{4}\d+$/.test(t.code)), '每个学期代码都应是 学年+学期位');
ok('威海 · 学期', whTerms.map((t) => `${t.code}${t.current ? '*' : ''}`).join(' / '));

// 但文案里**带学年**的空 value 要能推出来（历史页面确实这样写）。
const whTermsLabelOnly = wh.parseTerms(`<select name="xnxq">
  <option value="">2025-2026学年第二学期</option>
</select>`);
assert.equal(whTermsLabelOnly.length, 1, '文案带学年时应能推断');
assert.equal(whTermsLabelOnly[0].code, '2025-20262');
ok('威海 · 学期（文案推断）', whTermsLabelOnly[0].code);

// 考试时间：括号里的「第10周」不能被抓成时刻。
const whWhen = wh.parseExamWhen('2026年05月14日(第10周     星期四)14:00-16:00');
assert.deepEqual(whWhen, { date: '2026-05-14', start: '14:00', end: '16:00' });
const whWhenNoParen = wh.parseExamWhen('2026-05-14 08:00-09:40');
assert.equal(whWhenNoParen.start, '08:00');
ok('威海 · 考试时间', '括号内周次不干扰时刻解析');

// 考试表：6 列，第 1 列序号。
const whExamHtml = `<table class="bot_line">
  <tr><td>序号</td><td>课程名称</td><td>课程号</td><td>考试地点</td><td>座位号</td><td>考试时间</td></tr>
  <tr><td>1</td><td>高等数学</td><td>MA1</td><td>主楼A203</td><td>12</td><td>2026年05月14日(第10周 星期四)14:00-16:00</td></tr>
</table>`;
const whExams = wh.parseExams(whExamHtml, '期末', '2025-20262', 'weihai');
assert.equal(whExams.length, 1);
assert.equal(whExams[0].name, '高等数学');
assert.equal(whExams[0].room, '主楼A203');
assert.equal(whExams[0].seat, '12');
assert.equal(whExams[0].type, '期末');
assert.equal(whExams[0].beginSection, 5, '威海 14:00 是第 5 节');
ok('威海 · 考试', `${whExams[0].date} ${whExams[0].start} 第 ${whExams[0].beginSection} 节 · ${whExams[0].room}`);

// 「暂无」是权威空结果；认不出的结构要返回 null（不能谎称没考试）。
assert.deepEqual(wh.parseExams('<div>暂无考试安排</div>', '期末'), [], '明确「暂无」→ 空数组');
assert.equal(wh.parseExams('<div>别的什么</div>', '期末'), null, '认不出结构 → null');
ok('威海 · 空与认不出', '「暂无」= 空数组；结构不明 = null');

// 登录页判定：只看正文证据。
assert.equal(wh.looksLikeLoginPage('<input type="password" name="pwd">'), true);
assert.equal(wh.looksLikeLoginPage('<html>正常页面里的 login 字样</html>'), false, '单词 login 不算登录页');
ok('威海 · 登录页判定', '密码框/认证文案才算');

/* ------------------------------------ 4. 端到端：本地假教务（真发请求） */

/** 假教务的状态：由每个用例设置。 */
const fake = {
  /** 'ok' | 'expired' | 'redirect-login' | 'network' */
  mode: 'ok',
  /** 记录收到的请求，供断言检查请求头与路径。 */
  log: [],
};

const szServer = createServer((req, res) => {
  const url = new URL(req.url, 'http://local');
  fake.log.push({ path: url.pathname, method: req.method, headers: req.headers });
  if (fake.mode === 'redirect-login') {
    res.writeHead(302, { location: '/authentication/require' });
    res.end();
    return;
  }
  if (fake.mode === 'expired') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 401, message: '未登录' }));
    return;
  }
  const send = (payload) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  switch (url.pathname) {
    case '/component/queryXnxq':
      send({ content: [{ XN: '2025-2026', XQ: '2', XQMC: '春季', SFDQXQ: '1' }] });
      return;
    case '/xszykb/queryxszykbzong':
      send({ content: [{ KSJC: 1, JSJC: 2, XQJ: 2, ZC: '0111111111110000', RWH: 'T-1', SKSJ: '线性代数<br>[王老师]<br>[C305]' }] });
      return;
    case '/Xsxk/queryYxkc':
      send({ yxkcList: [{ rwh: 'T-1', kcdm: 'MA2', kcmc: '线性代数', dgjsmc: '王老师', xf: '4' }] });
      return;
    case '/kscxtj/queryXsksByxh':
      send({ content: [{ KCMC: '线性代数', KSRQ: '2026-01-20', KSJTSJ: '14:00-16:00', JXLMC: 'T2', JXCDMC: 'C305' }] });
      return;
    case '/cjgl/grcjcx/grcjcx':
      send({ code: 0, content: { list: [{ kcmc: '线性代数', xscj: '91', xf: '4', xnxqmc: '2025-2026 春季' }] } });
      return;
    case '/cjgl/grcjcx/qzcjcx':
      send({ code: 0, content: { list: [{ kcmc: '线性代数', xscj: '85' }] } });
      return;
    case '/cjgl/grcjcx/getgpa':
      send({ content: { PJXFJ: '90.2', GPA: '3.7', PJXFJ_PM: '9', ZRS: '400' } });
      return;
    default:
      res.writeHead(404);
      res.end('nope');
  }
});

const whServer = createServer((req, res) => {
  const url = new URL(req.url, 'http://local');
  const body = [];
  req.on('data', (chunk) => body.push(chunk));
  req.on('end', () => {
    fake.log.push({ path: url.pathname, method: req.method, headers: req.headers, form: Buffer.concat(body).toString() });
    if (fake.mode === 'redirect-login') {
      // 永远跳回自己：模拟「WebVPN 把加密路径 302 回 /login」的环。
      res.writeHead(302, { location: '/kbcx/queryGrkb' });
      res.end();
      return;
    }
    if (fake.mode === 'expired') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><body><form><input type="password" name="password"></form>用户登录</body></html>');
      return;
    }
    const send = (html) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    };
    if (url.pathname === '/kbcx/queryGrkb') {
      send(`<html><select name="xnxq">
        <option value="2025-20262" selected>2025-2026学年第二学期</option>
      </select>
      <table class="addlist_01">
        <tr><td>时段</td><td>节次</td><td>周一</td><td>周二</td><td>周三</td><td>周四</td><td>周五</td><td>周六</td><td>周日</td></tr>
        <tr><td>上午</td><td>第1,2节</td><td>大学物理<br>赵老师[1-16]周主楼A101</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
      </table></html>`);
      return;
    }
    if (url.pathname === '/kscx/queryKcForXs') {
      const form = Buffer.concat(body).toString();
      /**
       * 只有「期末（01）」发布了考试，其余两类回「暂无」——
       * 这与真实情况一致，也正好验证「三类都查、互不覆盖」：
       * 若实现把三类合并时按类型去重错了，这里会读出 3 场而不是 1 场。
       */
      if (!form.includes('kssjd=01')) {
        send('<html><div>暂无考试安排</div></html>');
        return;
      }
      send(`<html><table class="bot_line">
        <tr><td>序号</td><td>课程</td><td>课号</td><td>地点</td><td>座位</td><td>时间</td></tr>
        <tr><td>1</td><td>大学物理</td><td>PH1</td><td>主楼A101</td><td>7</td><td>2026年05月20日(第12周 星期三)14:00-16:00</td></tr>
      </table></html>`);
      return;
    }
    if (url.pathname === '/cjcx/queryQmcj') {
      send(`<html><table>
        <tr><th>课程名称</th><th>学分</th><th>总成绩</th><th>学年学期</th></tr>
        <tr><td>大学物理</td><td>4</td><td>86</td><td>2025-2026春季</td></tr>
      </table></html>`);
      return;
    }
    res.writeHead(404);
    res.end('nope');
  });
});

await new Promise((resolve) => szServer.listen(0, '127.0.0.1', resolve));
await new Promise((resolve) => whServer.listen(0, '127.0.0.1', resolve));
const szBase = `http://127.0.0.1:${szServer.address().port}`;
const whBase = `http://127.0.0.1:${whServer.address().port}`;

try {
  /* --- 深圳：完整一次 --- */
  fake.mode = 'ok';
  fake.log = [];
  const szResult = await fetchRegistrar({
    cookies: [{ name: 'SESSION', value: 'x', domain: 'jw-hitsz-edu-cn.hitsz.edu.cn', path: '/' }],
    campus: 'shenzhen',
    base: szBase,
  });
  assert.equal(szResult.ok, true, `深圳导入应成功，实际 ${szResult.reason ?? ''} ${szResult.message ?? ''}`);
  assert.equal(szResult.campus, 'shenzhen');
  assert.equal(szResult.term, '2025-20262');
  assert.equal(szResult.courses.length, 1, '一节理论课');
  assert.equal(szResult.courses[0].name, '线性代数');
  assert.equal(szResult.courses[0].teacher, '王老师');
  assert.equal(szResult.courses[0].dayOfWeek, 2);
  assert.equal(szResult.courses[0].startTime, '08:30', '深圳作息');
  assert.equal(szResult.exams.length, 1, '一场考试');
  assert.equal(szResult.exams[0].beginSection, 5, '深圳 14:00 是第 5 节');
  assert.equal(szResult.scores.length, 1, '一条成绩');
  assert.equal(szResult.scores[0].midterm, '85', '期中从 qzcjcx 补上');
  assert.equal(szResult.scoreSummary?.weightedAverage, '90.2', 'GPA 汇总');
  ok('深圳 · 端到端', `${szResult.courses.length} 节 / ${szResult.exams.length} 场 / ${szResult.scores.length} 条`);

  // 请求头：新教务按 RoleCode / X-Requested-With 分流，缺了会回登录页。
  const szReq = fake.log.find((row) => row.path === '/xszykb/queryxszykbzong');
  assert.equal(szReq.method, 'POST', '课表接口是 POST');
  assert.equal(String(szReq.headers.rolecode), '01', 'RoleCode 必须是 01（学生）');
  assert.equal(String(szReq.headers['x-requested-with']), 'XMLHttpRequest');
  assert.ok(String(szReq.headers.referer ?? '').includes('/authentication/main'), 'Referer 指教务首页');
  ok('深圳 · 请求头', 'RoleCode 01 + XHR + Referer');

  // 302 到认证页 = 会话失效（不能当成数据继续解析）。
  fake.mode = 'redirect-login';
  fake.log = [];
  const szRedirect = await fetchRegistrar({
    cookies: [{ name: 'SESSION', value: 'x', domain: 'jw-hitsz-edu-cn.hitsz.edu.cn', path: '/' }],
    campus: 'shenzhen',
    base: szBase,
  });
  assert.equal(szRedirect.ok, false);
  assert.equal(szRedirect.reason, 'session-expired', `302 到认证页应判 session-expired，实际 ${szRedirect.reason}`);
  ok('深圳 · 302 判活', szRedirect.reason);

  // JSON 里的 401 也要判成会话失效。
  fake.mode = 'expired';
  fake.log = [];
  const szExpired = await fetchRegistrar({
    cookies: [{ name: 'SESSION', value: 'x', domain: 'jw-hitsz-edu-cn.hitsz.edu.cn', path: '/' }],
    campus: 'shenzhen',
    base: szBase,
  });
  assert.equal(szExpired.ok, false);
  assert.equal(szExpired.reason, 'session-expired');
  ok('深圳 · JSON 401', szExpired.reason);

  // 没有 Cookie：不能发请求，直接给 no-cookie。
  const szNoCookie = await fetchRegistrar({ cookies: [], campus: 'shenzhen', base: szBase });
  assert.equal(szNoCookie.ok, false);
  assert.equal(szNoCookie.reason, 'no-cookie');
  ok('深圳 · 空会话', szNoCookie.reason);

  /* --- 威海：完整一次 --- */
  fake.mode = 'ok';
  fake.log = [];
  const whResult = await fetchRegistrar({
    cookies: [{ name: 'JSESSIONID', value: 'x', domain: 'jwts.hitwh.edu.cn', path: '/' }],
    campus: 'weihai',
    base: whBase,
  });
  assert.equal(whResult.ok, true, `威海导入应成功，实际 ${whResult.reason ?? ''} ${whResult.message ?? ''}`);
  assert.equal(whResult.campus, 'weihai');
  assert.equal(whResult.term, '2025-20262');
  assert.equal(whResult.courses.length, 1, '一节理论课');
  assert.equal(whResult.courses[0].name, '大学物理');
  assert.equal(whResult.courses[0].teacher, '赵老师');
  assert.equal(whResult.courses[0].startTime, '08:00');
  assert.equal(whResult.courses[0].endTime, '09:45');
  assert.equal(whResult.exams.length, 1, '一场考试');
  assert.equal(whResult.exams[0].beginSection, 5, '威海 14:00 是第 5 节');
  assert.equal(whResult.scores.length, 1, '一条成绩');
  assert.equal(whResult.scores[0].score, '86');
  assert.equal(whResult.scoreSummary, undefined, '威海没有 /xfj，不编造汇总');
  ok('威海 · 端到端', `${whResult.courses.length} 节 / ${whResult.exams.length} 场 / ${whResult.scores.length} 条`);

  // 威海的课表请求必须带 xnxq —— 不带就读到教务默认学期，可能不是用户要的那个。
  const whTable = fake.log.find((row) => row.path === '/kbcx/queryGrkb' && String(row.form ?? '').includes('xnxq='));
  assert.ok(whTable !== undefined, '课表请求应带 xnxq');
  ok('威海 · 课表参数', 'xnxq 已带上');

  /**
   * 重定向成环也要报会话失效，而不是抛「程序错误」。
   *
   * 威海被弹回登录页时恰好是一条长跳转链（WebVPN `/login` → CAS →
   * `/login?cas_login=true` → …）。`request()` 在超过 8 跳时会抛，
   * 若不在这一层降级，用户看到的是「导入出错」而不是「请重新登录」。
   */
  fake.mode = 'redirect-login';
  fake.log = [];
  const whLoop = await fetchRegistrar({
    cookies: [{ name: 'JSESSIONID', value: 'x', domain: 'jwts.hitwh.edu.cn', path: '/' }],
    campus: 'weihai',
    base: whBase,
  });
  assert.equal(whLoop.ok, false, '跳转成环不能抛，要回失败结果');
  assert.equal(whLoop.reason, 'session-expired', `跳转成环应判 session-expired，实际 ${whLoop.reason}`);
  ok('威海 · 跳转成环', whLoop.reason);

  // 登录页（有密码框）= 会话失效。
  fake.mode = 'expired';
  fake.log = [];
  const whExpired = await fetchRegistrar({
    cookies: [{ name: 'JSESSIONID', value: 'x', domain: 'jwts.hitwh.edu.cn', path: '/' }],
    campus: 'weihai',
    base: whBase,
  });
  assert.equal(whExpired.ok, false);
  assert.equal(whExpired.reason, 'session-expired', `登录页应判 session-expired，实际 ${whExpired.reason}`);
  ok('威海 · 登录页判活', whExpired.reason);

  /* --- 本部回归：换校区不能把本部带崩 --- */
  const benbuFail = await fetchRegistrar({ cookies: [], campus: 'benbu' });
  assert.equal(benbuFail.ok, false);
  assert.equal(benbuFail.reason, 'no-cookie', '本部空会话仍是 no-cookie');
  ok('本部 · 回归', benbuFail.reason);

  // 未知校区不抛异常，回落本部。
  const unknown = await fetchRegistrar({ cookies: [], campus: '火星校区' });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reason, 'no-cookie');
  ok('未知校区 · 回落', '不抛异常');
} finally {
  await new Promise((resolve) => szServer.close(resolve));
  await new Promise((resolve) => whServer.close(resolve));
}

/* --------------------------------------------- 5. 时间重算（跨校区） */

const retimed = retime([
  { beginSection: 3, sectionCount: 2, startTime: '', endTime: '' },
], 'shenzhen', 'course');
assert.equal(retimed[0].startTime, '10:30', '深圳第 3 节 10:30');
assert.equal(retimed[0].endTime, '12:15', '深圳第 4 节 12:15 结束');
const retimedWh = retime([{ beginSection: 3, sectionCount: 2, startTime: '', endTime: '' }], 'weihai', 'course');
assert.equal(retimedWh[0].startTime, '10:05', '威海第 3 节 10:05');
assert.equal(retimedWh[0].endTime, '11:50', '威海第 4 节 11:50 结束');
ok('时间重算', '同一门课在深圳/威海得到不同起止时间');

const examRetime = retime([{ start: '14:00', end: '16:00', beginSection: 0, sectionCount: 0 }], 'weihai', 'exam');
assert.equal(examRetime[0].beginSection, 5);
assert.equal(examRetime[0].sectionCount, 3, '14:00-16:00 在威海跨 3 节（14:00/14:55/16:05 起）');
ok('考试重算', `威海 14:00-16:00 → 第 ${examRetime[0].beginSection} 节起 ${examRetime[0].sectionCount} 节`);

console.log(results.map((line) => `  · ${line}`).join('\n'));
console.log(`\n✓ 多校区自检：${results.length} 项通过 / 0 失败`);
