import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countryFromGeo, daysOut, median, monthEndIso, monthIndex, monthLabel, normalizeGpu, num, percentile } from '../collector/normalize.ts';

test('normalizeGpu: H100 variants', () => {
  assert.deepEqual(normalizeGpu('H100 SXM'), { model: 'H100', variant: 'SXM' });
  assert.deepEqual(normalizeGpu('NVIDIA H100 80GB HBM3'), { model: 'H100', variant: 'SXM' });
  assert.deepEqual(normalizeGpu('H100 (80 GB SXM5)'), { model: 'H100', variant: 'SXM' });
  assert.deepEqual(normalizeGpu('h100_80gb'), { model: 'H100', variant: 'SXM' });
  assert.deepEqual(normalizeGpu('NVIDIA H100 PCIe'), { model: 'H100', variant: 'PCIe' });
  assert.deepEqual(normalizeGpu('H100 PCIE'), { model: 'H100', variant: 'PCIe' });
  assert.deepEqual(normalizeGpu('H100 NVL'), { model: 'H100', variant: 'NVL' });
});

test('normalizeGpu: other models', () => {
  const cases: Array<[string, string]> = [
    ['H200', 'H200'], ['H200 NVL', 'H200'], ['NVIDIA B200', 'B200'], ['B300', 'B300'], ['GB200 NVL72', 'GB200'],
    ['A100-SXM4-80GB', 'A100'], ['A100 PCIE', 'A100'], ['NVIDIA A100 80GB PCIe', 'A100'], ['L40S', 'L40S'], ['L40', 'L40'], ['L4', 'L4'],
    ['RTX 4090', 'RTX 4090'], ['GeForce RTX 5090', 'RTX 5090'], ['RTX A6000', 'RTX A6000'], ['A6000', 'RTX A6000'],
    ['RTX PRO 6000 WS', 'RTX PRO 6000'], ['RTX 6000Ada', 'RTX 6000 Ada'], ['MI300X', 'MI300X'], ['A10', 'A10'], ['H20', 'H20'],
  ];
  for (const [raw, model] of cases) assert.equal(normalizeGpu(raw)?.model, model, raw);
  assert.equal(normalizeGpu('H200 NVL')?.variant, 'NVL');
  assert.equal(normalizeGpu('A100 PCIE')?.variant, 'PCIe');
});

test('normalizeGpu: unknown / empty', () => {
  assert.equal(normalizeGpu(''), undefined);
  assert.equal(normalizeGpu(null), undefined);
  assert.equal(normalizeGpu('Quadro K2200 potato'), undefined);
});

test('num parses numbers and numeric strings', () => {
  assert.equal(num('17.420000'), 17.42);
  assert.equal(num('$1,234.5'), 1234.5);
  assert.equal(num(3), 3);
  assert.equal(num(null), undefined);
  assert.equal(num(''), undefined);
  assert.equal(num('abc'), undefined);
});

test('percentile/median', () => {
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(percentile([1, 2, 3, 4, 5], 0.25), 2);
  assert.equal(percentile([7], 0.9), 7);
  assert.ok(Number.isNaN(percentile([], 0.5)));
  assert.equal(median([5, 1, 3]), 3);
});

test('dates', () => {
  assert.equal(monthIndex('January'), 0);
  assert.equal(monthIndex('DEC'), 11);
  assert.equal(monthIndex('foo'), undefined);
  assert.equal(monthEndIso(2027, 1), '2027-02-28');
  assert.equal(monthEndIso(2028, 1), '2028-02-29');
  assert.equal(monthEndIso(2026, 11), '2026-12-31');
  assert.equal(monthLabel(2027, 0), 'Jan 2027');
  assert.equal(daysOut('2026-12-31', new Date('2026-12-07T00:00:00Z')), 24);
  assert.equal(daysOut('2026-01-01', new Date('2026-12-07T00:00:00Z')), 0);
  assert.equal(countryFromGeo('Washington, US'), 'US');
  assert.equal(countryFromGeo(''), undefined);
});
