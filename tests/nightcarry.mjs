/* Нічна зміна повністю належить місяцю, у якому почалась (рішення власника 2026-12-03, feature/no-night-carry):
   старі поля nightCarryOut / nightCarryIn ігноруються. Також мінімальна зарплата 2027 і відпускні.
   Еталонні суми — з прикладу власника: нічні 29.11, 30.11, 1.12, 2.12, 3.12 → листопад 2 зміни = 16 год нічного часу
   і 2 доплати, грудень 3 зміни = 24 год і 3 доплати (зміна 30.11 22:00 → 01.12 06:00 повністю в листопаді). */
import assert from 'node:assert/strict';
import { compute, getNormHours, getMinWage, nightHoursAdjustOf, buildVacationEntry } from '../js/calc.js';
import { inputsFromSaved } from '../js/pit.js';

const profile = { baseSalary: 5750, under26: 'no', ppk: 'no', insurance: 'yes' };
const resOf = (data, id) => compute(inputsFromSaved(data, id, profile));
const close = (a, b, msg, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${msg}: ${a} ≠ ${b}`);
const FLAGS = [{ nightCarryOut: true }, { nightCarryIn: true }, { nightCarryOut: true, nightCarryIn: true }, { nightCarryOut: false, nightCarryIn: false }];

// 1. Перехідних годин більше немає: прапорці ігноруються
for (const f of [{}, ...FLAGS]) assert.equal(nightHoursAdjustOf(f), 0, JSON.stringify(f));

// 2. Результат із прапорцями == результат без них (листопад і грудень)
const full = { morningShifts: '8', nightShifts: '5', overtimeDays: '1', overtimeNightShifts: '1' };
for (const id of ['2026-11', '2026-12']) {
  const plain = resOf(full, id);
  for (const f of FLAGS) assert.deepStrictEqual(resOf({ ...full, ...f }, id), plain, `${id} ${JSON.stringify(f)}`);
}
assert.equal(resOf({ nightCarryOut: true }, '2026-11').totalNightTimePay, 0, 'без нічних змін — 0');
assert.ok(!('nightHoursAdjust' in resOf(full, '2026-11')) && !('nightShiftHours' in resOf(full, '2026-11')), 'compute не має нових полів результату');

// 3. Сценарій: остання нічна зміна 30.11 (старий запис із nightCarryOut) → усі 8 год у листопаді;
//    грудень (старий запис із nightCarryIn) нічого не додає
const nov = { nightShifts: '2' }, dec = { nightShifts: '3' };
const novRes = resOf({ ...nov, nightCarryOut: true }, '2026-11'), decRes = resOf({ ...dec, nightCarryIn: true }, '2026-12');
close(novRes.totalNightTimePay, 2 * 8 * novRes.nightTariff, 'листопад: 2 × 8 год нічного часу');
close(novRes.totalNightTimePay, 96.16, 'листопад: нічний час, zł', 0.005);
assert.equal(novRes.totalNightShiftPay, 60, 'листопад: доплата 2 × 30');
close(decRes.totalNightTimePay, 3 * 8 * decRes.nightTariff, 'грудень: 3 × 8 год, без +6');
close(decRes.totalNightTimePay, 144.24, 'грудень: нічний час, zł', 0.005);
assert.equal(decRes.totalNightShiftPay, 90, 'грудень: доплата 3 × 30');
assert.deepStrictEqual(novRes, resOf(nov, '2026-11'));
assert.deepStrictEqual(decRes, resOf(dec, '2026-12'));

// 4. Відпускні (середнє за 3 місяці): прапорці не змінюють запис
const vac = { morningShifts: '8', nightShifts: '5', overtimeNightShifts: '1' };
const plainVac = buildVacationEntry('2026-11', vac, 5750);
for (const f of FLAGS) assert.deepStrictEqual(buildVacationEntry('2026-11', { ...vac, ...f }, 5750), plainVac, `відпускні ${JSON.stringify(f)}`);
close(plainVac.nightHours, 8 * (10 / 60) + 6 * 8, 'відпускні: 8 ранкових × 10 хв + 6 нічних × 8 год');
assert.equal(buildVacationEntry('2026-11', { nightCarryOut: true }, 5750).nightHours, 0);

// 5. inputsFromSaved: прапорці старих записів дають 0
for (const f of [{}, ...FLAGS]) assert.equal(inputsFromSaved({ nightShifts: '3', ...f }, '2026-12', profile).nightHoursAdjust, 0);

// 6. Мінімальна зарплата
assert.equal(getMinWage(2027), 4950);
assert.equal(getMinWage(2026), 4806);
const jan27 = resOf({ nightShifts: '1' }, '2027-01');

console.log(`  листопад 2026 (2 нічні, остання 30.11): час ${novRes.totalNightTimePay.toFixed(2)} zł, доплата ${novRes.totalNightShiftPay} zł, тариф ${novRes.nightTariff}`);
console.log(`  грудень 2026 (3 нічні): час ${decRes.totalNightTimePay.toFixed(2)} zł, доплата ${decRes.totalNightShiftPay} zł, тариф ${decRes.nightTariff}`);
console.log(`  січень 2027: мінімалка ${getMinWage(2027)}, норма ${getNormHours(2027, 0)} год, nightTariff ${jan27.nightTariff} zł/год`);
console.log('OK: нічна зміна в місяці початку, прапорці переходу ігноруються, мінімалка 2027');
