/* Logica aplicației de sală. Rulează pe server (Node) și în demo-ul din browser.
   route(db, req, ctx) -> { status, data, session? }  ·  jobs(db, ctx) rulează la fiecare minut pe server. */
(function (root, f) { if (typeof module === 'object' && module.exports) module.exports = f(); else root.GymCore = f(); })(this, function () {
  'use strict';
  const clean = (s, n = 200) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
  const text = (s, n = 2000) => String(s == null ? '' : s).replace(/\r/g, '').trim().slice(0, n);
  const num = (v, min = -1e9, max = 1e9) => { const x = Number(String(v).replace(',', '.')); return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : null; };
  const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const diff = (a, b) => Math.round((Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / 864e5);
  const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
  const phoneKey = (p) => { let d = String(p || '').replace(/\D/g, ''); if (d.startsWith('0040')) d = '0' + d.slice(4); else if (d.startsWith('40') && d.length === 11) d = '0' + d.slice(2); else if (d.length === 9 && !d.startsWith('0')) d = '0' + d; return d; };
  const ok = (data, status = 200, extra) => Object.assign({ status, data }, extra || {});
  const no = (status, error) => ({ status, data: { error } });
  const monthOf = (d) => d.slice(0, 7);
  const mondayOf = (d) => { const x = new Date(d + 'T12:00:00Z'); const w = (x.getUTCDay() + 6) % 7; return add(d, -w); };
  const hashStr = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

  /* ---------- abonament ---------- */
  function subOf(db, m, t) {
    const s = m.sub || {}, plan = db.plans.find((p) => p.id === s.planId) || null;
    if (!s.end) return { state: 'none', daysLeft: null, plan, start: null, end: null };
    const left = diff(s.end, t);
    return { state: left < 0 ? 'expired' : left <= 3 ? 'expiring' : 'active', daysLeft: left, plan, start: s.start, end: s.end };
  }
  /* ---------- activitate, serii, insigne, puncte ---------- */
  function activeDays(m) { const s = new Set([...(m.checkins || []), ...(m.workouts || []).map((w) => w.date), ...Object.keys(m.challenges || {}).filter((k) => m.challenges[k])]); return s; }
  function lastActive(m) { const all = [...(m.checkins || []), ...(m.workouts || []).map((w) => w.date)].sort(); return all[all.length - 1] || null; }
  function streak(m, t) { const s = activeDays(m); let d = s.has(t) ? t : add(t, -1), n = 0; while (s.has(d)) { n++; d = add(d, -1); } return n; }
  function maxStreak(m) { const days = [...activeDays(m)].sort(); let best = 0, cur = 0, prev = null; for (const d of days) { cur = prev && diff(d, prev) === 1 ? cur + 1 : 1; best = Math.max(best, cur); prev = d; } return best; }
  const okW = (w) => w.valid !== false; // antrenamentele făcute prea repede se salvează, dar nu dau puncte
  const WO_GAP = 35; // secunde minime între două serii bifate (o serie + pauză reală)
  function woRules(db) { const st = db.settings; return { min: st.woMin === undefined ? 40 : st.woMin, checkin: st.woCheckin !== false }; }
  function woState(db, m, t, ctx) {
    const w = m.wo; if (!w) return null; const R = woRules(db), el = Math.floor((Date.parse(ctx.nowISO()) - w.at) / 1000);
    return { id: w.id, elapsed: el, minSec: R.min * 60, needTicks: Math.max(3, Math.ceil(w.planned * 0.6)), ticks: w.ticks.map((x) => x.key), gap: WO_GAP, needCheckin: R.checkin && !(m.checkins || []).includes(t) };
  }
  function woCheck(db, m, t, ctx, w) {
    const R = woRules(db);
    if (!w) return { ok: false, why: 'Antrenamentul nu a fost pornit din aplicație.' };
    const el = (Date.parse(ctx.nowISO()) - w.at) / 6e4, need = Math.max(3, Math.ceil(w.planned * 0.6));
    if (el < R.min) return { ok: false, why: `A durat ${Math.max(1, Math.round(el))} min. Punctele se dau de la ${R.min} min.` };
    if (w.ticks.length < need) return { ok: false, why: `Ai bifat ${w.ticks.length} serii din minimum ${need}.` };
    if (R.checkin && !(m.checkins || []).includes(t)) return { ok: false, why: 'Nu ai făcut check-in azi la sală (scanează afișul de la intrare).' };
    if ((m.workouts || []).some((x) => x.date === t && x.valid !== false)) return { ok: false, why: 'Ai primit deja punctele pentru un antrenament azi.' };
    return { ok: true };
  }
  function trainDays(m) { return new Set([...(m.checkins || []), ...(m.workouts || []).filter(okW).map((w) => w.date)]); }
  function weekCount(m, t) { const mon = mondayOf(t); return [...trainDays(m)].filter((d) => d >= mon && d <= t).length; }
  function goalWeeks(m) { const g = m.weekGoal || 3, by = {}; for (const d of trainDays(m)) { const k = mondayOf(d); by[k] = (by[k] || 0) + 1; } return Object.values(by).filter((n) => n >= g).length; }
  const BADGES = [
    ['first', '🔥', 'Primul pas', 'Primul antrenament înregistrat', (m) => trainDays(m).size >= 1],
    ['w10', '💪', '10 antrenamente', 'Ai venit de 10 ori', (m) => trainDays(m).size >= 10],
    ['w50', '🏋️', '50 antrenamente', 'Jumătate de sută!', (m) => trainDays(m).size >= 50],
    ['w100', '👑', '100 antrenamente', 'Legendă a sălii', (m) => trainDays(m).size >= 100],
    ['s3', '⚡', '3 zile la rând', 'Activ 3 zile consecutive', (m) => maxStreak(m) >= 3],
    ['s7', '🌟', 'O săptămână fără pauză', 'Activ 7 zile consecutive', (m) => maxStreak(m) >= 7],
    ['week', '🎯', 'Săptămâna perfectă', 'Ai atins obiectivul săptămânal', (m) => goalWeeks(m) >= 1],
    ['month', '🏆', 'Lună de foc', 'Obiectivul atins 4 săptămâni', (m) => goalWeeks(m) >= 4],
    ['ch10', '✅', '10 provocări', '10 provocări zilnice bifate', (m) => Object.values(m.challenges || {}).filter(Boolean).length >= 10],
    ['weigh', '⚖️', 'Prima cântărire', 'Ți-ai notat greutatea', (m) => (m.weights || []).length >= 1],
    ['photo', '📸', 'Primul progres foto', 'Ai salvat o poză de progres', (m) => (m.photos || []).length >= 1],
    ['loyal', '💎', 'Membru fidel', '3 luni cu noi', (m, t) => m.createdAt && diff(t, m.createdAt) >= 90],
  ];
  function badgesOf(m, t) { return BADGES.map(([id, icon, name, desc, fn]) => ({ id, icon, name, desc, earned: !!fn(m, t) })); }
  function pointsOf(db, m, t) {
    const earned = (m.workouts || []).filter(okW).length * 10 + (m.checkins || []).length * 5 + Object.values(m.challenges || {}).filter(Boolean).length * 5 + badgesOf(m, t).filter((b) => b.earned).length * 50;
    const spent = db.redemptions.filter((r) => r.memberId === m.id && r.status !== 'refuzat').reduce((a, r) => a + r.points, 0);
    const lost = m.ptsLost || 0, x = ptsExpiry(db, m);
    return { earned, spent, lost, balance: Math.max(0, earned - spent - lost), expireAt: x ? x.deadline : null, lostLog: (m.ptsLostLog || []).filter((l) => !l.restored).slice(-3) };
  }
  /* ---------- Fidelitate (Empire Loyalty): reducere la reînnoire după vechime ---------- */
  // Nivelul vine din vechimea fără pauză (abonamentul reînnoit la timp) sau din abonamentul cumpărat (3 luni / 6 luni / 1 an).
  // Dacă abonamentul nu e reînnoit în zilele de grație, vechimea se pierde și, odată cu ea, reducerea.
  const LOY_TIERS = [{ k: 't12', months: 12, days: 365, name: 'Aur', icon: '🥇' }, { k: 't6', months: 6, days: 180, name: 'Argint', icon: '🥈' }, { k: 't3', months: 3, days: 90, name: 'Bronz', icon: '🥉' }];
  function loyCfg(db) {
    const L = (db.settings || {}).loyalty || {}, pct = (v, d) => { const x = num(v, 0, 90); return x == null ? d : Math.round(x); };
    return { on: L.on !== false, t3: pct(L.t3, 10), t6: pct(L.t6, 15), t12: pct(L.t12, 20) };
  }
  function loyaltyOf(db, m, t) {
    const c = loyCfg(db); if (!c.on || !m.sub || !m.sub.end) return null;
    const deadline = add(m.sub.end, ptsGrace(db)), alive = t <= deadline;
    const since = m.loyalSince !== undefined ? m.loyalSince : m.sub.start || null;
    const tenure = alive && since ? Math.max(0, diff(t, since)) : 0;
    const plan = db.plans.find((p) => p.id === m.sub.planId), pd = plan ? plan.days || 0 : 0;
    const T = alive ? LOY_TIERS.find((x) => tenure >= x.days || pd >= x.days) : null;
    const tier = T && c[T.k] > 0 ? { k: T.k, name: T.name, icon: T.icon, months: T.months, pct: c[T.k], byPlan: tenure < T.days } : null;
    const N = LOY_TIERS.slice().reverse().find((x) => x.days > (tier ? LOY_TIERS.find((y) => y.k === tier.k).days : 0) && c[x.k] > 0);
    const next = N ? { name: N.name, icon: N.icon, months: N.months, pct: c[N.k], daysTo: Math.max(0, N.days - tenure) } : null;
    const prices = db.plans.filter((p) => p.active !== false && p.price > 0 && p.days >= 28).map((p) => ({ id: p.id, name: p.name, days: p.days, price: p.price, final: tier ? Math.round(p.price * (100 - tier.pct) / 100) : p.price }));
    return { tier, next, tenureDays: tenure, since, end: m.sub.end, deadline, alive, prices, planId: m.sub.planId || null };
  }
  /* ---------- Expirarea punctelor: dacă abonamentul nu e reînnoit la timp, punctele strânse se pierd ---------- */
  // ptsExpire (implicit pornit) și ptsGrace = câte zile după expirarea abonamentului mai are membrul ca să-l reînnoiască (implicit 3)
  const ptsW = (n) => `${n} ${n % 100 >= 20 || (n >= 100 && n % 100 === 0) ? 'de ' : ''}${n === 1 ? 'punct' : 'puncte'}`;
  const ptsGrace = (db) => { const g = Number((db.settings || {}).ptsGrace); return Number.isFinite(g) && g >= 0 ? Math.min(30, Math.round(g)) : 3; };
  function ptsExpiry(db, m) {
    const st = db.settings || {}; if (st.ptsExpire === false || !m.sub || !m.sub.end) return null;
    let deadline = add(m.sub.end, ptsGrace(db));
    // cine avea abonamentul deja expirat când a pornit regula primește și el aceeași perioadă, de la pornire
    if (st.ptsSince && deadline < add(st.ptsSince, ptsGrace(db))) deadline = add(st.ptsSince, ptsGrace(db));
    return { deadline, subEnd: m.sub.end };
  }
  // rulează zilnic: după termen, punctele rămase se pierd (o singură dată pentru fiecare expirare)
  function ptsSweep(db, ctx, m, t) {
    const x = ptsExpiry(db, m); if (!x || t <= x.deadline || m.ptsCheckedEnd === x.subEnd) return false;
    m.ptsCheckedEnd = x.subEnd;
    const bal = pointsOf(db, m, t).balance; if (bal <= 0) return true;
    m.ptsLost = (m.ptsLost || 0) + bal;
    (m.ptsLostLog = m.ptsLostLog || []).push({ id: ctx.uid('pl'), at: t, pts: bal, subEnd: x.subEnd });
    const first = String(m.name || '').split(' ')[0];
    notify(db, ctx, [m], 'Punctele tale au expirat', `${first}, abonamentul tău a expirat pe ${x.subEnd.split('-').reverse().join('.')} și nu a fost reînnoit la timp, așa că ai pierdut ${ptsW(bal)}. Reînnoiește-l și începe să strângi din nou! 💪`, 'abonament');
    return true;
  }
  function dailyFor(db, d) { return db.daily[d] || db.dailyLib[hashStr(d) % db.dailyLib.length]; }
  function weeklyGoals(m, t) {
    const mon = mondayOf(t), inWeek = (d) => d >= mon && d <= t;
    const wk = [...trainDays(m)].filter(inWeek).length, ch = Object.keys(m.challenges || {}).filter((d) => m.challenges[d] && inWeek(d)).length;
    const weighed = (m.weights || []).some((w) => inWeek(w.date));
    return [
      { id: 'train', title: `${m.weekGoal || 3} antrenamente săptămâna asta`, done: wk, target: m.weekGoal || 3, pts: 50 },
      { id: 'chal', title: '5 provocări zilnice bifate', done: Math.min(ch, 5), target: 5, pts: 30 },
      { id: 'weigh', title: 'Cântărește-te o dată', done: weighed ? 1 : 0, target: 1, pts: 10 },
    ];
  }
  /* calorii recomandate (Mifflin-St Jeor) */
  function kcalTarget(m, t) {
    const w = (m.weights || []).slice(-1)[0], kg = w ? w.kg : null;
    if (!kg || !m.height || !m.birth) return null;
    const age = Math.floor(diff(t, m.birth) / 365.25), bmr = 10 * kg + 6.25 * m.height - 5 * age + (m.sex === 'F' ? -161 : 5);
    const tdee = bmr * 1.5, g = (m.goal || '').toLowerCase();
    return Math.round((/slăb|slab|defin/.test(g) ? tdee - 450 : /mas|crest|creșt/.test(g) ? tdee + 300 : tdee) / 10) * 10;
  }

  /* ---------- clasament lunar ---------- */
  const shortName = (n) => { const p = String(n || '').trim().split(/\s+/); return p[0] + (p[1] ? ' ' + p[1][0] + '.' : ''); };
  function monthPts(m, mo) {
    const inM = (d) => d && d.slice(0, 7) === mo;
    return (m.workouts || []).filter((w) => okW(w) && inM(w.date)).length * 10 + (m.checkins || []).filter(inM).length * 5 + Object.keys(m.challenges || {}).filter((d) => m.challenges[d] && inM(d)).length * 5;
  }
  /* ---------- clanuri: echipe de prieteni care strâng puncte împreună ---------- */
  const CLAN_MAX = 15, CLAN_EMO = ['🔥', '💪', '🦁', '🐺', '⚡', '🏆', '👑', '🦅', '🐉', '🚀', '⭐', '🥊'];
  const clanList = (db) => (db.clans = db.clans || []);
  const clanOfM = (db, m) => (m && m.clan ? clanList(db).find((c) => c.id === m.clan) || null : null);
  const clanMembers = (db, c) => db.members.filter((x) => x.clan === c.id);
  function clanCode(db, ctx) { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; for (;;) { let s = ''; for (let i = 0; i < 6; i++) s += A[Math.floor(ctx.rand() * A.length)]; if (!clanList(db).some((c) => c.code === s)) return s; } }
  function clanBoard(db, t) {
    const mo = monthOf(t);
    const rows = clanList(db).map((c) => { const ms = clanMembers(db, c); return { id: c.id, name: c.name, emoji: c.emoji, n: ms.length, pts: ms.reduce((a, x) => a + monthPts(x, mo), 0) }; }).filter((c) => c.n > 0).sort((a, b) => b.pts - a.pts || a.name.localeCompare(b.name));
    rows.forEach((x, i) => (x.rank = i + 1)); return rows;
  }
  function clanSummary(db, m, t) { const c = clanOfM(db, m); if (!c) return null; const r = clanBoard(db, t).find((x) => x.id === c.id); return { id: c.id, name: c.name, emoji: c.emoji, n: r ? r.n : 1, pts: r ? r.pts : 0, rank: r ? r.rank : null, of: clanBoard(db, t).length }; }
  function clanFull(db, m, t) {
    const c = clanOfM(db, m), board = clanBoard(db, t), mo = monthOf(t);
    if (!c) return { clan: null, board: board.slice(0, 10), emojis: CLAN_EMO };
    const ms = clanMembers(db, c); if (!ms.some((x) => x.id === c.owner) && ms[0]) c.owner = ms[0].id;
    const rows = ms.map((x) => ({ id: x.id, name: shortName(x.name), pts: monthPts(x, mo), streak: streak(x, t), here: !!(x.checkins || []).includes(t), owner: x.id === c.owner, me: x.id === m.id })).sort((a, b) => b.pts - a.pts);
    const r = board.find((x) => x.id === c.id) || {};
    return { clan: { id: c.id, name: c.name, emoji: c.emoji, code: c.code, owner: c.owner === m.id, pts: r.pts || 0, rank: r.rank || null, of: board.length, max: CLAN_MAX, shoutedToday: (c.shout || {})[m.id] === t }, members: rows, board: board.slice(0, 10), emojis: CLAN_EMO };
  }
  function boardFor(db, me, t) {
    const mo = monthOf(t);
    const rows = db.members.filter((x) => !x.hideBoard || x.id === me.id).map((x) => ({ id: x.id, name: shortName(x.name), pts: monthPts(x, mo), streak: streak(x, t), hidden: !!x.hideBoard, rk: rankOf(pointsOf(db, x, t).earned).idx })).filter((x) => x.pts > 0 || x.id === me.id).sort((a, b) => b.pts - a.pts || a.name.localeCompare(b.name));
    rows.forEach((x, i) => (x.rank = i + 1));
    const mine = rows.find((x) => x.id === me.id);
    return { month: mo, top: rows.filter((x) => !x.hidden).slice(0, 10).map(({ id, ...x }) => ({ ...x, me: id === me.id })), me: mine ? { rank: mine.hidden ? null : mine.rank, pts: mine.pts } : null, total: rows.length };
  }
  /* ---------- cât de aglomerat e ---------- */
  const hm = (s) => { const [h, mi] = String(s || '0:0').split(':').map(Number); return h * 60 + (mi || 0); };
  function crowdFor(db, t, now) {
    const nowM = hm(now), cur = db.members.filter((m) => (m.ciAt || {})[t] && nowM - hm(m.ciAt[t]) >= 0 && nowM - hm(m.ciAt[t]) <= 90).length;
    const wd = new Date(t + 'T12:00:00Z').getUTCDay(), hours = Array.from({ length: 17 }, (_, i) => ({ h: 6 + i, n: 0 }));
    let weeks = 0;
    for (let k = 1; k <= 8; k++) { const d = add(t, -7 * k); let any = false; for (const m of db.members) { const x = (m.ciAt || {})[d]; if (x) { any = true; const h = Math.floor(hm(x) / 60) - 6; if (hours[h]) hours[h].n++; } } if (any) weeks++; }
    hours.forEach((x) => (x.n = weeks ? Math.round((x.n / weeks) * 10) / 10 : 0));
    const peak = Math.max(1, ...hours.map((x) => x.n)), level = cur === 0 ? 0 : cur < Math.max(5, peak * 0.4) ? 1 : cur < Math.max(10, peak * 0.75) ? 2 : 3;
    return { now: cur, level, hours, weekday: wd };
  }
  /* ---------- generatorul de program ---------- */
  // rolul fiecărui exercițiu în antrenament: [slot, regiune]
  const EXMETA = {
    ex_squat: ['quad', 'legs'], ex_smithsquat: ['quad', 'legs'], ex_sissy: ['quad2', 'legs'], ex_m_legext: ['quad2', 'legs'], ex_m_hacksquat: ['quad', 'legs'], ex_goblet: ['quad', 'legs'], ex_legpress: ['quad', 'legs'], ex_lunge: ['quad2', 'legs'], ex_rdl: ['hinge', 'legs'], ex_hyper: ['hinge', 'legs'], ex_m_legcurl: ['hinge', 'legs'], ex_hipthrust: ['glute', 'legs'], ex_m_glute: ['glute', 'legs'], ex_m_abduct: ['glute', 'legs'], ex_m_adduct: ['quad2', 'legs'],
    ex_inclbar: ['pushH', 'chest'], ex_m_chestpress: ['pushH', 'chest'], ex_m_pecfly: ['chestIso', 'chest'], ex_m_incpress: ['pushH', 'chest'], ex_m_decpress: ['pushH', 'chest'], ex_bench: ['pushH', 'chest'], ex_dbpress: ['pushH', 'chest'], ex_pushup: ['pushH', 'chest'], ex_fly: ['chestIso', 'chest'], ex_dips: ['tri', 'arms'],
    ex_pullup: ['pullV', 'back'], ex_latpull: ['pullV', 'back'], ex_row: ['pullH', 'back'], ex_cablerow: ['pullH', 'back'], ex_m_row: ['pullH', 'back'],
    ex_ohp: ['pushV', 'shoulders'], ex_m_shpress: ['pushV', 'shoulders'], ex_lateral: ['delt', 'shoulders'], ex_m_reardelt: ['rear', 'shoulders'], ex_m_lateral: ['delt', 'shoulders'], ex_curl: ['bi', 'arms'], ex_preacher: ['bi', 'arms'], ex_triceps: ['tri', 'arms'], ex_m_triceps: ['tri', 'arms'],
    ex_plank: ['core', 'core'], ex_crunch: ['core', 'core'], ex_m_abbench: ['core', 'core'], ex_legraise: ['core', 'core'], ex_bike: ['cardio', 'cardio'], ex_treadmill: ['cardio', 'cardio'], ex_rowerg: ['cardio', 'cardio'],
  };
  const SPLITS = {
    full: [['Corp întreg A', ['quad', 'pushH', 'pullV', 'hinge', 'delt', 'core']], ['Corp întreg B', ['hinge', 'pushV', 'pullH', 'quad2', 'chestIso', 'core']], ['Corp întreg C', ['quad', 'pushH', 'pullH', 'glute', 'bi', 'tri']]],
    upper: ['Partea de sus', ['pushH', 'pullV', 'pushV', 'pullH', 'bi', 'tri', 'delt']], lower: ['Picioare și abdomen', ['quad', 'hinge', 'quad2', 'glute', 'core', 'core']],
    push: ['Împins: piept, umeri, triceps', ['pushH', 'pushV', 'chestIso', 'delt', 'tri']], pull: ['Tras: spate și biceps', ['pullV', 'pullH', 'pullH', 'bi', 'core']], legs: ['Picioare și fesieri', ['quad', 'hinge', 'quad2', 'glute', 'core']],
  };
  // programele clasice cerute de sală: Robo alege singur exercițiile din aparatele sălii
  const NAMED = {
    ppl: { name: 'Push Pull Legs', min: 3, days: [['Push: piept, umeri, triceps', ['pushH', 'pushV', 'chestIso', 'pushH', 'delt', 'tri']], ['Pull: spate, biceps', ['pullV', 'pullH', 'pullV', 'pullH', 'rear', 'bi']], ['Legs: picioare și fesieri', ['quad', 'hinge', 'quad2', 'glute', 'quad', 'core']]] },
    bro: { name: 'Bro Split', min: 5, days: [['Piept', ['pushH', 'pushH', 'chestIso', 'pushH', 'chestIso', 'tri']], ['Spate', ['pullV', 'pullH', 'pullV', 'pullH', 'rear', 'core']], ['Umeri', ['pushV', 'delt', 'rear', 'pushV', 'delt', 'core']], ['Brațe', ['bi', 'tri', 'bi', 'tri', 'bi', 'tri']], ['Picioare', ['quad', 'hinge', 'quad2', 'quad', 'glute', 'core']]] },
    ul: { name: 'Upper Lower', min: 2, days: [['Upper: partea de sus', ['pushH', 'pullV', 'pushV', 'pullH', 'bi', 'tri', 'delt']], ['Lower: picioare și abdomen', ['quad', 'hinge', 'quad2', 'glute', 'core', 'core']]] },
    fem: { name: 'Legs · Abs/Upper · Booty', min: 3, days: [['Legs', ['quad', 'quad2', 'hinge', 'quad', 'glute', 'core']], ['Abs / Upper body', ['core', 'pullV', 'pushH', 'core', 'pullH', 'delt', 'tri']], ['Fesieri / Booty', ['glute', 'hinge', 'glute', 'quad2', 'glute', 'core']]] },
  };
  const FOCUS = { legs: ['glute', 'quad2'], chest: ['pushH', 'tri'], back: ['pullH', 'delt'], core: ['core', 'core'] };
  // ce evităm și ce adăugăm pentru fiecare zonă dureroasă
  const PAIN = {
    spate: { avoid: ['ex_squat', 'ex_rdl', 'ex_legraise', 'ex_crunch', 'ex_m_abbench', 'ex_rowerg'], heavyAvoid: ['ex_lunge', 'ex_ohp', 'ex_row', 'ex_smithsquat', 'ex_hyper'], rehab: ['ex_catcow', 'ex_birddog', 'ex_deadbug', 'ex_bridge'], end: 'ex_childpose', name: 'spate' },
    gat: { avoid: [], heavyAvoid: ['ex_ohp', 'ex_pullup', 'ex_legraise'], rehab: ['ex_chintuck', 'ex_wallangel'], end: '', name: 'gât și umeri' },
    umar: { avoid: ['ex_ohp', 'ex_m_shpress', 'ex_dips', 'ex_pullup', 'ex_bench'], heavyAvoid: ['ex_lateral', 'ex_m_lateral', 'ex_fly', 'ex_dbpress'], rehab: ['ex_facepull', 'ex_wallangel'], end: '', name: 'umăr' },
    genunchi: { avoid: ['ex_squat', 'ex_smithsquat', 'ex_m_hacksquat', 'ex_sissy', 'ex_lunge'], heavyAvoid: ['ex_legpress', 'ex_m_legext', 'ex_goblet', 'ex_treadmill'], rehab: ['ex_wallsit', 'ex_bridge'], end: '', name: 'genunchi' },
  };
  const REHAB_REPS = { ex_catcow: ['2', '10', 30], ex_birddog: ['2', '8/parte', 30], ex_deadbug: ['2', '8/parte', 30], ex_bridge: ['3', '12', 40], ex_childpose: ['1', '45 s', 0], ex_hipflexor: ['2', '30 s/parte', 20], ex_chintuck: ['2', '10', 20], ex_wallangel: ['2', '10', 30], ex_facepull: ['3', '15', 45], ex_wallsit: ['3', '30 s', 45] };
  const rehabItem = (db, id) => { if (!db.exercises.some((e) => e.id === id)) return null; const [sets, reps, rest] = REHAB_REPS[id] || ['2', '10', 30]; return { ex: id, sets: +sets, reps, kg: 0, rest, rehab: true }; };
  function generateProgram(db, me, b) {
    const goal = ['slabire', 'masa', 'forta', 'tonifiere', 'sanatate', 'recuperare'].includes(b.goal) ? b.goal : 'tonifiere';
    const pf = me.prefs || {}, pains = [...new Set([...(Array.isArray(b.pains) ? b.pains : []), ...(pf.pains || [])])].filter((p) => PAIN[p]);
    const lvl = b.painLevel || pf.painLevel, strong = lvl === 'puternica', moderate = lvl === 'moderata';
    const banned = new Set([...pains.flatMap((p) => [...PAIN[p].avoid, ...(moderate || strong || goal === 'recuperare' ? PAIN[p].heavyAvoid : [])]), ...(pf.exNo || [])]);
    if (strong) for (const e of db.exercises) if (!REHAB_REPS[e.id] && e.muscle !== 'Cardio') banned.add(e.id);
    // doar aparatele care există în sală (exercițiile la aparat fără aparat în listă nu se dau)
    if (db.settings.onlyGym !== false && (db.machines || []).length) { const have = new Set(db.machines.map((x) => x.ex).filter(Boolean)); for (const e of db.exercises) if (e.equipment === 'Aparat' && e.muscle !== 'Cardio' && !have.has(e.id)) banned.add(e.id); }
    const days = Math.round(num(b.days, 2, 6) || 3), level = ['incepator', 'mediu', 'avansat'].includes(b.level) ? b.level : 'incepator';
    const home = b.place === 'acasa', minutes = num(b.minutes, 20, 120) || 45, focus = FOCUS[b.focus] ? b.focus : '';
    const fits = (e) => EXMETA[e.id] && !banned.has(e.id) && (!home || ['Fără echipament', 'Gantere'].includes(e.equipment)) && (level !== 'incepator' || e.level !== 'greu');
    const pool = db.exercises.filter(fits), bySlot = {};
    const hasM = new Set((db.machines || []).map((x) => x.ex));
    for (const e of pool.slice().sort((a, b) => hasM.has(b.id) - hasM.has(a.id))) { const k = EXMETA[e.id][0]; (bySlot[k] = bySlot[k] || []).push(e); }
    const alt = { rear: 'delt', quad2: 'quad', glute: 'hinge', chestIso: 'pushH', pullV: 'pullH', delt: 'pushV', tri: 'pushH', bi: 'pullH', hinge: 'glute', pushV: 'pushH' };
    const pick = (slot, i, used) => { let list = bySlot[slot] || bySlot[alt[slot]] || []; const fresh = list.filter((e) => !used.has(e.id)); if (fresh.length) list = fresh; const mm = list.filter((e) => hasM.has(e.id)); if (mm.length) list = mm; return list.length ? list[i % list.length] : null; };
    let plan; const named = NAMED[b.split] || null;
    if (named) { const n = Math.max(days, named.min); plan = Array.from({ length: n }, (_, k) => named.days[k % named.days.length]); }
    else if (days === 2) plan = [SPLITS.full[0], SPLITS.full[1]];
    else if (days === 3) plan = goal === 'masa' && level !== 'incepator' ? [SPLITS.push, SPLITS.pull, SPLITS.legs] : SPLITS.full;
    else if (days === 4) plan = [SPLITS.upper, SPLITS.lower, SPLITS.upper, SPLITS.lower];
    else if (days === 5) plan = [SPLITS.push, SPLITS.pull, SPLITS.legs, SPLITS.upper, SPLITS.lower];
    else plan = [SPLITS.push, SPLITS.pull, SPLITS.legs, SPLITS.push, SPLITS.pull, SPLITS.legs];
    const R = { forta: [5, '5', 150], masa: [4, '8–10', 90], tonifiere: [3, '12–15', 60], slabire: [3, '12–15', 45], sanatate: [3, '10–12', 75], recuperare: [2, '12–15', 60] }[goal];
    const sets = Math.min(5, Math.max(2, R[0] - (level === 'incepator' ? 1 : 0) + (level === 'avansat' ? 1 : 0)));
    // blocul de recuperare de la începutul fiecărei zile (dureri, birou, scopul „recuperare”)
    const rehabPool = [...new Set([...pains.flatMap((p) => PAIN[p].rehab), ...(b.daily === 'birou' ? ['ex_hipflexor', 'ex_wallangel'] : []), ...(goal === 'recuperare' && !pains.length ? ['ex_catcow', 'ex_birddog', 'ex_bridge', 'ex_wallangel'] : [])])].filter((id) => !(home && id === 'ex_facepull'));
    const endIds = [...new Set(pains.map((p) => PAIN[p].end).filter(Boolean))];
    const perDay = strong ? rehabPool.length : goal === 'recuperare' ? Math.min(4, rehabPool.length) : Math.min(2 + (pains.length > 1 ? 1 : 0), rehabPool.length);
    const rehabMin = perDay * 3 + endIds.length;
    const nEx = strong ? 0 : Math.max(goal === 'recuperare' ? 2 : 3, Math.min(goal === 'recuperare' ? 4 : 8, Math.round((minutes - rehabMin - (goal === 'slabire' ? 15 : 5)) / (sets * 2.6))));
    const lastKg = (id) => { const ws = (me.workouts || []).slice().reverse(); for (const w of ws) { const s2 = (w.sets || []).filter((x) => x.ex === id && x.kg); if (s2.length) return Math.max(...s2.map((x) => x.kg)); } return 0; };
    const outDays = plan.map(([name, slots], di) => {
      const used = new Set(), list = slots.slice();
      if (focus) list.splice(2, 0, FOCUS[focus][di % 2]);
      const items = [];
      const cardioOk = (bySlot.cardio || []).find((e) => !banned.has(e.id));
      if (cardioOk) items.push({ ex: cardioOk.id, sets: 1, reps: strong ? '8 min ușor' : '5 min', kg: 0, rest: 0 });
      for (let k = 0; k < perDay; k++) { const it = rehabItem(db, rehabPool[(di * perDay + k) % rehabPool.length]); if (it && !items.some((x) => x.ex === it.ex)) items.push(it); }
      const base = items.length;
      for (const slot of list) { if (items.length - base >= nEx) break; const e = pick(slot, di + items.length, used); if (!e || used.has(e.id)) continue; used.add(e.id); const core = EXMETA[e.id][0] === 'core'; items.push({ ex: e.id, sets, reps: e.id === 'ex_plank' ? '30–45 s' : core ? '12–15' : R[1], kg: lastKg(e.id), rest: core ? 45 : R[2] }); }
      if (goal === 'slabire' && cardioOk) items.push({ ex: (bySlot.cardio.filter((e) => !banned.has(e.id))[di % bySlot.cardio.filter((e) => !banned.has(e.id)).length] || cardioOk).id, sets: 1, reps: '15 min', kg: 0, rest: 0 });
      for (const id of endIds) { const it = rehabItem(db, id); if (it) items.push(it); }
      return { name: strong ? `Mobilitate și recuperare ${String.fromCharCode(65 + di)}` : goal === 'recuperare' ? `Spate sănătos ${String.fromCharCode(65 + di)}` : `${name}`, items };
    });
    const GL = { slabire: 'Slăbire', masa: 'Masă musculară', forta: 'Forță', tonifiere: 'Tonifiere', sanatate: 'Sănătate și energie', recuperare: 'Fără dureri' }, LV = { incepator: 'începător', mediu: 'mediu', avansat: 'avansat' };
    const id = 'pr_my_' + me.id;
    me.genA = { goal, days, level, place: home ? 'acasa' : 'sala', minutes, focus, split: named ? b.split : '' };
    const prog = { id, owner: me.id, name: named ? named.name : 'Programul meu personal', goal: GL[goal], level: LV[level], daysPerWeek: named ? plan.length : days, desc: `${named ? plan.length : days} antrenamente pe săptămână, ~${minutes} min, ${home ? 'acasă' : 'la sală'}. ${sets} serii × ${R[1]} repetări, pauză ${R[2]} s.${focus ? ' Accent pe zona aleasă.' : ''}${rehabPool.length ? ' Fiecare zi începe cu exerciții blânde pentru ' + (pains.map((p) => PAIN[p].name).join(', ') || 'spate și postură') + '.' : ''}`, days: outDays, generated: b };
    db.programs = db.programs.filter((x) => x.id !== id); db.programs.push(prog); me.programId = id;
    return prog;
  }

  const CONSENT_V = 1;
  const HEALTH_PATHS = ['/api/me/prefs', '/api/me/weight', '/api/me/measure', '/api/me/photo', '/api/me/coach', '/api/me/food', '/api/me/generate', '/api/me/food/kcal', '/api/me/food/swap'];
  /* ---------- Robo: definește scopul fiecărui membru ---------- */
  const GOAL_TXT = { slabire: 'Slăbire', tonifiere: 'Tonifiere', masa: 'Masă musculară', forta: 'Forță', sanatate: 'Sănătate și energie', recuperare: 'Fără dureri' };
  const GOAL_TITLE = { slabire: 'Mai ușor și mai plin de energie', tonifiere: 'Un corp ferm și definit', masa: 'Mai mult mușchi, pas cu pas', forta: 'Mai puternic la fiecare antrenament', sanatate: 'Sănătos și plin de energie', recuperare: 'Spate și articulații fără dureri' };
  function coachProfile(a) {
    const pains = (Array.isArray(a.pains) ? a.pains : []).filter((p) => PAIN[p]), tips = [];
    if (pains.includes('spate')) tips.push('Ridică orice greutate cu spatele drept, din picioare, nu din talie.', 'Mișcarea zilnică ajută spatele mai mult decât repausul: chiar și 20 de minute de mers.');
    if (pains.includes('gat')) tips.push('Ține telefonul la nivelul ochilor, nu cu capul în jos.', 'Fă retracția bărbiei de câteva ori pe zi, nu doar la sală.');
    if (pains.includes('umar')) tips.push('La exercițiile pentru umăr, mergi doar cât nu te doare. Greutatea vine după.');
    if (pains.includes('genunchi')) tips.push('Genunchii merg mereu pe direcția vârfurilor. Coboară doar cât e confortabil.', 'Bicicleta e cel mai prietenos cardio pentru genunchi.');
    if (a.daily === 'birou') tips.push('Stai mult jos? Ridică-te 2–3 minute la fiecare oră și întinde-ți șoldurile.');
    if (a.daily === 'fizic') tips.push('Ai deja o muncă grea: odihna și somnul contează la fel de mult ca antrenamentul.');
    if (a.goal === 'slabire') tips.push('Slăbitul se face mai ales în bucătărie: ține planul alimentar și bea apă.');
    if (a.goal === 'masa') tips.push('Mănâncă suficiente proteine (carne, ouă, lactate) la fiecare masă și dormi 7–8 ore.');
    if (a.goal === 'forta') tips.push('Notează greutățile la fiecare antrenament și crește puțin câte puțin.');
    if (a.goal === 'tonifiere') tips.push('Constanța bate intensitatea: 3 antrenamente bune pe săptămână fac diferența.');
    if (pains.length) tips.push('Durerea nu trebuie să crească în timpul exercițiilor. Dacă crește, oprește-te și cere sfatul unui kinetoterapeut.');
    const warn = a.painLevel === 'puternica';
    return { at: null, answers: a, goal: a.goal, goalTxt: GOAL_TXT[a.goal] || 'Tonifiere', title: GOAL_TITLE[a.goal] || GOAL_TITLE.tonifiere, pains, painNames: pains.map((p) => PAIN[p].name), painLevel: pains.length ? a.painLevel || 'usoara' : '', warn, tips: tips.slice(0, 5) };
  }
  function coachInput(b) {
    const pick1 = (v, list, d) => (list.includes(v) ? v : d);
    return {
      goal: pick1(b.goal, ['slabire', 'tonifiere', 'masa', 'forta', 'sanatate', 'recuperare'], 'tonifiere'),
      pains: (Array.isArray(b.pains) ? b.pains : []).filter((p) => PAIN[p]).slice(0, 4),
      painLevel: pick1(b.painLevel, ['usoara', 'moderata', 'puternica'], ''),
      level: pick1(b.level, ['incepator', 'mediu', 'avansat'], 'incepator'),
      days: Math.round(num(b.days, 2, 6) || 3), place: pick1(b.place, ['sala', 'acasa'], 'sala'), minutes: Math.round(num(b.minutes, 20, 120) || 45),
      focus: pick1(b.focus, ['', 'legs', 'chest', 'back', 'core'], ''), daily: pick1(b.daily, ['birou', 'picioare', 'fizic'], ''), why: clean(b.why, 160),
    };
  }

  /* ---------- cardul și figurina (se personalizează de membru) ---------- */
  const CARD_THEMES = [
    { id: 'empire', name: 'Empire', min: 0 }, { id: 'carbon', name: 'Carbon', min: 0 }, { id: 'ocean', name: 'Ocean', min: 0 }, { id: 'lava', name: 'Lavă', min: 0 },
    { id: 'neon', name: 'Neon', min: 0 }, { id: 'roz', name: 'Roz', min: 0 }, { id: 'jungla', name: 'Junglă', min: 1 }, { id: 'bronz', name: 'Bronz', min: 2 }, { id: 'aur', name: 'Aur imperial', min: 3 }, { id: 'diamant', name: 'Diamant', min: 4 },
  ];
  const CARD_PATTERNS = ['nimic', 'linii', 'puncte', 'grilă', 'valuri'];
  function lookInput(b, rankIdx, old) {
    const L = { ...(old || {}) }, int = (v, n) => { const x = Math.round(Number(v)); return Number.isFinite(x) && x >= 0 && x < n ? x : 0; };
    if (b.card !== undefined) { const t = CARD_THEMES.find((x) => x.id === b.card); if (!t) return [null, 'Tema nu există.']; if (t.min > rankIdx) return [null, `Tema ${t.name} se deblochează la rangul ${RANKS[t.min].name}.`]; L.card = t.id; }
    if (b.pattern !== undefined) L.pattern = int(b.pattern, CARD_PATTERNS.length);
    if (b.motto !== undefined) L.motto = clean(b.motto, 34);
    if (b.body !== undefined) L.body = b.body === 'F' ? 'F' : 'M';
    for (const [k, n] of [['skin', 5], ['hair', 6], ['hairCol', 6], ['top', 3], ['topCol', 8], ['acc', 5], ['build', 3], ['style', 4], ['avHair', 6], ['avSkin', 6], ['avTop', 8], ['avBot', 7], ['avShoe', 7], ['avAcc', 5]]) if (b[k] !== undefined) L[k] = int(b[k], n);
    if (L.style !== 3) L.style = 0;
    if (b.useFig !== undefined) L.useFig = !!b.useFig;
    if (b.useAI !== undefined) L.useAI = !!b.useAI;
    return [L, null];
  }

  /* ---------- Robo în Mesaje: contextul pentru răspunsuri ---------- */
  const roboLib = () => (typeof GymRobo !== 'undefined' ? GymRobo : require('./robo.js'));
  function roboCtx(db, m, t, ctx) {
    const h = homeFor(db, m, t, ctx), w = (m.weights || []).slice(-1)[0];
    const exName = (id) => (db.exercises.find((e) => e.id === id) || { name: String(id).replace(/^free:/, '') }).name;
    return { me: h.me, first: String(m.name || '').split(' ')[0], S: db.settings, plans: db.plans.filter((x) => x.active), services: db.services, exercises: db.exercises, exName, program: h.program, nextDay: h.nextDay, crowd: h.crowd, board: h.board, kcal: h.kcal, kg: w ? w.kg : null, coach: m.coach || null, fdate: (d) => String(d).split('-').reverse().join('.'), seed: (m.robo || []).length,
      machines: (db.machines || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0)), workouts: m.workouts || [], checkedIn: (m.checkins || []).includes(t), alts: (id) => roboAlts(db, id, (m.prefs || {}).exNo || []) };
  }
  function roboAlts(db, id, no = []) {
    const me0 = EXMETA[id], x = db.exercises.find((e) => e.id === id), have = new Set((db.machines || []).map((y) => y.ex).filter(Boolean));
    if (!x) return [];
    const ok = (e) => e.id !== id && e.muscle !== 'Recuperare' && !no.includes(e.id) && (e.equipment !== 'Aparat' || !have.size || have.has(e.id) || e.muscle === 'Cardio');
    if (x.muscle === 'Cardio') return db.exercises.filter((e) => e.muscle === 'Cardio' && ok(e)).slice(0, 3);
    const same = db.exercises.filter((e) => ok(e) && me0 && EXMETA[e.id] && EXMETA[e.id][0] === me0[0]);
    const grp = db.exercises.filter((e) => ok(e) && !same.includes(e) && (me0 && EXMETA[e.id] ? EXMETA[e.id][1] === me0[1] : e.muscle === x.muscle));
    return [...same, ...grp].slice(0, 3);
  }
  // text scurt cu datele sălii și ale membrului, pentru asistentul AI (dacă serverul are cheie)
  function roboBrief(db, m, t, ctx) {
    const C = roboCtx(db, m, t, ctx), S = C.S, s = C.me.subscription, p = C.program, d = p ? p.days[C.nextDay] : null;
    return [
      `Sala: ${S.name}${S.address ? ', ' + S.address : ''}. Telefon: ${S.phone || '-'}.`,
      `Program sală: ${(S.hours || []).map((x) => x.d + ' ' + x.h).join('; ')}.`,
      `Abonamente: ${C.plans.map((x) => `${x.name} ${x.price} lei`).join('; ')}.`,
      `Acum la sală: ~${C.crowd.now} persoane.`,
      `Membru: ${m.name}. Obiectiv: ${m.goal || '-'}. Nivel: ${m.level || '-'}. Rang: ${C.me.rank.name}, ${C.me.points.balance} puncte. Serie: ${C.me.streak} zile. Săptămâna asta: ${C.me.weekCount}/${m.weekGoal || 3} antrenamente.`,
      `Abonamentul lui: ${s.plan ? s.plan.name : 'niciunul'}${s.end ? `, valabil până pe ${C.fdate(s.end)} (${s.state})` : ''}.`,
      m.coach ? `Scop definit cu Robo: ${m.coach.title}. Dureri: ${m.coach.painNames.join(', ') || 'niciuna'}${m.coach.painLevel ? ' (' + m.coach.painLevel + ')' : ''}. De ce: ${m.coach.answers.why || '-'}.` : '',
      d ? `Antrenamentul de azi: ${d.name}: ${d.items.map((i) => `${C.exName(i.ex)} ${i.sets}x${i.reps}`).join(', ')}.` : 'Nu are program ales.',
      C.kcal ? `Ținta de calorii: ~${C.kcal} kcal.` : '',
      `Exerciții în aplicație: ${db.exercises.map((e) => e.name).join(', ')}.`,
    ].filter(Boolean).join('\n');
  }

  /* ---------- dieta personală (automată din preferințe, editabilă de admin) ---------- */
  const dietLib = () => (typeof GymDiet !== 'undefined' ? GymDiet : require('./diet.js'));
  function foodInput(b) {
    const D = dietLib(), likeKeys = D.LIKES.map((x) => x[0]), list = (v, keys) => (Array.isArray(v) ? v : []).filter((x) => keys.includes(x)).slice(0, 25);
    return {
      goal: ['slabire', 'mentinere', 'masa'].includes(b.goal) ? b.goal : 'mentinere', diet: D.DIETS.some((x) => x[0] === b.diet) ? b.diet : 'omnivor',
      likes: list(b.likes, likeKeys), dislikes: list(b.dislikes, likeKeys), allergies: list(b.allergies, D.ALLERGIES.map((x) => x[0])),
      meals: [3, 4, 5].includes(+b.meals) ? +b.meals : 4, kcal: dietLib().KCALS.includes(+b.kcal) ? +b.kcal : 0, cook: ['zilnic', 'rapid', 'drum'].includes(b.cook) ? b.cook : 'rapid', budget: ['mic', 'normal', 'mare'].includes(b.budget) ? b.budget : 'normal', note: clean(b.note, 200),
    };
  }
  function dietInfo(m, t) {
    const w = (m.weights || []).slice(-1)[0], g = (m.goal || '').toLowerCase();
    return { sex: m.sex, kg: w ? w.kg : null, kcal: kcalTarget(m, t), kcalGoal: /slăb|slab|defin/.test(g) ? 'slabire' : /mas|crest|creșt/.test(g) ? 'masa' : 'mentinere' };
  }
  function savePersonalDiet(db, m, plan, by, at) {
    const id = 'nu_my_' + m.id, old = db.nutrition.find((x) => x.id === id);
    const x = { id, owner: m.id, name: plan.name || 'Dieta mea personală', goal: plan.goal || '', desc: plan.desc || '', meals: plan.meals, by, at };
    ['kcal', 'p', 'c', 'f'].forEach((k) => (x[k] = Math.round(x.meals.reduce((a, y) => a + (Number(y[k]) || 0), 0))));
    if (old) Object.assign(old, x); else db.nutrition.push(x);
    m.nutritionId = id; return x;
  }
  function mealsInput(arr) { return (Array.isArray(arr) ? arr : []).slice(0, 8).map((y) => { const p = num(y.p, 0, 500) || 0, c = num(y.c, 0, 800) || 0, f = num(y.f, 0, 400) || 0, k = num(y.kcal, 0, 5000); return { name: clean(y.name, 40), time: clean(y.time, 10), items: text(y.items, 400), p, c, f, kcal: k || Math.round(p * 4 + c * 4 + f * 9) }; }).filter((y) => y.name); }

  /* ---------- vederi ---------- */
  const pubSettings = (s) => { const { checkinCode, checkinDate, checkinFixed, dailySent, ...r } = s; return r; };
  function memberRow(db, m, t) {
    const s = subOf(db, m, t), la = lastActive(m);
    return { id: m.id, name: m.name, avatar: m.avatar || '', phone: m.phone, tags: m.tags || [], plan: s.plan ? s.plan.name : '', state: s.state, end: s.end, daysLeft: s.daysLeft, lastActive: la, idle: la ? diff(t, la) : null, createdAt: m.createdAt, visits: trainDays(m).size, rk: rankOf(pointsOf(db, m, t).earned).idx, pushOn: (m.push || []).length > 0, ciToday: (m.ciAt || {})[t] || null, isNew: !!m.isNew, selfSignup: !!m.selfSignup };
  }
  /* ---------- rangurile Empire (după punctele câștigate în total) ---------- */
  const RANKS = [
    { id: 'recrut', name: 'Recrut', min: 0, desc: 'Ai intrat în imperiu. Primul pas e făcut.' },
    { id: 'soldat', name: 'Soldat', min: 200, desc: 'Vii constant. Corpul începe să se schimbe.' },
    { id: 'gladiator', name: 'Gladiator', min: 600, desc: 'Antrenamentul a devenit obicei. Respect!' },
    { id: 'comandant', name: 'Comandant', min: 1500, desc: 'Ești exemplul celor din jur.' },
    { id: 'imparat', name: 'Împărat', min: 3000, desc: 'Cel mai înalt rang din Fitness Empire.' },
  ];
  function rankOf(earned) {
    let i = 0; RANKS.forEach((r, k) => { if (earned >= r.min) i = k; });
    const cur = RANKS[i], next = RANKS[i + 1] || null;
    return { idx: i, id: cur.id, name: cur.name, desc: cur.desc, min: cur.min, next: next ? { name: next.name, min: next.min, idx: i + 1 } : null, toNext: next ? next.min - earned : 0, pct: next ? (earned - cur.min) / (next.min - cur.min) : 1 };
  }
  function memberFull(db, m, t) {
    const { pass, push, ...r } = m;
    return { ...r, genA: m.genA || null, pushOn: (push || []).length > 0, subscription: subOf(db, m, t), loyalty: loyaltyOf(db, m, t), gtWin: ((db.gtix || {}).wins || []).find((w) => w.memberId === m.id) || null, streak: streak(m, t), maxStreak: maxStreak(m), weekCount: weekCount(m, t), points: pointsOf(db, m, t), badges: badgesOf(m, t), lastActive: lastActive(m), rank: rankOf(pointsOf(db, m, t).earned) };
  }
  /* ---------- caracterul AI din poză ---------- */
  const AI_STYLES = ['3D animat', 'Supererou', 'Anime', 'Realist'];
  function aiCharInfo(db, m, t, ctx) {
    const st = db.settings, per = st.aiPer || 3, used = (m.aiUse || []).filter((d) => String(d).slice(0, 7) === t.slice(0, 7)).length;
    return { on: st.aiChar !== false, ready: st.aiChar !== false && !!(ctx && ctx.aiImg), per, left: Math.max(0, per - used), file: m.aiChar || '', styles: AI_STYLES };
  }
  /* ---------- Christmas Golden Ticket: 100 de cadouri, fiecare membru deschide unul singur ---------- */
  // [zile gratis, câte cadouri]: 70 de cadouri în total. Marele premiu (90 de zile) e maximul și există o singură dată.
  const GT_POOL = [[1, 35], [3, 17], [5, 10], [7, 5], [14, 2], [90, 1]];
  function gtCfg(db) {
    const g = (db.gtix = db.gtix || {});
    if (!g.pool) { g.pool = GT_POOL.map(([days, n]) => ({ days, left: n, total: n })); g.on = true; g.wins = []; }
    // dacă împărțirea s-a schimbat (era 100 de cadouri), refacem lista, scăzând ce s-a câștigat deja
    const want = GT_POOL.map(([d, n]) => d + 'x' + n).join(), have = g.pool.map((x) => x.days + 'x' + x.total).join();
    if (want !== have) g.pool = GT_POOL.map(([days, n]) => ({ days, total: n, left: Math.max(0, n - g.wins.filter((w) => w.days === days || (days === 90 && w.days > 14)).length) }));
    return g;
  }
  const gtLeft = (g) => g.pool.reduce((a, x) => a + x.left, 0);
  function gtPublic(db, m, t) {
    const g = gtCfg(db), w = g.wins.find((x) => x.memberId === m.id) || null, left = gtLeft(g), total = g.pool.reduce((a, x) => a + x.total, 0);
    if (!g.on && !w) return null;
    const big = g.pool.reduce((a, x) => (x.days > a.days ? x : a), g.pool[0]);
    return { on: g.on, left, total, mine: w ? { days: w.days, at: w.at, end: w.end } : null, eligible: !!(m.sub && m.sub.end && m.sub.end >= t), bigLeft: big.left, bigDays: big.days };
  }
  // zilele se adaugă la abonament: după ziua de final, sau de azi dacă a expirat
  function gtApply(m, days, t) {
    const s = m.sub || {}, base = s.end && s.end >= t ? s.end : add(t, -1);
    m.sub = { ...s, start: s.start || t, end: add(base, days) }; m.expiryNotified = {};
    return m.sub.end;
  }
  function gtOpen(db, m, t, ctx) {
    const g = gtCfg(db);
    const had = g.wins.find((x) => x.memberId === m.id); if (had) return { win: had };
    if (!g.on) return { err: 'Campania s-a încheiat.' };
    if (!(m.sub && m.sub.end && m.sub.end >= t)) return { err: 'Cadoul e pentru membrii cu abonament activ. Reînnoiește-l la recepție și apoi deschide-ți cadoul!' };
    const left = gtLeft(g); if (!left) return { err: 'Toate cadourile au fost deschise. Mulțumim că ai participat!' };
    let r = Math.floor(Math.random() * left), tier = g.pool[0];
    for (const x of g.pool) { if (r < x.left) { tier = x; break; } r -= x.left; }
    tier.left -= 1;
    const end = gtApply(m, tier.days, t);
    const win = { id: ctx.uid('gt'), memberId: m.id, name: m.name, days: tier.days, at: t, end };
    g.wins.push(win);
    if (!gtLeft(g)) g.on = false;
    return { win };
  }
  function homeFor(db, m, t, ctx) {
    const full = memberFull(db, m, t), d = dailyFor(db, t);
    const program = db.programs.find((p) => p.id === m.programId) || null, nutrition = db.nutrition.find((n) => n.id === m.nutritionId) || null;
    // următoarea zi din program: după ultimul antrenament din programul curent
    let nextDay = 0;
    if (program) { const last = (m.workouts || []).filter((w) => w.programId === program.id).slice(-1)[0]; nextDay = last ? (last.dayIdx + 1) % program.days.length : 0; }
    const month = monthOf(t), cal = {};
    for (const x of m.checkins || []) cal[x] = (cal[x] || '') + 'c';
    for (const w of m.workouts || []) cal[w.date] = (cal[w.date] || '') + 'w';
    for (const k of Object.keys(m.challenges || {})) if (m.challenges[k]) cal[k] = (cal[k] || '') + 'p';
    return {
      me: full, today: t, daily: { ...d, done: !!(m.challenges || {})[t] }, program, nextDay, nutrition, kcal: kcalTarget(m, t), weekly: weeklyGoals(m, t), calendar: cal,
      announcements: db.announcements.filter((a) => !a.until || a.until >= t).sort((a, b) => (b.pinned - a.pinned) || b.date.localeCompare(a.date)),
      bookings: db.bookings.filter((b) => b.memberId === m.id).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time)).slice(0, 20),
      services: db.services, rewards: db.rewards.filter((x) => !x.hidden), redemptions: db.redemptions.filter((r) => r.memberId === m.id).slice(-20).reverse(),
      programs: db.programs.filter((p) => !p.owner || p.owner === m.id).map(({ days, ...p }) => ({ ...p, nDays: days.length })), plans: db.plans.filter((p) => p.active),
      aiChar: aiCharInfo(db, m, t, ctx), slotBk: myBookings(db, m, t), booking: bookPublic(bkCfg(db)), rateDue: rateDue(db, m, t, ctx.time ? ctx.time() : '00:00'),
      board: boardFor(db, m, t), clan: clanSummary(db, m, t), wo: woState(db, m, t, ctx), woRules: woRules(db), waterRem: m.waterRem || { on: false, every: 2 }, crowd: crowdFor(db, t, ctx.time ? ctx.time() : '12:00'), water: (m.water || {})[t] || 0, chatUnread: (m.chat || []).filter((x) => x.from === 'g' && !x.read).length,
      gtix: gtPublic(db, m, t), loyalty: loyaltyOf(db, m, t), memberCode: 'GYM:' + m.id, checkinTime: (m.ciAt || {})[t] || null,
      nutritionPlans: db.nutrition.filter((n) => !n.owner || n.owner === m.id).map(({ meals, ...n }) => n), unread: (m.notifs || []).filter((n) => !n.read).length, checkedInToday: (m.checkins || []).includes(t),
    };
  }
  function stats(db, t) {
    const month = monthOf(t), rows = db.members.map((m) => memberRow(db, m, t));
    const renewals = db.members.filter((m) => (m.subLog || []).some((p) => monthOf(p.date) === month) && (m.subLog || []).some((p) => monthOf(p.date) < month)).length;
    const lost = rows.filter((r) => r.state === 'expired' && r.daysLeft >= -30).length;
    const activeStart = rows.filter((r) => r.state !== 'none').length || 1;
    const visitsToday = db.members.filter((m) => (m.checkins || []).includes(t)).length;
    return {
      total: rows.length, active: rows.filter((r) => r.state === 'active' || r.state === 'expiring').length, expiring: rows.filter((r) => r.state === 'expiring').length, expired: rows.filter((r) => r.state === 'expired').length,
      newThisMonth: rows.filter((r) => r.createdAt && monthOf(r.createdAt) === month).length, renewals, churn: lost, churnRate: Math.round((lost / activeStart) * 100),
      visitsToday,
      visits14: Array.from({ length: 14 }, (_, i) => { const d = add(t, i - 13); return { date: d, n: db.members.filter((m) => (m.checkins || []).includes(d)).length }; }),
    };
  }
  function targetMembers(db, t, target, ids) {
    const rows = db.members.map((m) => [m, memberRow(db, m, t)]);
    const pick = {
      all: () => true, active: (r) => r.state === 'active' || r.state === 'expiring', expiring: (r) => r.state === 'expiring', expired: (r) => r.state === 'expired',
      inactive: (r) => r.idle === null || r.idle >= 7, ids: (r) => (ids || []).includes(r.id),
    };
    const fn = target && target.startsWith('tag:') ? (r) => r.tags.includes(target.slice(4)) : pick[target] || pick.all;
    return rows.filter(([, r]) => fn(r)).map(([m]) => m);
  }
  /* ---------- programări la sală / cu antrenor: locuri limitate pe oră ---------- */
  const DOW = ['Duminică', 'Luni', 'Marți', 'Miercuri', 'Joi', 'Vineri', 'Sâmbătă'];
  function bkCfg(db) {
    const c = db.booking = db.booking || {};
    if (c.on === undefined) c.on = true;
    if (!c.cap) c.cap = 5; if (!c.dur) c.dur = 60; if (!c.ahead) c.ahead = 7; if (c.cancelH === undefined) c.cancelH = 2; if (!c.perDay) c.perDay = 1;
    if (c.needSub === undefined) c.needSub = true; if (c.title === undefined || c.title === 'Antrenament cu antrenor') c.title = 'Rezervă-ți ora la sală'; if (c.coach === undefined) c.coach = '';
    if (!Array.isArray(c.hours) || c.hours.length !== 7) c.hours = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ d, on: d !== 0, from: d === 6 ? '09:00' : '08:00', to: d === 6 ? '14:00' : '21:00' }));
    c.capOv = c.capOv || {}; c.closed = c.closed || {}; if (!Array.isArray(c.blocks)) c.blocks = []; c.dayCap = c.dayCap || {}; c.hours.forEach((h) => { if (!h.cap) h.cap = c.cap; }); db.slotBk = db.slotBk || [];
    return c;
  }
  const toMin = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '')); return m ? +m[1] * 60 + +m[2] : null; };
  const toHM = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
  function slotTimes(c, date) {
    const h = c.hours[new Date(date + 'T12:00:00Z').getUTCDay()]; if (!h || !h.on) return [];
    const a = toMin(h.from), b = toMin(h.to), out = []; if (a === null || b === null) return out;
    for (let x = a; x + c.dur <= b; x += c.dur) out.push(toHM(x));
    return out;
  }
  /* perioade blocate (sărbători, concediu, renovare): o zi întreagă sau un interval de ore, pe una sau mai multe zile */
  function blockFor(c, date, time, dur) {
    const a = toMin(time), b = a + dur;
    return c.blocks.find((k) => date >= k.from && date <= k.to && (!k.start || (toMin(k.start) < b && toMin(k.end) > a))) || null;
  }
  function dayBlock(c, date) { return c.blocks.find((k) => date >= k.from && date <= k.to && !k.start) || null; }
  function dayCapOf(c, date) { if (c.dayCap[date] !== undefined) return c.dayCap[date]; const h = c.hours[new Date(date + 'T12:00:00Z').getUTCDay()]; return h && h.cap ? h.cap : c.cap; }
  function slotsDay(db, date, t, now, meId, admin) {
    const c = bkCfg(db);
    return slotTimes(c, date).map((time) => {
      const key = date + ' ' + time, list = db.slotBk.filter((b) => b.date === date && b.time === time && b.status === 'ok');
      const dc = dayCapOf(c, date), cap = c.capOv[key] !== undefined ? c.capOv[key] : dc, mine = list.find((b) => b.memberId === meId), blk = blockFor(c, date, time, c.dur);
      const x = { time, end: toHM(toMin(time) + c.dur), cap, booked: list.length, free: Math.max(0, cap - list.length), closed: !!c.closed[key] || !!blk, reason: blk ? blk.reason || 'Închis' : '', past: date < t || (date === t && toMin(time) <= toMin(now)), mine: mine ? mine.id : null, ov: c.capOv[key] !== undefined };
      if (admin) x.people = list.map((b) => { const m = db.members.find((y) => y.id === b.memberId) || {}; return { id: b.id, memberId: b.memberId, name: m.name || '—', phone: m.phone || '', by: b.by || 'membru' }; });
      return x;
    });
  }
  function slotsWeek(db, from, n, t, now, meId, admin) { const out = []; for (let i = 0; i < n; i++) { const d = add(from, i); { const c = bkCfg(db); out.push({ date: d, dow: DOW[new Date(d + 'T12:00:00Z').getUTCDay()], cap: dayCapOf(c, d), capSpecial: c.dayCap[d] !== undefined, block: (() => { const k = dayBlock(c, d); return k ? { reason: k.reason || 'Închis' } : null; })(), slots: slotsDay(db, d, t, now, meId, admin) }); } } return out; }
  function bookPublic(c) { return { on: c.on, cap: c.cap, dur: c.dur, ahead: c.ahead, cancelH: c.cancelH, perDay: c.perDay, needSub: c.needSub, title: c.title, coach: c.coach }; }
  function rateDue(db, m, t, now) {
    const c = bkCfg(db), done = new Set((db.reviews || []).filter((r) => r.memberId === m.id && r.bookingId).map((r) => r.bookingId));
    const past = (db.slotBk || []).filter((b) => b.memberId === m.id && b.status === 'ok' && !done.has(b.id) && !b.noRate && diff(t, b.date) <= 7 && (b.date < t || toMin(b.time) + c.dur <= toMin(now)));
    past.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
    return past[0] ? { id: past[0].id, date: past[0].date, time: past[0].time, coach: c.coach || '', title: c.title } : null;
  }
  function reviewStats(db) {
    const L = db.reviews || [], n = L.length, avg = n ? Math.round((L.reduce((a, r) => a + r.stars, 0) / n) * 10) / 10 : 0;
    return { n, avg, dist: [5, 4, 3, 2, 1].map((k) => ({ k, n: L.filter((r) => r.stars === k).length })) };
  }
  function myBookings(db, m, t) { return (db.slotBk || []).filter((b) => b.memberId === m.id && b.status === 'ok' && b.date >= t).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)); }
  function notify(db, ctx, members, title, body, kind = 'mesaj', url = '/app.html') {
    const at = ctx.nowISO(); let pushed = 0;
    for (const m of members) {
      m.notifs = m.notifs || [];
      m.notifs.push({ id: ctx.uid('nt'), title, body, kind, at, read: false });
      if (m.notifs.length > 80) m.notifs.splice(0, m.notifs.length - 80);
      if (ctx.push && (m.push || []).length) { ctx.push(m, { title, body, url, tag: kind }); pushed++; }
    }
    return { count: members.length, pushed };
  }
  function renewSub(db, m, t, ctx, body) {
    const plan = db.plans.find((p) => p.id === body.planId);
    if (!plan) return 'Alege tipul de abonament.';
    const date = isDate(body.date) ? body.date : t;
    const cur = m.sub && m.sub.end && m.sub.end >= t ? m.sub.end : null;
    const start = cur ? add(cur, 1) : date;
    // fidelitatea rămâne dacă reînnoiește la timp (până la sfârșitul zilelor de grație)
    const keepLoy = m.sub && m.sub.end && date <= add(m.sub.end, ptsGrace(db)) && m.loyalSince !== null, since = m.loyalSince !== undefined ? m.loyalSince : m.sub && m.sub.start;
    m.sub = { planId: plan.id, start: cur ? m.sub.start : start, end: add(start, plan.days - 1) };
    m.loyalSince = keepLoy && since ? since : m.sub.start; m.loyLostFor = null;
    m.subLog = m.subLog || [];
    m.subLog.push({ id: ctx.uid('ab'), date, planId: plan.id });
    m.expiryNotified = {};
    return null;
  }
  function customDays(db, body) {
        const ids = new Set(db.exercises.map((e) => e.id));
        const days = (Array.isArray(body.days) ? body.days : []).slice(0, 7).map((d, i) => ({ name: clean(d && d.name, 60) || `Ziua ${i + 1}`, note: text(d && d.note, 400), items: (Array.isArray(d && d.items) ? d.items : []).map((it) => (it && typeof it.ex === 'string' && it.ex.startsWith('free:') ? { ...it, ex: clean(it.ex.slice(5), 60) ? 'free:' + clean(it.ex.slice(5), 60) : '' } : it)).filter((it) => it && (ids.has(it.ex) || /^free:./.test(it.ex))).slice(0, 20).map((it) => ({ ex: it.ex, note: clean(it.note, 200), sets: Math.max(1, Math.min(20, Math.round(num(it.sets, 1, 20) || 3))), reps: clean(String(it.reps == null ? '10' : it.reps), 40) || '10', kg: num(it.kg, 0, 500) || 0, kgTxt: clean(it.kgTxt, 30), rest: Math.max(0, Math.min(600, Math.round(num(it.rest, 0, 600) || 90))) })) })).filter((d) => d.items.length || d.note);
        return { days, pnote: text(body.note, 1000) };
  }
  function memberInput(body, m) {
    if (body.name !== undefined) { const n = clean(body.name, 80); if (n.length < 2) return 'Scrie numele.'; m.name = n; }
    if (body.phone !== undefined) { const p = clean(body.phone, 20); const k = phoneKey(p); if (k.length < 10 || k.length > 15) return 'Scrie numărul de telefon de 10 cifre, de exemplu 0757 339 860.'; m.phone = p; }
    if (body.email !== undefined) m.email = clean(body.email, 120);
    if (body.birth !== undefined) m.birth = isDate(body.birth) ? body.birth : '';
    if (body.sex !== undefined) m.sex = body.sex === 'F' ? 'F' : body.sex === 'M' ? 'M' : '';
    if (body.height !== undefined) m.height = num(body.height, 100, 230);
    if (body.goal !== undefined) m.goal = clean(body.goal, 80);
    if (body.targetWeight !== undefined) m.targetWeight = num(body.targetWeight, 30, 250);
    if (body.weekGoal !== undefined) m.weekGoal = num(body.weekGoal, 1, 7) || 3;
    if (body.level !== undefined) m.level = clean(body.level, 20);
    return null;
  }
  const crud = (list, idPrefix, map) => ({ list, idPrefix, map });

  /* ---------- rapoarte pentru admin ---------- */
  function reports(db, t) {
    const months = []; for (let i = 11; i >= 0; i--) { const d = new Date(t + 'T12:00:00Z'); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - i); months.push(d.toISOString().slice(0, 7)); }
    const growth = months.map((mo) => ({ month: mo, total: db.members.filter((m) => m.createdAt && monthOf(m.createdAt) <= mo).length, added: db.members.filter((m) => m.createdAt && monthOf(m.createdAt) === mo).length }));
    const mix = {}; db.members.forEach((m) => { const s = subOf(db, m, t); if (s.state === 'active' || s.state === 'expiring') { const k = s.plan ? s.plan.name : 'Altul'; mix[k] = (mix[k] || 0) + 1; } });
    const heat = Array.from({ length: 7 }, () => Array(17).fill(0)), wd = Array(7).fill(0), from = add(t, -56);
    for (const m of db.members) for (const [d, x] of Object.entries(m.ciAt || {})) { if (d < from || d > t || !x) continue; const w = (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7, h = Math.floor(hm(x) / 60) - 6; wd[w]++; if (h >= 0 && h < 17) heat[w][h]++; }
    const visits30 = Array.from({ length: 30 }, (_, i) => { const d = add(t, i - 29); return { date: d, n: db.members.filter((m) => (m.checkins || []).includes(d)).length }; });
    const top = db.members.map((m) => ({ id: m.id, name: m.name, n: (m.checkins || []).filter((d) => d >= add(t, -30)).length })).sort((a, b) => b.n - a.n).slice(0, 5);
    return { growth, mix: Object.entries(mix).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n), heat, weekday: wd, visits30, top };
  }

  const GALLERY_SECTIONS = [{ id: 'sala', name: 'Sala noastră' }, { id: 'aparate', name: 'Aparate' }, { id: 'echipa', name: 'Echipa' }, { id: 'evenimente', name: 'Evenimente' }, { id: 'transformari', name: 'Transformări' }];
  /* ---------- rute ---------- */
  function route(db, req, ctx) {
    const { method: m, path: p, body = {}, query: q = {}, session: s } = req, t = ctx.today();
    let r;
    if (p === '/api/config' && m === 'GET') return ok({ settings: pubSettings(db.settings), plans: db.plans.filter((x) => x.active), services: db.services, pushKey: ctx.vapidPublic || null, demo: !!ctx.demo, setup: !db.admin });
    if (p === '/api/whoami' && m === 'GET') return ok({ role: s ? s.role : null });
    if (p === '/api/logout' && m === 'POST') return ok({ ok: true }, 200, { session: null });
    if (p === '/api/login' && m === 'POST') {
      const k = phoneKey(body.phone), mem = db.members.find((x) => phoneKey(x.phone) === k);
      if (!mem || !ctx.check(String(body.password || ''), mem.pass)) return no(401, 'Telefonul sau parola nu sunt corecte. Parola ți-o dă recepția sălii.');
      return ok({ ok: true }, 200, { session: { role: 'member', id: mem.id } });
    }
    if (p === '/api/register' && m === 'POST') {
      if (db.settings.signup === false) return no(403, 'Conturile se fac la recepția sălii.');
      const k = phoneKey(body.phone); if (db.members.some((x) => phoneKey(x.phone) === k)) return no(409, 'Există deja un cont cu acest telefon. Intră cu parola sau cere-o la recepție.');
      const pw = String(body.password || ''); if (pw.length < 4) return no(400, 'Parola trebuie să aibă minim 4 caractere.');
      const mem = { id: ctx.uid('mb'), name: '', phone: '', email: '', pass: '', birth: '', sex: '', height: null, goal: '', targetWeight: null, level: 'începător', notes: '', tags: [], createdAt: t, programId: db.programs.find((x) => !x.owner) ? db.programs.find((x) => !x.owner).id : '', nutritionId: '', sub: {}, subLog: [], weights: [], measures: [], photos: [], workouts: [], checkins: [], challenges: {}, meals: {}, push: [], notifs: [], redeemed: [], weekGoal: 3, selfSignup: true, isNew: true };
      const e = memberInput({ name: body.name, phone: body.phone }, mem); if (e) return no(400, e);
      mem.pass = ctx.hash(pw); db.members.push(mem);
      notify(db, ctx, [mem], `Bine ai venit la ${db.settings.name}! 💪`, 'Contul tău e gata. Abonamentul ți-l activează recepția când treci pe la sală.', 'bun-venit');
      return ok({ ok: true }, 201, { session: { role: 'member', id: mem.id } });
    }
    // prima pornire: proprietarul sălii își alege parola și datele sălii
    if (p === '/api/setup' && m === 'POST') {
      if (db.admin) return no(403, 'Sala e deja configurată. Intră cu parola de administrator.');
      const pw = String(body.password || '');
      if (pw.length < 6) return no(400, 'Parola trebuie să aibă minim 6 caractere.');
      const name = clean(body.name, 80); if (name.length < 2) return no(400, 'Scrie numele sălii.');
      const st = db.settings; st.name = name;
      for (const k of ['phone', 'address', 'email']) if (body[k] !== undefined) st[k] = clean(body[k], 200);
      st.whatsapp = String(body.whatsapp || body.phone || '').replace(/\D/g, '').replace(/^0/, '40');
      db.admin = ctx.hash(pw);
      return ok({ ok: true }, 200, { session: { role: 'admin' } });
    }
    if (p === '/api/admin/login' && m === 'POST') {
      if (!db.admin) return no(400, 'Parola de administrator nu e setată pe server.');
      if (!ctx.check(String(body.password || ''), db.admin)) return no(401, 'Parolă greșită.');
      return ok({ ok: true }, 200, { session: { role: 'admin' } });
    }
    // galeria sălii: publică (se vede și pe pagina de logare)
    if (p === '/api/gallery' && m === 'GET') return ok({ sections: GALLERY_SECTIONS, photos: (db.gallery || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0)) });
    if (p === '/api/exercises' && m === 'GET') { if (!s) return no(401, 'Intră în cont.'); return ok({ exercises: db.exercises, machines: (db.machines || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0)) }); }

    /* ======== MEMBRU ======== */
    if (p.startsWith('/api/me')) {
      if (!s || s.role !== 'member') return no(401, 'Intră în cont.');
      const me = db.members.find((x) => x.id === s.id);
      if (!me) return no(401, 'Contul nu mai există. Vorbește cu recepția.');
      if (p === '/api/me' && m === 'GET') return ok(homeFor(db, me, t, ctx));
      // acordul pentru datele de sănătate (GDPR, art. 9): fără el nu salvăm greutate, măsurători, poze, dureri sau alergii
      const hasConsent = !!(me.consent && me.consent.v >= CONSENT_V);
      if (m === 'POST' && HEALTH_PATHS.includes(p) && !hasConsent) return no(428, 'Pentru asta e nevoie de acordul tău pentru datele de sănătate.');
      if (p === '/api/me/consent' && m === 'POST') { if (body.accept !== true) return no(400, 'Bifează că ești de acord.'); me.consent = { v: CONSENT_V, at: ctx.nowISO() }; delete me.consentWithdrawn; return ok(homeFor(db, me, t, ctx)); }
      if (p === '/api/me/consent' && m === 'DELETE') {
        const files = (me.photos || []).map((x) => x.file);
        me.weights = []; me.measures = []; me.photos = []; delete me.coach; delete me.food;
        db.nutrition = db.nutrition.filter((x) => x.owner !== me.id); if (String(me.nutritionId || '').startsWith('nu_my_')) me.nutritionId = '';
        me.consent = null; me.consentWithdrawn = ctx.nowISO();
        return ok({ ...homeFor(db, me, t, ctx), files });
      }
      if (p === '/api/me' && m === 'PUT') { if (body.hideBoard !== undefined) me.hideBoard = !!body.hideBoard; const e = memberInput({ ...body, phone: undefined }, me); return e ? no(400, e) : ok(homeFor(db, me, t, ctx)); }
      if (p === '/api/me/water-rem' && m === 'PUT') { me.waterRem = { on: !!body.on, every: [2, 3].includes(+body.every) ? +body.every : 2 }; if (!me.waterRem.on) delete me.waterAt; return ok(homeFor(db, me, t, ctx)); }
      if (p === '/api/me/clan' && m === 'GET') return ok(clanFull(db, me, t));
      if (p === '/api/me/clan' && m === 'POST') {
        if (clanOfM(db, me)) return no(400, 'Ești deja într-un clan. Ieși din el ca să faci altul.');
        const name = clean(body.name, 24); if (name.length < 3) return no(400, 'Numele clanului trebuie să aibă cel puțin 3 caractere.');
        if (clanList(db).some((c) => c.name.toLowerCase() === name.toLowerCase())) return no(400, 'Există deja un clan cu numele ăsta. Alege altul.');
        const c = { id: ctx.uid('cl'), name, emoji: CLAN_EMO.includes(body.emoji) ? body.emoji : '🔥', code: clanCode(db, ctx), owner: me.id, at: ctx.nowISO(), shout: {} };
        clanList(db).push(c); me.clan = c.id; return ok(clanFull(db, me, t));
      }
      if (p === '/api/me/clan' && m === 'PUT') {
        const c = clanOfM(db, me); if (!c) return no(404, 'Nu ești într-un clan.'); if (c.owner !== me.id) return no(403, 'Doar șeful clanului poate schimba numele.');
        const name = clean(body.name, 24); if (name.length < 3) return no(400, 'Numele clanului trebuie să aibă cel puțin 3 caractere.');
        if (clanList(db).some((x) => x.id !== c.id && x.name.toLowerCase() === name.toLowerCase())) return no(400, 'Există deja un clan cu numele ăsta.');
        c.name = name; if (CLAN_EMO.includes(body.emoji)) c.emoji = body.emoji; return ok(clanFull(db, me, t));
      }
      if (p === '/api/me/clan/join' && m === 'POST') {
        const c = clanList(db).find((x) => x.code === String(body.code || '').trim().toUpperCase()); if (!c) return no(404, 'Codul clanului nu e corect.');
        if (me.clan === c.id) return ok(clanFull(db, me, t));
        if (clanOfM(db, me)) return no(400, 'Ești deja într-un clan. Ieși din el ca să intri în altul.');
        const ms = clanMembers(db, c); if (ms.length >= CLAN_MAX) return no(400, `Clanul e plin (maxim ${CLAN_MAX} membri).`);
        me.clan = c.id; notify(db, ctx, ms, `${c.emoji} ${c.name}: membru nou`, `${shortName(me.name)} a intrat în clan. Hai la sală împreună!`, 'clan', '/app.html#clan');
        return ok(clanFull(db, me, t));
      }
      if (p === '/api/me/clan/leave' && m === 'POST') {
        const c = clanOfM(db, me); delete me.clan; if (c) { const rest = clanMembers(db, c); if (!rest.length) db.clans = clanList(db).filter((x) => x.id !== c.id); else if (c.owner === me.id) c.owner = rest[0].id; }
        return ok(clanFull(db, me, t));
      }
      if (p === '/api/me/clan/kick' && m === 'POST') {
        const c = clanOfM(db, me); if (!c || c.owner !== me.id) return no(403, 'Doar șeful clanului poate scoate membri.');
        const x = db.members.find((y) => y.id === body.id && y.clan === c.id); if (!x || x.id === me.id) return no(404, 'Membrul nu e în clan.');
        delete x.clan; return ok(clanFull(db, me, t));
      }
      if (p === '/api/me/clan/shout' && m === 'POST') {
        const c = clanOfM(db, me); if (!c) return no(404, 'Nu ești într-un clan.'); c.shout = c.shout || {};
        if (c.shout[me.id] === t) return no(429, 'Ai strigat deja echipa azi. Mâine din nou!');
        c.shout[me.id] = t; const others = clanMembers(db, c).filter((x) => x.id !== me.id && !(x.checkins || []).includes(t));
        notify(db, ctx, others, `${c.emoji} ${shortName(me.name)} te cheamă la sală!`, `Clanul ${c.name} are nevoie de puncte azi. Vii? 💪`, 'clan', '/app.html#clan');
        return ok({ ...clanFull(db, me, t), sent: others.length });
      }
      if (p === '/api/me/water' && m === 'POST') { me.water = me.water || {}; me.water[t] = num(body.n, 0, 20) || 0; return ok(homeFor(db, me, t, ctx)); }
      if (p === '/api/me/coach' && m === 'POST') {
        const a = coachInput(body), cp = coachProfile(a); cp.at = ctx.nowISO();
        const prog = generateProgram(db, me, a);
        me.coach = cp; me.goal = cp.goalTxt; me.weekGoal = a.days; me.level = { incepator: 'începător', mediu: 'mediu', avansat: 'avansat' }[a.level];
        if (body.share) {
          const L = [`🤖 Robo: am vorbit cu ${me.name.split(' ')[0]} despre scopul lui.`, `Scop: ${cp.goalTxt}${a.why ? ` („${a.why}”)` : ''}`, cp.pains.length ? `Dureri: ${cp.painNames.join(', ')} (${{ usoara: 'ușoare', moderata: 'moderate', puternica: 'puternice' }[cp.painLevel] || 'ușoare'})` : 'Fără dureri', `${a.days} antrenamente/săptămână · ${a.minutes} min · ${a.place === 'acasa' ? 'acasă' : 'la sală'} · nivel ${me.level}`];
          if (cp.warn) L.push('⚠️ Durerile par puternice. I-am recomandat un control medical înainte de efort și doar exerciții blânde.');
          me.chat = me.chat || []; me.chat.push({ id: ctx.uid('ms'), from: 'm', text: L.join('\n'), at: ctx.nowISO(), read: false, robo: true });
        }
        return ok({ ...homeFor(db, me, t, ctx), generated: prog.id });
      }
      if (p === '/api/me/robo' && m === 'GET') { const C = roboCtx(db, me, t, ctx); return ok({ messages: me.robo || [], intro: roboLib().answer('', C) }); }
      if (p === '/api/me/robo' && m === 'DELETE') { me.robo = []; return ok({ messages: [] }); }
      if (p === '/api/me/robo' && m === 'POST') {
        const tx = text(body.text, 600); if (!tx) return no(400, 'Scrie întrebarea.');
        const C = roboCtx(db, me, t, ctx), a = roboLib().answer(tx, C);
        const reply = ctx.aiReply ? { text: text(ctx.aiReply, 2500), actions: a.actions, chips: a.chips, ai: true } : a;
        me.robo = me.robo || [];
        me.robo.push({ id: ctx.uid('rb'), from: 'u', text: tx, at: ctx.nowISO() }, { id: ctx.uid('rb'), from: 'r', text: reply.text, actions: (reply.actions || []).slice(0, 4), chips: (reply.chips || []).slice(0, 4), at: ctx.nowISO() });
        if (me.robo.length > 80) me.robo.splice(0, me.robo.length - 80);
        return ok({ messages: me.robo });
      }
      if (p === '/api/me/food/kcal' && m === 'POST') {
        if (!dietLib().KCALS.includes(+body.kcal)) return no(400, 'Alege între 1400 și 3000 de calorii.');
        const cur = db.nutrition.find((x) => x.id === me.nutritionId), base = me.food || { goal: +body.kcal <= 1800 ? 'slabire' : +body.kcal >= 2800 ? 'masa' : 'mentinere', meals: cur && [3, 4, 5].includes(cur.meals.length) ? cur.meals.length : 4 };
        const P = foodInput({ ...base, kcal: +body.kcal }); me.food = { ...P, at: ctx.nowISO() };
        const plan = dietLib().generate(P, dietInfo(me, t)); savePersonalDiet(db, me, plan, 'auto', ctx.nowISO());
        return ok({ ...homeFor(db, me, t, ctx), diet: true });
      }
      // un singur aliment dintr-o masă
      if (p === '/api/me/food/item' && m === 'POST') {
        const cur = db.nutrition.find((x) => x.id === me.nutritionId), i = num(body.i, 0, 9);
        if (!cur || !cur.meals || !cur.meals[i]) return no(400, 'Nu am găsit masa.');
        const nm = dietLib().swapItem(cur.meals[i], String(body.k || ''), String(body.to || ''), me.food || {}); if (!nm) return no(400, 'Nu pot face schimbul ăsta. Alege altă variantă.');
        const plan = { ...cur, meals: cur.meals.map((x, j) => (j === i ? nm : { ...x })) }, own = cur.owner === me.id;
        plan.kcal = plan.meals.reduce((a, x) => a + x.kcal, 0); ['p', 'c', 'f'].forEach((k) => (plan[k] = plan.meals.reduce((a, x) => a + x[k], 0)));
        savePersonalDiet(db, me, { ...plan, name: own ? cur.name : cur.name + ' (al meu)', desc: cur.desc }, own ? cur.by || 'auto' : 'auto', own ? cur.at || ctx.nowISO() : ctx.nowISO());
        return ok({ ...homeFor(db, me, t, ctx), swapped: i });
      }
      // ce nu-i place să mănânce: se salvează și se schimbă mesele care le conțin
      if (p === '/api/me/food/prefs' && m === 'PUT') {
        const D = dietLib(), keys = D.LIKES.map((x) => x[0]), dis = (Array.isArray(body.dislikes) ? body.dislikes : []).filter((x) => keys.includes(x)).slice(0, 25);
        me.food = { ...(me.food || {}), dislikes: dis, likes: ((me.food || {}).likes || []).filter((x) => !dis.includes(x)), note: body.note !== undefined ? clean(body.note, 200) : (me.food || {}).note || '' };
        const cur = db.nutrition.find((x) => x.id === me.nutritionId); let changed = 0;
        if (cur && cur.owner === me.id && cur.meals) {
          const plan = { ...cur, meals: cur.meals.map((x) => ({ ...x })) };
          plan.meals.forEach((ml, i) => { const bad = D.itemsOf(ml).some((it) => dis.includes((D.FOODS[it.k] || {}).like)); if (!bad) return; const nm = D.swapMeal(plan, i, me.food); if (nm) { plan.meals[i] = nm; changed++; } });
          if (changed) { plan.kcal = plan.meals.reduce((a, x) => a + x.kcal, 0); ['p', 'c', 'f'].forEach((k) => (plan[k] = plan.meals.reduce((a, x) => a + x[k], 0))); savePersonalDiet(db, me, plan, cur.by || 'auto', cur.at || ctx.nowISO()); }
        }
        return ok({ ...homeFor(db, me, t, ctx), changed });
      }
      // dureri și exerciții care nu-i plac (le vede și sala, se folosesc la programul nou)
      if (p === '/api/me/prefs' && m === 'PUT') {
        const ids = new Set(db.exercises.map((e) => e.id));
        me.prefs = { pains: (Array.isArray(body.pains) ? body.pains : []).filter((x) => PAIN[x]).slice(0, 6), painLevel: ['usoara', 'moderata', 'puternica'].includes(body.painLevel) ? body.painLevel : '', exNo: [...new Set((Array.isArray(body.exNo) ? body.exNo : []).filter((x) => ids.has(x)))].slice(0, 40), note: clean(body.note, 300), at: ctx.nowISO() };
        return ok(homeFor(db, me, t, ctx));
      }
      // schimbă un exercițiu în programul lui (pentru totdeauna, nu doar azi)
      if (p === '/api/me/program/swap' && m === 'POST') {
        const cur = db.programs.find((x) => x.id === me.programId); if (!cur) return no(400, 'Nu ai un program ales.');
        const d = num(body.dayIdx, 0, 20), k = num(body.itemIdx, 0, 40), ex = db.exercises.find((e) => e.id === body.ex);
        if (!ex || !cur.days[d] || !cur.days[d].items[k]) return no(400, 'Nu am găsit exercițiul în program.');
        let prog = cur;
        if (cur.owner !== me.id) { const id = 'pr_sw_' + me.id; prog = { ...JSON.parse(JSON.stringify(cur)), id, owner: me.id, name: cur.name + ' (al meu)', from: cur.id }; db.programs = db.programs.filter((x) => x.id !== id); db.programs.push(prog); me.programId = id; }
        const it = prog.days[d].items[k], old = it.ex; if (old === ex.id) return ok(homeFor(db, me, t, ctx));
        prog.days[d].items[k] = { ...it, ex: ex.id, kg: 0, kgTxt: '', swappedFrom: it.swappedFrom || old };
        if (ex.muscle === 'Cardio' && !/min/.test(it.reps)) Object.assign(prog.days[d].items[k], { sets: 1, reps: '10 min', rest: 0 });
        else if (ex.muscle !== 'Cardio' && (it.rehab || /\d\s*s\b|min/.test(it.reps))) Object.assign(prog.days[d].items[k], { sets: Math.max(3, +it.sets || 3), reps: '10–12', rest: it.rest || 60, rehab: false });
        if (body.dislike) { me.prefs = { pains: [], exNo: [], ...(me.prefs || {}) }; if (!me.prefs.exNo.includes(old)) me.prefs.exNo.push(old); }
        return ok({ ...homeFor(db, me, t, ctx), swappedEx: ex.id });
      }
      if (p === '/api/me/food/swap' && m === 'POST') {
        const cur = db.nutrition.find((x) => x.id === me.nutritionId), i = num(body.i, 0, 9);
        if (!cur || !cur.meals || !cur.meals[i]) return no(400, 'Nu am găsit masa.');
        const plan = { ...cur, meals: cur.meals.map((x) => ({ ...x })) };
        const nm = dietLib().swapMeal(plan, i, me.food || {}); if (!nm) return no(400, 'Nu am găsit altă variantă potrivită pentru tine.');
        plan.meals[i] = nm; const own = cur.owner === me.id;
        savePersonalDiet(db, me, { ...plan, name: own ? cur.name : cur.name + ' (al meu)', desc: cur.desc }, own ? cur.by || 'auto' : 'auto', own ? cur.at || ctx.nowISO() : ctx.nowISO());
        if (me.meals && me.meals[t]) { const d = me.meals[t]; if (Array.isArray(d)) me.meals[t] = d.filter((x) => +x !== i); }
        return ok({ ...homeFor(db, me, t, ctx), swapped: i });
      }
      if (p === '/api/me/food' && m === 'POST') {
        const P = foodInput(body); me.food = { ...P, at: ctx.nowISO() };
        const plan = dietLib().generate(P, dietInfo(me, t)); savePersonalDiet(db, me, plan, 'auto', ctx.nowISO());
        return ok({ ...homeFor(db, me, t, ctx), diet: true });
      }
      if (p === '/api/me/look' && m === 'PUT') { const [L, e] = lookInput(body, rankOf(pointsOf(db, me, t).earned).idx, me.look); if (e) return no(400, e); me.look = L; return ok(homeFor(db, me, t, ctx)); }
      if (p === '/api/me/generate' && m === 'POST') { const prog = generateProgram(db, me, body); return ok({ ...homeFor(db, me, t, ctx), generated: prog.id }); }
      if (p === '/api/me/chat' && m === 'GET') { (me.chat || []).forEach((x) => { if (x.from === 'g') x.read = true; }); return ok({ messages: me.chat || [] }); }
      if (p === '/api/me/chat' && m === 'POST') {
        const tx = text(body.text, 1000); if (!tx) return no(400, 'Scrie mesajul.');
        me.chat = me.chat || []; me.chat.push({ id: ctx.uid('ms'), from: 'm', text: tx, at: ctx.nowISO(), read: false }); if (me.chat.length > 300) me.chat.splice(0, me.chat.length - 300);
        return ok({ messages: me.chat }, 201);
      }
      if (p === '/api/me/password' && m === 'PUT') {
        if (!ctx.check(String(body.old || ''), me.pass)) return no(400, 'Parola actuală nu e corectă.');
        if (String(body.new || '').length < 4) return no(400, 'Parola nouă trebuie să aibă minim 4 caractere.');
        me.pass = ctx.hash(String(body.new)); return ok({ ok: true }, 200, { session: { role: 'member', id: me.id } });
      }
      if (p === '/api/me/challenge' && m === 'POST') { me.challenges = me.challenges || {}; me.challenges[t] = !!body.done; return ok(homeFor(db, me, t, ctx)); }
      if (p === '/api/me/checkin' && m === 'POST') {
        if (db.settings.checkinFixedV !== 1) { db.settings.checkinFixed = '5HHBBG'; db.settings.checkinFixedV = 1; } const cc = String(body.code || '').trim().toUpperCase(); if (cc !== String(db.settings.checkinCode) && !(db.settings.checkinFixed && cc === db.settings.checkinFixed)) return no(400, 'Codul nu e corect. Îl găsești la recepție.');
        me.checkins = me.checkins || []; if (!me.checkins.includes(t)) { me.checkins.push(t); me.ciAt = me.ciAt || {}; me.ciAt[t] = ctx.time ? ctx.time() : ''; }
        return ok(homeFor(db, me, t, ctx));
      }
      if (p === '/api/me/workout/start' && m === 'POST') {
        const prog = db.programs.find((x) => x.id === body.programId); const day = prog && prog.days[num(body.dayIdx, 0, 20) || 0];
        const planned = day ? day.items.reduce((a, it) => a + (/min/.test(String(it.reps)) ? 1 : +it.sets || 1), 0) : 0;
        me.wo = { id: ctx.uid('ws'), at: Date.parse(ctx.nowISO()), programId: prog ? prog.id : '', dayIdx: num(body.dayIdx, 0, 20) || 0, planned, ticks: [] };
        return ok({ wo: woState(db, me, t, ctx) });
      }
      if (p === '/api/me/workout/tick' && m === 'POST') {
        const w = me.wo; if (!w || w.id !== body.woId) return no(409, 'Antrenamentul nu mai e activ. Închide-l și pornește-l din nou.');
        const key = clean(body.key, 90); if (!key) return no(400, 'Seria lipsește.');
        if (body.done === false) { w.ticks = w.ticks.filter((x) => x.key !== key); return ok({ wo: woState(db, me, t, ctx) }); }
        if (w.ticks.some((x) => x.key === key)) return ok({ wo: woState(db, me, t, ctx) });
        const now = Date.parse(ctx.nowISO()), last = w.ticks.length ? w.ticks[w.ticks.length - 1].at : w.at, cardio = num(body.cardioMin, 0, 120) || 0;
        if (!cardio && !(num(body.reps, 0, 500) > 0)) return no(400, 'Scrie câte repetări ai făcut, apoi bifează seria.');
        const need = cardio ? Math.round(cardio * 60 * 0.8) : WO_GAP;
        if (now - last < need * 1000) { const left = Math.ceil(need - (now - last) / 1000); return no(429, cardio ? `Cardio-ul durează ${cardio} minute. Mai ai ${Math.ceil(left / 60)} min până îl poți bifa.` : `Prea repede! Fă seria, apoi bifeaz-o. Mai poți bifa în ${left} s.`); }
        w.ticks.push({ key, at: now }); return ok({ wo: woState(db, me, t, ctx) });
      }
      if (p === '/api/me/workout' && m === 'POST') {
        const prog = db.programs.find((x) => x.id === body.programId);
        const sets = (Array.isArray(body.sets) ? body.sets : []).slice(0, 200).map((x) => ({ ex: clean(x.ex, 70), set: num(x.set, 1, 20), reps: num(x.reps, 0, 500), kg: num(x.kg, 0, 1000) })).filter((x) => x.ex);
        me.workouts = me.workouts || [];
        const live = me.wo && me.wo.id === body.woId ? me.wo : null, v = woCheck(db, me, t, ctx, live);
        const dur = live ? Math.max(1, Math.round((Date.parse(ctx.nowISO()) - live.at) / 6e4)) : num(body.duration, 0, 600) || 0;
        me.workouts.push({ id: ctx.uid('wo'), date: t, programId: prog ? prog.id : '', dayIdx: num(body.dayIdx, 0, 20) || 0, title: clean(body.title, 80), duration: dur, sets, note: clean(body.note, 300), valid: v.ok, why: v.ok ? '' : v.why });
        delete me.wo;
        me.workouts.sort((a, b) => a.date.localeCompare(b.date));
        return ok({ ...homeFor(db, me, t, ctx), woValid: v.ok, woWhy: v.ok ? '' : v.why }, 201);
      }
      if ((r = /^\/api\/me\/workout\/(\w+)$/.exec(p)) && m === 'DELETE') { me.workouts = (me.workouts || []).filter((w) => w.id !== r[1]); return ok(homeFor(db, me, t, ctx)); }
      if (p === '/api/me/weight' && m === 'POST') {
        const kg = num(body.kg, 25, 300); if (!kg) return no(400, 'Scrie greutatea în kg.');
        const d = isDate(body.date) ? body.date : t; me.weights = (me.weights || []).filter((w) => w.date !== d); me.weights.push({ date: d, kg }); me.weights.sort((a, b) => a.date.localeCompare(b.date));
        return ok(homeFor(db, me, t, ctx));
      }
      if (p === '/api/me/measure' && m === 'POST') {
        const x = { date: isDate(body.date) ? body.date : t }; let any = false;
        for (const k of ['chest', 'arm', 'waist', 'hips', 'thigh', 'calf', 'bodyFat']) { if (body[k] === undefined || body[k] === null || String(body[k]).trim() === '') continue; const v = num(body[k], 1, 300); if (v) { x[k] = v; any = true; } }
        if (!any) return no(400, 'Completează cel puțin o măsurătoare.');
        me.measures = (me.measures || []).filter((w) => w.date !== x.date); me.measures.push(x); me.measures.sort((a, b) => a.date.localeCompare(b.date));
        return ok(homeFor(db, me, t, ctx));
      }
      if (p === '/api/me/avatar' && m === 'POST') { if (!body.file) return no(400, 'Alege o poză.'); const old = me.avatar || null; me.avatar = String(body.file); return ok({ ...homeFor(db, me, t, ctx), avatarRemoved: old }); }
      if (p === '/api/me/aichar' && m === 'POST') {
        const info = aiCharInfo(db, me, t, ctx);
        if (!info.on) return no(403, 'Funcția nu e pornită de sală.');
        if (!ctx.aiFile) return no(503, ctx.demo ? 'În demonstrație nu se trimit poze la AI. În aplicația publicată, caracterul tău e gata în aproximativ 30 de secunde.' : 'Caracterul AI nu e configurat încă pe server.');
        if (info.left <= 0) return no(429, `Ai folosit cele ${info.per} caractere AI din luna asta. Revino luna viitoare!`);
        const old = me.aiChar || null; me.aiChar = String(ctx.aiFile); me.aiUse = [...(me.aiUse || []).slice(-30), t]; me.aiConsent = ctx.nowISO();
        me.look = { ...(me.look || {}), useAI: true };
        return ok({ ...homeFor(db, me, t, ctx), avatarRemoved: old });
      }
      if (p === '/api/me/aichar' && m === 'DELETE') { const old = me.aiChar || null; me.aiChar = ''; me.look = { ...(me.look || {}), useAI: false }; return ok({ ...homeFor(db, me, t, ctx), avatarRemoved: old }); }
      if (p === '/api/me/avatar' && m === 'DELETE') { const old = me.avatar || null; me.avatar = ''; return ok({ ...homeFor(db, me, t, ctx), avatarRemoved: old }); }
      if (p === '/api/me/photo' && m === 'POST') {
        if (!body.file) return no(400, 'Alege o poză.');
        me.photos = me.photos || []; me.photos.push({ id: ctx.uid('ph'), date: t, file: String(body.file), note: clean(body.note, 80) });
        return ok(homeFor(db, me, t, ctx), 201);
      }
      if ((r = /^\/api\/me\/photo\/(\w+)$/.exec(p)) && m === 'DELETE') { const ph = (me.photos || []).find((x) => x.id === r[1]); me.photos = (me.photos || []).filter((x) => x.id !== r[1]); return ok({ ...homeFor(db, me, t, ctx), removed: ph ? ph.file : null }); }
      if (p === '/api/me/meal' && m === 'POST') {
        me.meals = me.meals || {}; const d = isDate(body.date) ? body.date : t, i = num(body.idx, 0, 20);
        const set = new Set(me.meals[d] || []); body.done ? set.add(i) : set.delete(i); me.meals[d] = [...set];
        return ok(homeFor(db, me, t, ctx));
      }
      if (p === '/api/me/custom' && m === 'POST') {
        const { days, pnote } = customDays(db, body);
        if (!days.length) return no(400, 'Scrie cel puțin o zi: un exercițiu sau o notiță.');
        const id = 'pr_cu_' + me.id, prev = db.programs.find((x) => x.id === id);
        const prog = { id, owner: me.id, custom: true, name: clean(body.name, 60) || 'Programul meu', goal: '', level: '', daysPerWeek: days.length, desc: pnote || `${days.length} ${days.length === 1 ? 'zi' : 'zile'} de antrenament, scrise de tine.`, note: pnote, days, createdAt: prev ? prev.createdAt : t };
        db.programs = db.programs.filter((x) => x.id !== id); db.programs.push(prog); me.programId = id;
        return ok({ ...homeFor(db, me, t, ctx), saved: id });
      }
      if (p === '/api/me/custom' && m === 'DELETE') {
        const id = 'pr_cu_' + me.id; db.programs = db.programs.filter((x) => x.id !== id);
        if (me.programId === id) { const pub = db.programs.find((x) => !x.owner) || db.programs.find((x) => x.owner === me.id); me.programId = pub ? pub.id : ''; }
        return ok(homeFor(db, me, t, ctx));
      }
      if (p === '/api/me/custom' && m === 'GET') { const x = db.programs.find((y) => y.id === 'pr_cu_' + me.id); return ok({ program: x || null }); }
      if (p === '/api/me/program' && m === 'POST') { if (!db.programs.some((x) => x.id === body.programId && (!x.owner || x.owner === me.id))) return no(400, 'Program inexistent.'); me.programId = body.programId; return ok(homeFor(db, me, t, ctx)); }
      if (p === '/api/me/nutrition' && m === 'POST') { if (!db.nutrition.some((x) => x.id === body.nutritionId && (!x.owner || x.owner === me.id))) return no(400, 'Plan inexistent.'); me.nutritionId = body.nutritionId; return ok(homeFor(db, me, t, ctx)); }
      if (p === '/api/me/notifs' && m === 'GET') return ok({ notifs: (me.notifs || []).slice().reverse() });
      if (p === '/api/me/notifs/read' && m === 'POST') { (me.notifs || []).forEach((n) => (n.read = true)); return ok({ ok: true }); }
      if (p === '/api/me/push' && m === 'POST') {
        const sub = body.subscription; if (!sub || !sub.endpoint || !sub.keys) return no(400, 'Abonare invalidă.');
        me.push = (me.push || []).filter((x) => x.endpoint !== sub.endpoint); me.push.push({ endpoint: String(sub.endpoint).slice(0, 600), keys: { p256dh: String(sub.keys.p256dh).slice(0, 200), auth: String(sub.keys.auth).slice(0, 60) } });
        if (me.push.length > 5) me.push.shift();
        return ok({ ok: true });
      }
      if (p === '/api/me/push' && m === 'DELETE') { me.push = (me.push || []).filter((x) => x.endpoint !== body.endpoint); return ok({ ok: true }); }
      if (p === '/api/me/review' && m === 'POST') {
        db.reviews = db.reviews || []; const stars = Math.round(num(body.stars, 0, 5) || 0);
        if (body.skip && body.bookingId) { const b = (db.slotBk || []).find((x) => x.id === body.bookingId && x.memberId === me.id); if (b) b.noRate = true; return ok(homeFor(db, me, t, ctx)); }
        if (stars < 1) return no(400, 'Alege de la 1 la 5 stele.');
        let bk = null; if (body.bookingId) { bk = (db.slotBk || []).find((x) => x.id === body.bookingId && x.memberId === me.id); if (!bk) return no(404, 'Ora nu există.'); if (db.reviews.some((r) => r.bookingId === bk.id)) return no(409, 'Ai evaluat deja ora asta.'); }
        else if (db.reviews.some((r) => r.memberId === me.id && !r.bookingId && diff(t, r.date) < 30)) return no(409, 'Ai trimis deja o evaluare luna asta. Mulțumim!');
        const c = bkCfg(db);
        db.reviews.push({ id: ctx.uid('rv'), memberId: me.id, bookingId: bk ? bk.id : '', slot: bk ? bk.date + ' ' + bk.time : '', coach: c.coach || '', stars, tags: (Array.isArray(body.tags) ? body.tags : []).map((x) => clean(x, 30)).filter(Boolean).slice(0, 6), text: text(body.text, 600), anon: !!body.anon, date: t, at: ctx.nowISO() });
        return ok({ ...homeFor(db, me, t, ctx), reviewed: true });
      }
      if (p === '/api/me/slots' && m === 'GET') { const c = bkCfg(db), now = ctx.time ? ctx.time() : '00:00'; return ok({ cfg: bookPublic(c), days: c.on ? slotsWeek(db, t, c.ahead, t, now, me.id, false) : [], mine: myBookings(db, me, t) }); }
      if (p === '/api/me/slots' && m === 'POST') {
        const c = bkCfg(db), now = ctx.time ? ctx.time() : '00:00'; if (!c.on) return no(403, 'Programările nu sunt pornite momentan.');
        if (!isDate(body.date) || body.date < t || diff(body.date, t) >= c.ahead) return no(400, `Poți rezerva doar pentru următoarele ${c.ahead} zile.`);
        if (c.needSub && !['active', 'expiring'].includes(subOf(db, me, t).state)) return no(403, 'Ai nevoie de un abonament activ ca să rezervi. Treci pe la recepție.');
        const sl = slotsDay(db, body.date, t, now, me.id, false).find((x) => x.time === body.time); if (!sl) return no(400, 'Ora asta nu există în program.');
        if (sl.past) return no(400, 'Ora asta a trecut deja.'); if (sl.closed) return no(409, sl.reason ? `Ora asta e închisă de sală: ${sl.reason}.` : 'Ora asta e închisă de sală.'); if (sl.mine) return no(409, 'Ai deja rezervare la ora asta.');
        if (sl.free <= 0) return no(409, 'Nu mai sunt locuri libere la ora asta. Alege altă oră.');
        if (db.slotBk.filter((b) => b.memberId === me.id && b.date === body.date && b.status === 'ok').length >= c.perDay) return no(409, c.perDay === 1 ? 'Ai deja o rezervare în ziua asta. Anuleaz-o dacă vrei altă oră.' : `Poți avea maxim ${c.perDay} rezervări pe zi.`);
        db.slotBk.push({ id: ctx.uid('sb'), memberId: me.id, date: body.date, time: body.time, at: ctx.nowISO(), status: 'ok' });
        return ok({ ...homeFor(db, me, t, ctx), booked: true });
      }
      if ((r = /^\/api\/me\/slots\/(\w+)$/.exec(p)) && m === 'DELETE') {
        const c = bkCfg(db), b = db.slotBk.find((x) => x.id === r[1] && x.memberId === me.id && x.status === 'ok'); if (!b) return no(404, 'Rezervarea nu există.');
        const now = ctx.time ? ctx.time() : '00:00', minsLeft = diff(b.date, t) * 1440 + toMin(b.time) - toMin(now);
        if (minsLeft < c.cancelH * 60) return no(400, c.cancelH ? `Poți anula cu cel puțin ${c.cancelH} ${c.cancelH === 1 ? 'oră' : 'ore'} înainte. Sună la recepție.` : 'Ora a început deja.');
        b.status = 'anulat'; b.cancelAt = ctx.nowISO(); return ok(homeFor(db, me, t, ctx));
      }
      if (p === '/api/me/booking' && m === 'POST') {
        const sv = db.services.find((x) => x.id === body.serviceId); if (!sv) return no(400, 'Alege serviciul.');
        if (!isDate(body.date) || body.date < t) return no(400, 'Alege o dată de azi încolo.');
        if (!/^\d{2}:\d{2}$/.test(body.time || '')) return no(400, 'Alege ora.');
        if (db.bookings.some((b) => b.date === body.date && b.time === body.time && b.status !== 'anulat')) return no(409, 'Ora asta e deja ocupată. Alege alta.');
        db.bookings.push({ id: ctx.uid('bk'), memberId: me.id, serviceId: sv.id, date: body.date, time: body.time, status: 'pending', note: clean(body.note, 200), createdAt: t });
        return ok(homeFor(db, me, t, ctx), 201);
      }
      if ((r = /^\/api\/me\/booking\/(\w+)$/.exec(p)) && m === 'DELETE') { const b = db.bookings.find((x) => x.id === r[1] && x.memberId === me.id); if (b) b.status = 'anulat'; return ok(homeFor(db, me, t, ctx)); }
      if (p === '/api/me/gtix' && m === 'POST') {
        const r = gtOpen(db, me, t, ctx); if (r.err) return no(400, r.err);
        return ok({ win: r.win, ...homeFor(db, me, t, ctx) });
      }
      if (p === '/api/me/redeem' && m === 'POST') {
        const rw = db.rewards.find((x) => x.id === body.rewardId && !x.hidden); if (!rw) return no(400, 'Premiu inexistent.');
        if (pointsOf(db, me, t).balance < rw.points) return no(400, 'Nu ai încă destule puncte.');
        db.redemptions.push({ id: ctx.uid('rd'), memberId: me.id, rewardId: rw.id, name: rw.name, points: rw.points, at: t, status: 'nou' });
        return ok(homeFor(db, me, t, ctx), 201);
      }
      return no(404, 'Nu există.');
    }

    /* ======== ADMIN ======== */
    if (!p.startsWith('/api/admin')) return no(404, 'Nu există.');
    if (!s || s.role !== 'admin') return no(401, 'Intră ca administrator.');
    const A = '/api/admin';
    if (p === A + '/loyalty' && m === 'GET') {
      const cnt = { t3: 0, t6: 0, t12: 0 }, risk = [];
      for (const x of db.members) { const L = loyaltyOf(db, x, t); if (!L || !L.tier) continue; cnt[L.tier.k]++; if (diff(L.end, t) <= 3) risk.push({ memberId: x.id, name: x.name, tier: L.tier, end: L.end, deadline: L.deadline }); }
      risk.sort((a, b) => a.deadline.localeCompare(b.deadline));
      return ok({ ...loyCfg(db), grace: ptsGrace(db), cnt, risk });
    }
    if (p === A + '/points' && m === 'GET') {
      const lost = []; for (const x of db.members) for (const l of x.ptsLostLog || []) lost.push({ ...l, memberId: x.id, name: x.name });
      lost.sort((a, b) => String(b.at).localeCompare(String(a.at)));
      const soon = db.members.map((x) => ({ x, e: ptsExpiry(db, x) })).filter((o) => o.e && t <= o.e.deadline && o.e.subEnd <= add(t, 3)).map((o) => ({ memberId: o.x.id, name: o.x.name, subEnd: o.e.subEnd, deadline: o.e.deadline, pts: pointsOf(db, o.x, t).balance })).filter((o) => o.pts > 0).sort((a, b) => a.deadline.localeCompare(b.deadline));
      return ok({ on: db.settings.ptsExpire !== false, grace: ptsGrace(db), lost: lost.slice(0, 40), soon });
    }
    if (p === A + '/points/restore' && m === 'POST') {
      const x = db.members.find((y) => y.id === body.memberId), l = x && (x.ptsLostLog || []).find((y) => y.id === body.id);
      if (!l || l.restored) return no(404, 'Nu există.');
      l.restored = t; x.ptsLost = Math.max(0, (x.ptsLost || 0) - l.pts);
      notify(db, ctx, [x], 'Ți-am redat punctele 🎉', `${ptsW(l.pts)} sunt din nou în contul tău.`, 'abonament');
      return ok({ ok: true });
    }
    if (p === A + '/gtix' && m === 'GET') { const g = gtCfg(db); return ok({ on: g.on, pool: g.pool, left: gtLeft(g), wins: g.wins.slice().reverse() }); }
    if (p === A + '/gtix' && m === 'PUT') { const g = gtCfg(db); g.on = !!body.on && gtLeft(g) > 0; return ok({ on: g.on, pool: g.pool, left: gtLeft(g), wins: g.wins.slice().reverse() }); }
    if (p === A + '/overview' && m === 'GET') {
      const rows = db.members.map((x) => memberRow(db, x, t));
      return ok({
        stats: stats(db, t), checkinCode: db.settings.checkinCode, checkinFixed: (db.settings.checkinFixedV !== 1 && ((db.settings.checkinFixed = '5HHBBG'), (db.settings.checkinFixedV = 1)), db.settings.checkinFixed || (db.settings.checkinFixed = fixedCode(ctx))), settings: db.settings, aiImg: !!ctx.aiImg, aiMonth: db.members.reduce((n, x) => n + (x.aiUse || []).filter((d) => String(d).slice(0, 7) === t.slice(0, 7)).length, 0),
        expiring: rows.filter((x) => x.state === 'expiring').sort((a, b) => a.daysLeft - b.daysLeft),
        expired: rows.filter((x) => x.state === 'expired' && x.daysLeft >= -60).sort((a, b) => b.daysLeft - a.daysLeft),
        idle7: rows.filter((x) => (x.state === 'active' || x.state === 'expiring') && x.idle !== null && x.idle >= 7 && x.idle <= 14).sort((a, b) => b.idle - a.idle),
        idle14: rows.filter((x) => (x.state === 'active' || x.state === 'expiring') && (x.idle === null || x.idle > 14)).sort((a, b) => (b.idle || 999) - (a.idle || 999)),
        todayVisits: rows.filter((x) => x.ciToday || x.lastActive === t).sort((a, b) => String(b.ciToday || '').localeCompare(String(a.ciToday || ''))),
        reviews: reviewStats(db), reviewsNew: (db.reviews || []).filter((x) => diff(t, x.date) <= 7).length,
        slotsToday: (bkCfg(db), db.slotBk.filter((b) => b.date === t && b.status === 'ok').length),
        newSignups: rows.filter((x) => x.isNew).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
        chatUnread: db.members.reduce((a, x) => a + (x.chat || []).filter((y) => y.from === 'm' && !y.read).length, 0),
        reports: reports(db, t),
        bookings: db.bookings.filter((b) => b.date >= t && b.status !== 'anulat').sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).slice(0, 20).map((b) => ({ ...b, member: (db.members.find((x) => x.id === b.memberId) || {}).name, service: (db.services.find((x) => x.id === b.serviceId) || {}).name })),
        redemptions: db.redemptions.filter((x) => x.status === 'nou').map((x) => ({ ...x, member: (db.members.find((y) => y.id === x.memberId) || {}).name })),
        daily: dailyFor(db, t), dailyScheduled: Object.keys(db.daily).filter((d) => d >= t).length,
      });
    }
    if (p === A + '/members' && m === 'GET') {
      const qq = clean(q.q, 60).toLowerCase(), rows = db.members.map((x) => memberRow(db, x, t)).filter((x) => !qq || x.name.toLowerCase().includes(qq) || phoneKey(x.phone).includes(qq.replace(/\D/g, '') || '§'));
      const f = q.filter; const fl = f === 'active' ? rows.filter((x) => x.state === 'active' || x.state === 'expiring') : f === 'expiring' ? rows.filter((x) => x.state === 'expiring') : f === 'expired' ? rows.filter((x) => x.state === 'expired' || x.state === 'none') : f === 'idle' ? rows.filter((x) => x.idle === null || x.idle >= 7) : f === 'new' ? rows.filter((x) => x.isNew || (x.selfSignup && x.state === 'none')) : rows;
      return ok({ members: fl.sort((a, b) => a.name.localeCompare(b.name, 'ro')), tags: [...new Set(db.members.flatMap((x) => x.tags || []))] });
    }
    if (p === A + '/members' && m === 'POST') {
      const k = phoneKey(body.phone); if (db.members.some((x) => phoneKey(x.phone) === k)) return no(409, 'Există deja un membru cu acest telefon.');
      const mem = { id: ctx.uid('mb'), name: '', phone: '', email: '', pass: '', birth: '', sex: '', height: null, goal: '', targetWeight: null, level: 'începător', notes: '', tags: [], createdAt: t, programId: db.programs[0] ? db.programs[0].id : '', nutritionId: '', sub: {}, subLog: [], weights: [], measures: [], photos: [], workouts: [], checkins: [], challenges: {}, meals: {}, push: [], notifs: [], redeemed: [], weekGoal: 3 };
      const e = memberInput(body, mem); if (e) return no(400, e);
      const pw = String(body.password || '').trim() || phoneKey(mem.phone).slice(-4);
      mem.pass = ctx.hash(pw); mem.tags = (Array.isArray(body.tags) ? body.tags : String(body.tags || '').split(',')).map((x) => clean(x, 30)).filter(Boolean);
      if (body.planId) { const e2 = renewSub(db, mem, t, ctx, body); if (e2) return no(400, e2); }
      // greutatea e dată de sănătate: o notează membrul, după ce își dă acordul în aplicație
      db.members.push(mem);
      notify(db, ctx, [mem], `Bine ai venit la ${db.settings.name}! 💪`, 'Aici îți vezi abonamentul, antrenamentele, progresul și provocarea zilei.', 'bun-venit');
      return ok({ member: memberFull(db, mem, t), password: pw }, 201);
    }
    if ((r = /^\/api\/admin\/members\/(\w+)(\/.*)?$/.exec(p))) {
      const mem = db.members.find((x) => x.id === r[1]); if (!mem) return no(404, 'Membrul nu există.');
      const sub = r[2] || '';
      if (!sub && m === 'GET') { if (mem.isNew) delete mem.isNew; } if (!sub && m === 'GET') return ok({ member: memberFull(db, mem, t), bookings: db.bookings.filter((b) => b.memberId === mem.id) });
      if (!sub && m === 'PUT') {
        if (body.phone && phoneKey(body.phone) !== phoneKey(mem.phone) && db.members.some((x) => phoneKey(x.phone) === phoneKey(body.phone))) return no(409, 'Telefonul e folosit de alt membru.');
        const e = memberInput(body, mem); if (e) return no(400, e);
        if (body.notes !== undefined) mem.notes = text(body.notes, 1000);
        if (body.tags !== undefined) mem.tags = (Array.isArray(body.tags) ? body.tags : String(body.tags).split(',')).map((x) => clean(x, 30)).filter(Boolean);
        if (body.programId !== undefined) mem.programId = body.programId;
        if (body.nutritionId !== undefined) mem.nutritionId = body.nutritionId;
        if (body.subEnd !== undefined && isDate(body.subEnd) && mem.loyalSince === null) mem.loyalSince = t;
        if (body.subEnd !== undefined && isDate(body.subEnd)) { mem.sub = { ...(mem.sub || {}), end: body.subEnd, start: (mem.sub && mem.sub.start) || t }; mem.expiryNotified = {}; }
        let pw = null; if (body.resetPassword) { pw = String(body.password || '').trim() || phoneKey(mem.phone).slice(-4); mem.pass = ctx.hash(pw); }
        return ok({ member: memberFull(db, mem, t), password: pw });
      }
      if (!sub && m === 'DELETE') { db.members = db.members.filter((x) => x.id !== mem.id); db.bookings = db.bookings.filter((b) => b.memberId !== mem.id); db.slotBk = (db.slotBk || []).filter((b) => b.memberId !== mem.id); return ok({ ok: true, files: (mem.photos || []).map((x) => x.file), avatarRemoved: mem.avatar || null, aiRemoved: mem.aiChar || null }); }
      if (sub === '/renew' && m === 'POST') { const e = renewSub(db, mem, t, ctx, body); if (e) return no(400, e); notify(db, ctx, [mem], 'Abonament activ ✅', `Abonamentul tău e valabil până pe ${mem.sub.end.split('-').reverse().join('.')}. Spor la antrenamente!`, 'abonament'); return ok({ member: memberFull(db, mem, t) }, 201); }
      if ((r = /^\/renew\/(\w+)$/.exec(sub)) && m === 'DELETE') { mem.subLog = (mem.subLog || []).filter((x) => x.id !== r[1]); return ok({ member: memberFull(db, mem, t) }); }
      if (sub === '/checkin' && m === 'POST') { mem.checkins = mem.checkins || []; const already = mem.checkins.includes(t); if (!already) { mem.checkins.push(t); mem.ciAt = mem.ciAt || {}; mem.ciAt[t] = ctx.time ? ctx.time() : ''; } return ok({ member: memberFull(db, mem, t), already }); }
      if (sub === '/diet' && m === 'GET') { const pl = db.nutrition.find((x) => x.id === mem.nutritionId) || null; return ok({ plan: pl, food: mem.food || null, personal: !!(pl && pl.owner === mem.id) }); }
      if (sub === '/diet/auto' && m === 'POST') {
        if (body.food && !(mem.consent && mem.consent.v >= CONSENT_V)) return no(428, 'Membrul nu și-a dat încă acordul pentru datele de sănătate (alergii, preferințe). Îl poate da din aplicație, la Profil.');
        const P = foodInput(body.food ? body.food : mem.food || { goal: dietInfo(mem, t).kcalGoal });
        if (body.food) mem.food = { ...P, at: ctx.nowISO(), byAdmin: true };
        const pl = savePersonalDiet(db, mem, dietLib().generate(P, dietInfo(mem, t)), 'auto', ctx.nowISO());
        if (body.notify !== false) notify(db, ctx, [mem], 'Dieta ta e gata 🥗', `Ți-am pregătit un plan alimentar personal, ~${pl.kcal} kcal pe zi. Îl găsești la Nutriție.`, 'dieta', '/app.html#food');
        return ok({ plan: pl });
      }
      if (sub === '/program' && m === 'GET') { const cur = db.programs.find((x) => x.id === mem.programId) || null; return ok({ program: cur, mine: db.programs.find((x) => x.id === 'pr_ad_' + mem.id) || null }); }
      if (sub === '/program' && m === 'PUT') {
        const { days, pnote } = customDays(db, body); if (!days.length) return no(400, 'Adaugă cel puțin o zi cu un exercițiu sau o notiță.');
        const pid = 'pr_ad_' + mem.id, prev = db.programs.find((x) => x.id === pid);
        const prog = { id: pid, owner: mem.id, byGym: true, name: clean(body.name, 60) || 'Programul tău de la sală', goal: clean(body.goal, 60), level: clean(body.level, 20), daysPerWeek: days.length, desc: pnote || `${days.length} ${days.length === 1 ? 'zi' : 'zile'} de antrenament, făcute pentru tine de sală.`, note: pnote, days, createdAt: prev ? prev.createdAt : t, at: ctx.nowISO() };
        db.programs = db.programs.filter((x) => x.id !== pid); db.programs.push(prog); mem.programId = pid;
        if (body.notify !== false) notify(db, ctx, [mem], prev ? 'Sala ți-a actualizat programul 🏋️' : 'Ai un program nou de la sală 🏋️', `„${prog.name}”: ${days.length} ${days.length === 1 ? 'zi' : 'zile'} de antrenament, făcut special pentru tine. Îl găsești la Antrenament.`, 'program', '/app.html#train');
        return ok({ program: prog });
      }
      if (sub === '/program' && m === 'DELETE') { const pid = 'pr_ad_' + mem.id; db.programs = db.programs.filter((x) => x.id !== pid); if (mem.programId === pid) { const pub = db.programs.find((x) => !x.owner); mem.programId = pub ? pub.id : ''; } return ok({ ok: true }); }
      if (sub === '/diet' && m === 'PUT') {
        const meals = mealsInput(body.meals); if (!meals.length) return no(400, 'Adaugă cel puțin o masă.');
        const pl = savePersonalDiet(db, mem, { name: clean(body.name, 80) || 'Dieta mea personală', goal: clean(body.goal, 60), desc: text(body.desc, 400), meals }, 'admin', ctx.nowISO());
        if (body.notify) notify(db, ctx, [mem], 'Sala ți-a actualizat dieta 🥗', `Planul tău alimentar are acum ${pl.meals.length} mese, ~${pl.kcal} kcal pe zi. Vezi-l la Nutriție.`, 'dieta', '/app.html#food');
        return ok({ plan: pl });
      }
      if (sub === '/diet' && m === 'DELETE') { db.nutrition = db.nutrition.filter((x) => x.id !== 'nu_my_' + mem.id); if (mem.nutritionId === 'nu_my_' + mem.id) mem.nutritionId = ''; return ok({ ok: true }); }
      if (sub === '/notify' && m === 'POST') { const title = clean(body.title, 80), b = text(body.body, 500); if (!title || !b) return no(400, 'Scrie titlul și mesajul.'); return ok(notify(db, ctx, [mem], title, b)); }
      return no(404, 'Nu există.');
    }
    if (p === A + '/gallery' && m === 'POST') {
      if (!body.file) return no(400, 'Alege o poză.');
      db.gallery = db.gallery || [];
      if (db.gallery.length >= 200) return no(400, 'Galeria e plină (maxim 200 de poze). Șterge câteva mai vechi.');
      const cat = GALLERY_SECTIONS.some((x) => x.id === body.cat) ? body.cat : 'sala';
      const x = { id: ctx.uid('gl'), file: String(body.file), cat, caption: clean(body.caption, 140), order: Math.max(0, ...db.gallery.map((y) => y.order || 0)) + 1, date: t };
      db.gallery.push(x); return ok({ item: x }, 201);
    }
    if ((r = /^\/api\/admin\/gallery\/(\w+)$/.exec(p))) {
      const x = (db.gallery || []).find((y) => y.id === r[1]); if (!x) return no(404, 'Poza nu există.');
      if (m === 'PUT') {
        if (body.caption !== undefined) x.caption = clean(body.caption, 140);
        if (body.cat && GALLERY_SECTIONS.some((y) => y.id === body.cat)) x.cat = body.cat;
        if (body.move) { const same = db.gallery.filter((y) => y.cat === x.cat).sort((a, b) => a.order - b.order), i = same.indexOf(x), j = i + (body.move < 0 ? -1 : 1); if (same[j]) { const o = same[j].order; same[j].order = x.order; x.order = o; } }
        return ok({ item: x });
      }
      if (m === 'DELETE') { db.gallery = db.gallery.filter((y) => y.id !== x.id); return ok({ ok: true, galleryRemoved: x.file }); }
    }
    if (p === A + '/chats' && m === 'GET') {
      const th = db.members.filter((x) => (x.chat || []).length).map((x) => { const last = x.chat[x.chat.length - 1]; return { id: x.id, name: x.name, avatar: x.avatar || '', phone: x.phone, last: last.text, from: last.from, at: last.at, unread: x.chat.filter((y) => y.from === 'm' && !y.read).length }; }).sort((a, b) => b.at.localeCompare(a.at));
      return ok({ threads: th });
    }
    if ((r = /^\/api\/admin\/chats\/(\w+)$/.exec(p))) {
      const mem = db.members.find((x) => x.id === r[1]); if (!mem) return no(404, 'Membrul nu există.');
      if (m === 'GET') { (mem.chat || []).forEach((x) => { if (x.from === 'm') x.read = true; }); return ok({ messages: mem.chat || [], member: memberRow(db, mem, t) }); }
      if (m === 'POST') {
        const tx = text(body.text, 1000); if (!tx) return no(400, 'Scrie mesajul.');
        mem.chat = mem.chat || []; mem.chat.push({ id: ctx.uid('ms'), from: 'g', text: tx, at: ctx.nowISO(), read: false });
        if (ctx.push && (mem.push || []).length) ctx.push(mem, { title: `Mesaj de la ${db.settings.name}`, body: tx.slice(0, 160), url: '/app.html#chat', tag: 'chat' });
        return ok({ messages: mem.chat }, 201);
      }
    }
    if (p === A + '/settings' && m === 'PUT') {
      const st = db.settings;
      for (const k of ['name', 'tagline', 'phone', 'email', 'address', 'mapsUrl', 'instagram', 'facebook']) if (body[k] !== undefined) st[k] = clean(body[k], 200);
      if (body.whatsapp !== undefined) st.whatsapp = String(body.whatsapp).replace(/\D/g, '').replace(/^0/, '40');
      if (body.accent && /^#[0-9a-f]{6}$/i.test(body.accent)) st.accent = body.accent;
      if (body.dailyHour !== undefined) st.dailyHour = num(body.dailyHour, 0, 23) || 0;
      if (body.autoIdle !== undefined) st.autoIdle = body.autoIdle === true || body.autoIdle === 'true';
      if (body.onlyGym !== undefined) st.onlyGym = body.onlyGym === true || body.onlyGym === 'true';
      if (body.signup !== undefined) st.signup = body.signup === true || body.signup === 'true';
      if (body.aiChar !== undefined) st.aiChar = body.aiChar === true || body.aiChar === 'true';
      if (body.aiPer !== undefined) st.aiPer = num(body.aiPer, 1, 20) || 3;
      if (body.loyalty && typeof body.loyalty === 'object') { const L = body.loyalty, p = (v) => Math.round(num(v, 0, 90) || 0); st.loyalty = { on: L.on === true || L.on === 'true', t3: p(L.t3), t6: p(L.t6), t12: p(L.t12) }; }
      if (body.ptsExpire !== undefined) st.ptsExpire = body.ptsExpire === true || body.ptsExpire === 'true';
      if (body.ptsGrace !== undefined) st.ptsGrace = Math.min(30, Math.max(0, Math.round(Number(body.ptsGrace) || 0)));
      if (body.woMin !== undefined) st.woMin = Math.max(0, Math.min(120, Math.round(+body.woMin) || 0));
      if (body.woCheckin !== undefined) st.woCheckin = body.woCheckin === true || body.woCheckin === 'true';
      if (body.idleHour !== undefined) st.idleHour = num(body.idleHour, 6, 22) || 17;
      if (body.idleText7 !== undefined) st.idleText7 = text(body.idleText7, 400);
      if (body.idleText14 !== undefined) st.idleText14 = text(body.idleText14, 400);
      if (Array.isArray(body.hours)) st.hours = body.hours.slice(0, 7).map((h) => ({ d: clean(h.d, 40), h: clean(h.h, 40) })).filter((h) => h.d);
      return ok({ settings: st });
    }
    if (p === A + '/clans' && m === 'GET') return ok({ clans: clanBoard(db, t).map((c) => ({ ...c, code: (clanList(db).find((x) => x.id === c.id) || {}).code, members: clanMembers(db, c).map((x) => shortName(x.name)) })) });
    if ((r = /^\/api\/admin\/clans\/(\w+)$/.exec(p)) && m === 'DELETE') { const c = clanList(db).find((x) => x.id === r[1]); if (!c) return no(404, 'Clanul nu există.'); db.members.forEach((x) => { if (x.clan === c.id) delete x.clan; }); db.clans = clanList(db).filter((x) => x.id !== c.id); return ok({ ok: true }); }
    if (p === A + '/checkin-fixed' && m === 'POST') { db.settings.checkinFixed = fixedCode(ctx); return ok({ code: db.settings.checkinFixed }); }
    if (p === A + '/checkin-code' && m === 'POST') { db.settings.checkinCode = String(1000 + Math.floor(ctx.rand() * 9000)); db.settings.checkinDate = t; return ok({ code: db.settings.checkinCode }); }
    if (p === A + '/password' && m === 'PUT') {
      if (!ctx.check(String(body.old || ''), db.admin)) return no(400, 'Parola actuală e greșită.');
      if (String(body.new || '').length < 6) return no(400, 'Minim 6 caractere.');
      db.admin = ctx.hash(String(body.new)); return ok({ ok: true }, 200, { session: { role: 'admin' } });
    }
    if (p === A + '/notify' && m === 'POST') {
      const title = clean(body.title, 80), b = text(body.body, 500);
      if (!title || !b) return no(400, 'Scrie titlul și mesajul.');
      const list = targetMembers(db, t, body.target || 'all', body.ids);
      if (!list.length) return no(400, 'Niciun membru în grupul ales.');
      const res = notify(db, ctx, list, title, b, 'mesaj');
      db.sent.unshift({ id: ctx.uid('sn'), title, body: b, target: body.target || 'all', count: res.count, pushed: res.pushed, at: ctx.nowISO() }); db.sent = db.sent.slice(0, 100);
      return ok(res);
    }
    if (p === A + '/notify' && m === 'GET') return ok({ sent: db.sent, tags: [...new Set(db.members.flatMap((x) => x.tags || []))], counts: Object.fromEntries(['all', 'active', 'expiring', 'expired', 'inactive'].map((k) => [k, targetMembers(db, t, k).length])) });
    if (p === A + '/daily' && m === 'GET') {
      const days = Math.min(120, num(q.days, 7, 120) || 45), from = isDate(q.from) ? q.from : t;
      return ok({ days: Array.from({ length: days }, (_, i) => { const d = add(from, i); return { date: d, custom: !!db.daily[d], ...dailyFor(db, d) }; }), library: db.dailyLib.length });
    }
    if ((r = /^\/api\/admin\/daily\/(\d{4}-\d{2}-\d{2})$/.exec(p))) {
      if (m === 'DELETE') { delete db.daily[r[1]]; return ok({ ok: true }); }
      if (m === 'PUT') { const quote = text(body.quote, 300), challenge = text(body.challenge, 200); if (!quote || !challenge) return no(400, 'Completează citatul și provocarea.'); db.daily[r[1]] = { quote, author: clean(body.author, 60), challenge }; return ok({ ok: true }); }
    }
    if (p === A + '/daily/fill' && m === 'POST') {
      const n = Math.min(120, num(body.days, 1, 120) || 30); let made = 0;
      for (let i = 0; i < n; i++) { const d = add(t, i); if (!db.daily[d]) { db.daily[d] = { ...dailyFor(db, d) }; made++; } }
      return ok({ made });
    }
    if (p === A + '/daily/lib' && m === 'POST') { const quote = text(body.quote, 300), challenge = text(body.challenge, 200); if (!quote || !challenge) return no(400, 'Completează citatul și provocarea.'); db.dailyLib.push({ quote, author: clean(body.author, 60), challenge }); return ok({ library: db.dailyLib.length }); }
    if (p === A + '/reviews' && m === 'GET') { const L = (db.reviews || []).slice().sort((a, b) => String(b.at).localeCompare(String(a.at))).map((r) => { const mm = db.members.find((x) => x.id === r.memberId) || {}; return { ...r, name: r.anon ? 'Anonim' : mm.name || '—', memberId: r.anon ? '' : r.memberId }; }); return ok({ stats: reviewStats(db), reviews: L }); }
    if ((r = /^\/api\/admin\/reviews\/(\w+)$/.exec(p)) && m === 'DELETE') { db.reviews = (db.reviews || []).filter((x) => x.id !== r[1]); return ok({ ok: true }); }
    if (p === A + '/slots' && m === 'GET') { const c = bkCfg(db), from = isDate(q.from) ? q.from : t, now = ctx.time ? ctx.time() : '00:00'; return ok({ cfg: c, days: slotsWeek(db, from, 7, t, now, null, true), today: t }); }
    if (p === A + '/slots/config' && m === 'PUT') {
      const c = bkCfg(db);
      if (body.on !== undefined) c.on = !!body.on; if (body.needSub !== undefined) c.needSub = !!body.needSub;
      if (body.cap !== undefined) c.cap = Math.max(1, Math.min(500, Math.round(num(body.cap, 1, 500) || 10)));
      if (body.dur !== undefined) { const d = Math.round(num(body.dur, 15, 240) || 60); if (![30, 45, 60, 90, 120].includes(d)) return no(400, 'Durata poate fi 30, 45, 60, 90 sau 120 de minute.'); c.dur = d; }
      if (body.ahead !== undefined) c.ahead = Math.max(1, Math.min(30, Math.round(num(body.ahead, 1, 30) || 7)));
      if (body.cancelH !== undefined) c.cancelH = Math.max(0, Math.min(48, Math.round(num(body.cancelH, 0, 48) || 0)));
      if (body.perDay !== undefined) c.perDay = Math.max(1, Math.min(5, Math.round(num(body.perDay, 1, 5) || 1)));
      if (body.title !== undefined) c.title = clean(body.title, 60) || 'Antrenament'; if (body.coach !== undefined) c.coach = clean(body.coach, 60);
      if (Array.isArray(body.hours) && body.hours.length === 7) for (const h of body.hours) { const d = +h.d; if (!(d >= 0 && d <= 6)) continue; const a = toMin(h.from), b = toMin(h.to); if (h.on && (a === null || b === null || b <= a)) return no(400, `Verifică orele pentru ${DOW[d]}.`); c.hours[d] = { d, on: !!h.on, from: a === null ? c.hours[d].from : toHM(a), to: b === null ? c.hours[d].to : toHM(b), cap: Math.max(1, Math.min(500, Math.round(num(h.cap, 1, 500) || c.hours[d].cap || c.cap))) }; }
      return ok({ cfg: c });
    }
    if (p === A + '/slots/day' && m === 'PUT') { const c = bkCfg(db); if (!isDate(body.date)) return no(400, 'Ziua nu e corectă.'); if (body.cap === null || body.cap === '') delete c.dayCap[body.date]; else c.dayCap[body.date] = Math.max(0, Math.min(500, Math.round(num(body.cap, 0, 500) || 0))); return ok({ ok: true }); }
    if (p === A + '/slots/block' && m === 'POST') {
      const c = bkCfg(db), from = body.from, to = body.to || body.from, whole = !body.start && !body.end;
      if (!isDate(from) || !isDate(to)) return no(400, 'Alege ziua de început și de sfârșit.'); if (to < from) return no(400, 'Ziua de sfârșit e înainte de cea de început.');
      if (diff(to, from) > 366) return no(400, 'Perioada e prea lungă (maxim un an).');
      const k = { id: ctx.uid('bl'), from, to, reason: clean(body.reason, 80), at: ctx.nowISO() };
      if (!whole) { const a = toMin(body.start), b = toMin(body.end); if (a === null || b === null || b <= a) return no(400, 'Verifică orele intervalului (ex: 12:00 – 15:00).'); k.start = toHM(a); k.end = toHM(b); }
      c.blocks.push(k); c.blocks.sort((x, y) => (x.from + (x.start || '')).localeCompare(y.from + (y.start || '')));
      const hit = db.slotBk.filter((b) => b.status === 'ok' && b.date >= t && b.date >= from && b.date <= to && (whole || (toMin(b.time) < toMin(k.end) && toMin(b.time) + c.dur > toMin(k.start))));
      hit.forEach((b) => { b.status = 'anulat'; b.cancelAt = ctx.nowISO(); b.byGym = true; });
      const fd = (d) => d.split('-').reverse().slice(0, 2).join('.');
      for (const b of hit) { const mem = db.members.find((x) => x.id === b.memberId); if (mem) notify(db, ctx, [mem], 'Ora ta a fost anulată de sală', `Rezervarea din ${fd(b.date)}, ora ${b.time}, a fost anulată${k.reason ? ': ' + k.reason : ''}. Alege altă oră din aplicație.`, 'programare', '/app.html'); }
      return ok({ ok: true, block: k, cancelled: hit.length });
    }
    if ((r = /^\/api\/admin\/slots\/block\/(\w+)$/.exec(p)) && m === 'DELETE') { const c = bkCfg(db), n = c.blocks.length; c.blocks = c.blocks.filter((k) => k.id !== r[1]); if (c.blocks.length === n) return no(404, 'Perioada nu există.'); return ok({ ok: true }); }
    if (p === A + '/slots/slot' && m === 'PUT') {
      const c = bkCfg(db); if (!isDate(body.date) || toMin(body.time) === null) return no(400, 'Ora nu e corectă.'); const key = body.date + ' ' + body.time;
      if (body.cap === null || body.cap === '') delete c.capOv[key]; else if (body.cap !== undefined) c.capOv[key] = Math.max(0, Math.min(500, Math.round(num(body.cap, 0, 500) || 0)));
      if (body.closed !== undefined) { if (body.closed) c.closed[key] = true; else delete c.closed[key]; }
      if (body.closed) { const hit = db.slotBk.filter((b) => b.date === body.date && b.time === body.time && b.status === 'ok'); hit.forEach((b) => { b.status = 'anulat'; b.cancelAt = ctx.nowISO(); b.byGym = true; }); const ms = db.members.filter((m2) => hit.some((b) => b.memberId === m2.id)); if (ms.length) notify(db, ctx, ms, 'Ora ta a fost anulată de sală', `Rezervarea de ${body.date.split('-').reverse().join('.')}, ora ${body.time}, a fost anulată. Alege altă oră din aplicație.`, 'programare', '/app.html'); }
      return ok({ ok: true });
    }
    if (p === A + '/slots/book' && m === 'POST') {
      bkCfg(db); const mem = db.members.find((x) => x.id === body.memberId); if (!mem) return no(404, 'Membrul nu există.');
      if (!isDate(body.date) || toMin(body.time) === null) return no(400, 'Ora nu e corectă.');
      if (db.slotBk.some((b) => b.memberId === mem.id && b.date === body.date && b.time === body.time && b.status === 'ok')) return no(409, 'E deja programat la ora asta.');
      db.slotBk.push({ id: ctx.uid('sb'), memberId: mem.id, date: body.date, time: body.time, at: ctx.nowISO(), status: 'ok', by: 'sala' });
      notify(db, ctx, [mem], 'Te-am programat la sală ✅', `${body.date.split('-').reverse().join('.')}, ora ${body.time}. Te așteptăm!`, 'programare', '/app.html');
      return ok({ ok: true }, 201);
    }
    if ((r = /^\/api\/admin\/slots\/(\w+)$/.exec(p)) && m === 'DELETE') {
      bkCfg(db); const b = db.slotBk.find((x) => x.id === r[1] && x.status === 'ok'); if (!b) return no(404, 'Rezervarea nu există.');
      b.status = 'anulat'; b.cancelAt = ctx.nowISO(); b.byGym = true; const mem = db.members.find((x) => x.id === b.memberId);
      if (mem && body.notify !== false) notify(db, ctx, [mem], 'Rezervarea ta a fost anulată', `Ora de ${b.date.split('-').reverse().join('.')}, ${b.time}, a fost anulată de sală. Poți alege altă oră din aplicație.`, 'programare', '/app.html');
      return ok({ ok: true });
    }
    if (p === A + '/bookings' && m === 'GET') return ok({ bookings: db.bookings.slice().sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time)).map((b) => ({ ...b, member: (db.members.find((x) => x.id === b.memberId) || {}).name, phone: (db.members.find((x) => x.id === b.memberId) || {}).phone, service: (db.services.find((x) => x.id === b.serviceId) || {}).name })) });
    if ((r = /^\/api\/admin\/bookings\/(\w+)$/.exec(p)) && m === 'PUT') {
      const b = db.bookings.find((x) => x.id === r[1]); if (!b) return no(404, 'Nu există.');
      if (['pending', 'confirmed', 'anulat', 'done'].includes(body.status)) b.status = body.status;
      const mem = db.members.find((x) => x.id === b.memberId), sv = db.services.find((x) => x.id === b.serviceId);
      if (mem && body.status === 'confirmed') notify(db, ctx, [mem], 'Programare confirmată ✅', `${sv ? sv.name : 'Antrenament'} · ${b.date.split('-').reverse().join('.')} la ${b.time}. Te așteptăm!`, 'programare');
      if (mem && body.status === 'anulat') notify(db, ctx, [mem], 'Programare anulată', `Programarea din ${b.date.split('-').reverse().join('.')} la ${b.time} a fost anulată. Scrie-ne pentru altă oră.`, 'programare');
      return ok({ ok: true });
    }
    if ((r = /^\/api\/admin\/redemptions\/(\w+)$/.exec(p)) && m === 'PUT') { const x = db.redemptions.find((y) => y.id === r[1]); if (!x) return no(404, 'Nu există.'); if (['nou', 'acordat', 'refuzat'].includes(body.status)) x.status = body.status; return ok({ ok: true }); }

    /* liste simple: abonamente, anunțuri, servicii, premii, exerciții, programe, nutriție */
    const LISTS = {
      plans: ['pl', (b, x) => { x.name = clean(b.name, 60); x.price = num(b.price, 0, 1e6) || 0; x.days = num(b.days, 1, 3650) || 30; x.desc = clean(b.desc, 120); x.active = b.active !== false; if (!x.name) return 'Scrie numele.'; }],
      announcements: ['an', (b, x) => { x.title = clean(b.title, 100); x.body = text(b.body, 1500); x.type = ['program', 'noutate', 'oferta', 'eveniment'].includes(b.type) ? b.type : 'noutate'; x.date = isDate(b.date) ? b.date : x.date || ctx.today(); x.until = isDate(b.until) ? b.until : ''; x.pinned = !!b.pinned; if (!x.title || !x.body) return 'Completează titlul și textul.'; }],
      services: ['sv', (b, x) => { x.name = clean(b.name, 80); x.price = num(b.price, 0, 1e6) || 0; x.duration = num(b.duration, 10, 300) || 60; x.desc = clean(b.desc, 160); if (!x.name) return 'Scrie numele.'; }],
      rewards: ['rw', (b, x) => { x.name = clean(b.name, 80); x.points = num(b.points, 1, 1e6) || 100; x.desc = clean(b.desc, 120); x.hidden = b.visible === undefined ? !!x.hidden : !(b.visible === true || b.visible === 'true'); if (!x.name) return 'Scrie numele.'; }],
      machines: ['ap', (b, x) => { x.name = clean(b.name, 90); x.short = clean(b.short, 60); x.photo = clean(b.photo, 200); x.ex = db.exercises.some((e) => e.id === b.ex) ? b.ex : ''; x.muscles = clean(b.muscles, 120); const ls = (v) => (Array.isArray(v) ? v : String(v || '').split('\n')).map((y) => clean(y, 220)).filter(Boolean).slice(0, 10); x.setup = ls(b.setup); x.mistakes = ls(b.mistakes); x.order = num(b.order, 0, 999) || 0; if (!x.name) return 'Scrie numele aparatului.'; }],
      exercises: ['ex', (b, x) => { x.name = clean(b.name, 80); x.muscle = clean(b.muscle, 40); x.equipment = clean(b.equipment, 40); x.level = clean(b.level, 20); x.steps = (Array.isArray(b.steps) ? b.steps : String(b.steps || '').split('\n')).map((y) => clean(y, 300)).filter(Boolean).slice(0, 12); x.tip = clean(b.tip, 300); x.video = /^https?:\/\//.test(b.video || '') ? clean(b.video, 400) : 'https://www.youtube.com/results?search_query=' + encodeURIComponent(x.name + ' executie corecta'); if (!x.name) return 'Scrie numele.'; }],
      programs: ['pr', (b, x) => { x.name = clean(b.name, 80); x.goal = clean(b.goal, 60); x.level = clean(b.level, 20); x.desc = text(b.desc, 500); x.days = (Array.isArray(b.days) ? b.days : []).slice(0, 7).map((d) => ({ name: clean(d.name, 60), items: (Array.isArray(d.items) ? d.items : []).slice(0, 20).filter((i) => db.exercises.some((e) => e.id === i.ex)).map((i) => ({ ex: i.ex, sets: num(i.sets, 1, 20) || 3, reps: clean(i.reps, 20) || '10', kg: num(i.kg, 0, 1000) || 0, rest: num(i.rest, 0, 600) || 90 })) })).filter((d) => d.name); x.daysPerWeek = x.days.length; if (!x.name || !x.days.length) return 'Scrie numele și cel puțin o zi.'; }],
      nutrition: ['nu', (b, x) => { x.name = clean(b.name, 80); x.goal = clean(b.goal, 60); x.desc = text(b.desc, 400); x.meals = (Array.isArray(b.meals) ? b.meals : []).slice(0, 8).map((y) => ({ name: clean(y.name, 40), time: clean(y.time, 10), items: text(y.items, 300), kcal: num(y.kcal, 0, 5000) || 0, p: num(y.p, 0, 500) || 0, c: num(y.c, 0, 800) || 0, f: num(y.f, 0, 400) || 0 })).filter((y) => y.name); ['kcal', 'p', 'c', 'f'].forEach((k) => (x[k] = x.meals.reduce((a, y) => a + y[k], 0))); if (!x.name || !x.meals.length) return 'Scrie numele și cel puțin o masă.'; }],
    };
    if ((r = /^\/api\/admin\/(plans|announcements|services|rewards|exercises|programs|nutrition|machines)(?:\/(\w+))?$/.exec(p))) {
      const [, key, id] = r, [pref, fill] = LISTS[key], list = (db[key] = db[key] || []);
      if (!id && m === 'GET') return ok({ [key]: key === 'nutrition' || key === 'programs' ? list.filter((y) => !y.owner) : list });
      if (!id && m === 'POST') { const x = { id: ctx.uid(pref) }; const e = fill(body, x); if (e) return no(400, e); list.push(x); if (key === 'announcements' && body.notify) notify(db, ctx, targetMembers(db, t, 'active'), x.title, x.body.slice(0, 180), 'anunt'); if (key === 'rewards' && body.notify && !x.hidden) notify(db, ctx, targetMembers(db, t, 'active'), 'Premiu nou la sală 🎁', `${x.name} pentru ${x.points} de puncte${x.desc ? ' (' + x.desc + ')' : ''}. Strânge puncte venind la sală!`, 'premiu', '/app.html'); return ok({ item: x }, 201); }
      const x = list.find((y) => y.id === id); if (!x) return no(404, 'Nu există.');
      if (m === 'PUT') { const e = fill({ ...x, ...body }, x); return e ? no(400, e) : ok({ item: x }); }
      if (m === 'DELETE') { db[key] = list.filter((y) => y.id !== id); return ok({ ok: true }); }
    }
    return no(404, 'Nu există.');
  }

  /* ---------- sarcini automate (pe server, la fiecare minut) ---------- */
  const IDLE_DEF = { 7: 'Nu te-am mai văzut de o săptămână. Hai azi, chiar și pentru 30 de minute. Fiecare antrenament contează!', 14: 'Au trecut două săptămâni de la ultimul antrenament. Abonamentul tău e încă activ, nu-l lăsa să treacă degeaba. Te așteptăm!' };
  /* codul fix (6 caractere) de pe afișul tipărit: nu se schimbă zilnic; check-in tot o dată pe zi */
  function fixedCode(ctx) { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c = ''; for (let i = 0; i < 6; i++) c += A[Math.floor(ctx.rand() * A.length)]; return c; }
  function jobs(db, ctx) {
    const t = ctx.today(), hour = ctx.hour(), st = db.settings; let dirty = false;
    // cod nou de check-in în fiecare zi
    if (st.checkinDate !== t) { st.checkinCode = String(1000 + Math.floor(ctx.rand() * 9000)); st.checkinDate = t; dirty = true; }
    if (st.checkinFixedV !== 1) { st.checkinFixed = '5HHBBG'; st.checkinFixedV = 1; dirty = true; } // codul de pe afișul tipărit trimis sălii
    if (!st.checkinFixed) { st.checkinFixed = fixedCode(ctx); dirty = true; }
    if (!st.ptsSince) { st.ptsSince = t; dirty = true; }
    for (const m of db.members) if (ptsSweep(db, ctx, m, t)) dirty = true;
    // fidelitatea se pierde după zilele de grație fără reînnoire
    if (loyCfg(db).on) for (const m of db.members) {
      if (!m.sub || !m.sub.end || t <= add(m.sub.end, ptsGrace(db)) || m.loyLostFor === m.sub.end || m.loyalSince === null) continue;
      const before = loyaltyOf(db, m, m.sub.end); m.loyalSince = null; m.loyLostFor = m.sub.end; dirty = true;
      if (before && before.tier) notify(db, ctx, [m], 'Ai pierdut reducerea de fidelitate', `${String(m.name || '').split(' ')[0]}, abonamentul nu a fost reînnoit la timp, așa că reducerea de -${before.tier.pct}% (nivel ${before.tier.name}) s-a pierdut. Vechimea pornește de la zero când îl reînnoiești.`, 'abonament');
    }
    // reamintire cu o oră înainte de ora rezervată
    if (db.slotBk && db.slotBk.length && ctx.time) { const c = bkCfg(db), nowM = toMin(ctx.time()); for (const b of db.slotBk) { if (b.status !== 'ok' || b.date !== t || b.askR) continue; const after = nowM - (toMin(b.time) + c.dur); if (after >= 30 && after < 180) { b.askR = true; dirty = true; const mem = db.members.find((x) => x.id === b.memberId); if (mem) notify(db, ctx, [mem], 'Cum a fost antrenamentul? ⭐', `Spune-ne în 5 secunde cum a fost ora de la ${b.time}${c.coach ? ' cu ' + c.coach : ''}. Ne ajută să fim mai buni.`, 'evaluare', '/app.html'); } } }
    if (db.slotBk && db.slotBk.length && ctx.time) { const nowM = toMin(ctx.time()); for (const b of db.slotBk) { if (b.status !== 'ok' || b.date !== t || b.rem) continue; const left = toMin(b.time) - nowM; if (left <= 60 && left > 0) { b.rem = true; dirty = true; const mem = db.members.find((x) => x.id === b.memberId); if (mem) notify(db, ctx, [mem], 'Ne vedem într-o oră 💪', `Ai rezervare azi la ${b.time}. Dacă nu mai poți veni, anulează din aplicație, ca să eliberezi locul.`, 'programare', '/app.html'); } } }
    // amintire să bea apă, la 2 sau 3 ore, între 9 și 21 (doar dacă n-a ajuns la 8 pahare)
    if (ctx.push && hour >= 9 && hour < 21) for (const m of db.members) {
      const wr = m.waterRem; if (!wr || !wr.on || !(m.push || []).length) continue;
      const w = (m.water || {})[t] || 0; if (w >= 8) continue;
      const last = m.waterAt && m.waterAt.slice(0, 10) === t ? +m.waterAt.slice(11, 13) : null;
      if (last !== null && hour - last < (wr.every || 2)) continue;
      m.waterAt = t + 'T' + String(hour).padStart(2, '0'); dirty = true;
      ctx.push(m, { title: 'E timpul pentru un pahar de apă 💧', body: w ? `Ai băut ${w} din 8 pahare azi. Încă unul acum?` : 'N-ai notat niciun pahar azi. Bea unul acum și bifează-l în aplicație.', url: '/app.html#food', tag: 'apa' });
    }
    // motivația zilei, ca notificare, la ora aleasă
    st.dailySent = st.dailySent || '';
    if (hour >= (st.dailyHour || 8) && st.dailySent !== t) {
      st.dailySent = t; dirty = true; const d = dailyFor(db, t);
      for (const m of db.members) if ((m.push || []).length && subOf(db, m, t).state !== 'expired' && ctx.push) ctx.push(m, { title: 'Motivația zilei 💪', body: `„${d.quote}” · Provocarea de azi: ${d.challenge}`, url: '/app.html', tag: 'daily' });
    }
    // mesaj automat pentru cine n-a mai venit (abonament activ, 7 și 14 zile de absență)
    if (st.autoIdle !== false && hour >= (st.idleHour || 17)) {
      const sentNow = { 7: 0, 14: 0 };
      for (const m of db.members) {
        const s0 = subOf(db, m, t); if (s0.state !== 'active' && s0.state !== 'expiring') continue;
        const la = lastActive(m) || m.createdAt; if (!la) continue;
        const idle = diff(t, la), key = idle >= 14 ? 14 : idle >= 7 ? 7 : 0; if (!key) continue;
        m.idleNotified = m.idleNotified || {}; const k = la + ':' + key; if (m.idleNotified[k]) continue;
        if (key === 7 && idle >= 14) { m.idleNotified[la + ':7'] = true; }
        m.idleNotified[k] = true; dirty = true;
        const first = String(m.name || '').split(' ')[0];
        const txt = String((key === 7 ? st.idleText7 : st.idleText14) || IDLE_DEF[key]).replace(/\{nume\}/g, first);
        notify(db, ctx, [m], key === 7 ? `Ne e dor de tine, ${first}! 💪` : `${first}, te așteptăm înapoi`, txt, 'revino');
        sentNow[key]++;
      }
      for (const key of [7, 14]) if (sentNow[key]) { db.sent.unshift({ id: ctx.uid('sn'), title: `Automat: n-au mai venit de ${key} zile`, body: String((key === 7 ? st.idleText7 : st.idleText14) || IDLE_DEF[key]), target: 'auto', count: sentNow[key], pushed: 0, at: ctx.nowISO(), auto: true }); db.sent = db.sent.slice(0, 100); }
    }
    // notificări de expirare: cu 3 zile înainte, cu o zi înainte, în ziua expirării și după ce a expirat
    if (hour >= 10) for (const m of db.members) {
      const s = subOf(db, m, t); if (!s.end) continue; m.expiryNotified = m.expiryNotified || {};
      const first = String(m.name || '').split(' ')[0], end = s.end.split('-').reverse().join('.');
      const key = s.daysLeft === 3 ? 'd3' : s.daysLeft === 1 ? 'd1' : s.daysLeft === 0 ? 'd0' : s.daysLeft < 0 && s.daysLeft >= -3 ? 'exp' : null;
      if (!key || m.expiryNotified[key + s.end]) continue;
      m.expiryNotified[key + s.end] = true; dirty = true;
      const N = {
        d3: ['Abonamentul expiră în 3 zile ⏳', `${first}, abonamentul tău expiră pe ${end}. Reînnoiește-l la recepție ca să nu-ți pierzi seria! 💪`],
        d1: ['Abonamentul expiră mâine ⏳', `${first}, mâine e ultima zi de abonament. Treci pe la recepție să-l prelungești.`],
        d0: ['Abonamentul expiră azi', `${first}, azi e ultima zi a abonamentului tău. Reînnoiește-l la recepție și continuă antrenamentele. 💪`],
        exp: ['Abonamentul tău a expirat', `${first}, abonamentul tău a expirat pe ${end}. Te așteptăm la recepție să-l reînnoiești. Nu lăsa progresul să se piardă! 💪`],
      }[key];
      const px = ptsExpiry(db, m), bal = px ? pointsOf(db, m, t).balance : 0;
      const ly = loyaltyOf(db, m, t), dl = (px || ly || {}).deadline, lose = [px && bal > 0 && t <= px.deadline ? ptsW(bal) + ' strânse' : '', ly && ly.tier ? `reducerea de fidelitate de -${ly.tier.pct}% (nivel ${ly.tier.name})` : ''].filter(Boolean);
      const warn = dl && lose.length ? ` Atenție: dacă nu-l reînnoiești până pe ${dl.split('-').reverse().join('.')}, pierzi ${lose.join(' și ')}.` : '';
      notify(db, ctx, [m], N[0], N[1] + warn, 'abonament');
    }
    return dirty;
  }
  return { EXMETA, PAIN, route, jobs, subOf, add, diff, phoneKey, dailyFor, RANKS, rankOf, CARD_THEMES, CARD_PATTERNS, coachProfile, roboBrief, generateProgram, aiCharInfo, AI_STYLES };
});
