/* PPK роботодавця (1,5 %) в базі PIT і benefit tax 51 (рішення власника 2026-12-09, feature/ppk-employer-tax).
   Еталонний приклад — розрахунковий лист за листопад 2026. */
import assert from 'node:assert/strict';
import { CONFIG, compute } from '../js/calc.js';
import { pitBaseOf, pitExtra, pitForMonth, yearToDate, inputsFromSaved, PIT_LIMIT } from '../js/pit.js';
import { deductionsBreakdown } from '../js/breakdown.js';

const base = {
  baseSalary: 8893.8, stateDays: 21, schedDays: 21, regWorkedDays: 0,
  morningShifts: 0, nightShifts: 0, overtimeMorningShifts: 0, overtimeNightShifts: 0,
  weekendDays: 0, overtimeDays: 0, vacDays: 0, dailyUrlopBonus: 0, extraBonus: 0,
  bloodDonationDays: 0, l4Days: 0, isPremium: false,
  isUnder26: false, ppkActive: true, insuranceActive: false, l4DailyRateCached: null,
  presenceBonusPct: 0, qualityBonusPct: 0, year: 2026
};
const pitOf = r => { const b = pitBaseOf(r); return Math.max(0, Math.round(b * CONFIG.PIT - CONFIG.KWOTA_WOLNA)); };
const zusOf = r => (r.gross - r.l4Pay) * CONFIG.ZUS;

// 0. Константа
assert.equal(CONFIG.BENEFIT_TAX, 51);

// (а) Приклад із листа: PIT 601 (було 585), PIT + податок бенефіту 652
const r = compute(base);
assert.equal(r.gross, 8893.8);
assert.equal(Math.round(zusOf(r) * 100) / 100, 1219.34);
assert.equal(Math.round((r.gross - zusOf(r)) * 100) / 100, 7674.46);
assert.equal(r.ppkEmployer, 133.41);
assert.equal(pitBaseOf(r), 7508);
assert.equal(pitOf(r), 601);
assert.equal(pitOf(r) + CONFIG.BENEFIT_TAX, 652);
// net: PPK працівника 2 % віднімається, PPK роботодавця — ні
const nfz = Math.round((r.gross - zusOf(r)) * CONFIG.NFZ * 100) / 100;
assert.ok(Math.abs(r.net - (r.gross - zusOf(r) - nfz - 601 - r.gross * 0.02 - (CONFIG.BENEFIT_ZUS_NFZ + 51) + r.laundryAllowance)) < 1e-9);
// «Деталі» віддзеркалюють те саме: податок бенефіту 51, PIT 601, PPK роботодавця довідково
const bd = deductionsBreakdown(r, base, 0);
assert.equal(bd.rows.pit, 601);
assert.equal(bd.rows.benefitTax, 51);
assert.equal(bd.ppkEmployer, 133.41);
assert.ok(!('ppkEmployer' in bd.rows), 'PPK роботодавця не рядок відрахувань');
assert.equal(bd.total, Math.round((r.gross - r.net + r.laundryAllowance) * 100) / 100);
const oldNet = r.net + (601 - 585) - 3;   // як було: PIT 585, податок бенефіту 54
console.log(`  приклад листа: PIT 585 → 601, PIT + бенефіт 639 → 652, net ${oldNet.toFixed(2)} → ${r.net.toFixed(2)}`);

// (б) PPK вимкнено — PIT як раніше, ppkEmployer 0
const off = compute({ ...base, ppkActive: false });
assert.equal(off.ppkEmployer, 0);
assert.equal(pitBaseOf(off), 7374);
assert.equal(pitOf(off), 585);

// (в) До 26 років — PIT 0, PPK роботодавця не впливає
const u26 = compute({ ...base, isUnder26: true });
const u26off = compute({ ...base, isUnder26: true, ppkActive: false });
assert.equal(u26.ppkEmployer, 133.41);
// PIT 0: net = брутто − ZUS − NFZ − 2 % PPK працівника − бенефіт + прання, без жодного PIT
const nfzU = Math.round((u26.gross - zusOf(u26)) * CONFIG.NFZ * 100) / 100;
assert.ok(Math.abs(u26.net - (u26.gross - zusOf(u26) - nfzU - u26.gross * 0.02 - (CONFIG.BENEFIT_ZUS_NFZ + 51) + u26.laundryAllowance)) < 1e-9);
assert.ok(Math.abs((u26off.net - u26.net) - u26.gross * 0.02) < 1e-9, 'до 26: PPK роботодавця не змінює net');

// (г) pitBaseOf збігається з базою compute на 20 000 випадкових наборів: pit = max(0, round(база × 12 % − 300))
let seed = 1209;
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
for (let i = 0; i < 20000; i++) {
  const inp = { ...base, baseSalary: 3000 + rnd() * 15000, regWorkedDays: Math.floor(rnd() * 22), extraBonus: Math.floor(rnd() * 2000),
    ppkActive: rnd() < 0.5, l4Days: 0 };
  const res = compute(inp);
  const b = pitBaseOf(res);
  const expected = Math.max(0, Math.round(Math.round(Math.max(0, (res.gross - zusOf(res)) + res.ppkEmployer - CONFIG.KWOTA_WOLNA)) * CONFIG.PIT - CONFIG.KWOTA_WOLNA));
  assert.equal(Math.max(0, Math.round(b * CONFIG.PIT - CONFIG.KWOTA_WOLNA)), expected, `набір ${i}`);
  assert.equal(inp.ppkActive ? res.ppkEmployer > 0 : res.ppkEmployer === 0, true);
  // net у compute використовує той самий PIT
  const n2 = Math.round((res.gross - zusOf(res)) * CONFIG.NFZ * 100) / 100;
  const net = res.gross - zusOf(res) - n2 - expected - (inp.ppkActive ? res.gross * 0.02 : 0) - (CONFIG.BENEFIT_ZUS_NFZ + CONFIG.BENEFIT_TAX) + res.laundryAllowance;
  assert.ok(Object.is(net, res.net), `net набір ${i}`);
}

// (д) Поріг 120 000 враховує PPK роботодавця
const ytd = PIT_LIMIT - 7400;                  // під порогом лишається 7400 zł
assert.equal(pitExtra(off, ytd), 0);           // без PPK база 7374 вміщується
assert.ok(pitExtra(r, ytd) > 0, 'з PPK база 7508 перетинає поріг');
assert.equal(pitExtra(r, ytd), pitForMonth(7508, ytd) - 601);
// накопичення за рік: база з PPK більша на 134 zł
const rec = { '2026-01': { baseSalary: '8893.8', bonusTotalPct: 0 } };
const prof = { baseSalary: '8893.8', under26: 'no', ppk: 'yes', insurance: 'no' };
const withPpk = yearToDate(rec, '2026-02', prof).prev, withoutPpk = yearToDate(rec, '2026-02', { ...prof, ppk: 'no' }).prev;
assert.equal(withPpk, pitBaseOf(compute(inputsFromSaved(rec['2026-01'], '2026-01', prof))));
assert.ok(withPpk > withoutPpk, `накопичена база: ${withPpk} > ${withoutPpk}`);
assert.equal(yearToDate(rec, '2026-02', { ...prof, under26: 'yes' }).prev, 0);

console.log('OK: PPK роботодавця в базі PIT, податок бенефіту 51 (приклад листа 601 / 652, вимкнено, до 26, pitBaseOf, поріг 120 000)');
