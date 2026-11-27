/**
 * people.js — 贡献者注册表与积分
 *
 * 两条约束决定了这里的写法：
 *
 * 1. 身份用「自由昵称 + 可选 GitHub」，不绑账号系统。所以人不能从 commit 里推，
 *    必须有一张显式的注册表（data/people.json），条目上只写 id。改名时改注册表，
 *    历史数据一行不用动。
 *
 * 2. 积分不在数据里存快照。分数是「定价表 × 事实」的函数：事实写在条目的 credits 里，
 *    定价表在这里。改一次定价，所有人的分数立刻跟着变，不会出现两个数字打架。
 */

/**
 * 定价表。与 docs/03-贡献与审核规则.md §4 必须一致——改了先改文档。
 *
 * 排序本身在传递价值观：校验(20) > 新增(10)，补证据比堆数据值钱。
 */
export const PRICING = {
  author: { label: '新增条目', points: 10 },
  verify: { label: '补出处 / 校验', points: 20 },
  correct: { label: '纠错', points: 30 },
  curate: { label: '策展', points: 50 },
};

/** AI 预审直发的条目三折：没经过人眼，不该拿满 */
export const AI_AUTHOR_POINTS = 3;

export const ROLE_LABEL = {
  author: '新增',
  verify: '补证',
  correct: '纠错',
  curate: '策展',
};

export async function loadPeople(base = '../data') {
  const res = await fetch(`${base}/people.json`, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`people.json HTTP ${res.status}`);
  const payload = await res.json();
  const people = payload.people || [];
  return {
    list: people,
    byId: new Map(people.map((p) => [p.id, p])),
    // 系统身份（AI 起草、早期迁移）不开个人主页，只在条目上交代来源
    humans: people.filter((p) => !p.system),
  };
}

/**
 * 一条 credit 值多少分。
 *
 * author 分三档，判据是「有没有一个人为这条内容负责」：
 *   - 系统身份起草（by=ai-collab）→ 0 分。AI 不是主体，给它积分没有意义；
 *     要等到有真人认领、在 credits 里补上自己那条 author，才开始计分。
 *   - 真人提交、AI 预审直发 → 3 分（三折，未经人眼）。
 *   - 真人提交、人工复核通过 → 10 分。
 *
 * 校验/纠错/策展不看这些：那是真人做的动作，直接按定价表给。
 */
export function creditPoints(credit, ev, opts = {}) {
  const role = credit.role;
  if (role === 'author') {
    if (opts.system) return 0;
    return ev?.provenance?.ai_assisted ? AI_AUTHOR_POINTS : PRICING.author.points;
  }
  return PRICING[role]?.points || 0;
}

/**
 * 聚合某个人的全部贡献。
 *
 * 返回的 ledger 是流水账（每条一行，带角色与日期），页面直接照它渲染；
 * totals 是分项积分，用来画那几根条。
 */
export function personRecord(events, personId, opts = {}) {
  const ledger = [];          // { ev, role, at, note, points }
  const totals = { author: 0, verify: 0, correct: 0, curate: 0 };
  const counts = { author: 0, verify: 0, correct: 0, curate: 0 };
  const touched = new Set();

  for (const ev of events) {
    for (const c of ev.credits || []) {
      if (c.by !== personId) continue;
      const pts = creditPoints(c, ev, opts);
      const role = c.role in totals ? c.role : 'author';
      totals[role] += pts;
      counts[role] += 1;
      touched.add(ev.id);
      ledger.push({ ev, role, at: c.at || '', note: c.note || '', points: pts });
    }
  }

  ledger.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  const score = Object.values(totals).reduce((s, n) => s + n, 0);
  return {
    ledger,
    totals,
    counts,
    score,
    eventIds: touched,
    events: [...touched].map((id) => events.find((e) => e.id === id)).filter(Boolean),
  };
}

/** 榜首用：按总分排序的真人列表（不含系统身份） */
export function leaderboard(events, humans) {
  return humans
    .map((p) => ({ person: p, ...personRecord(events, p.id, { system:!!p.system }) }))
    .sort((a, b) => b.score - a.score || a.person.name.localeCompare(b.person.name));
}
