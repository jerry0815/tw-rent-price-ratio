import test from 'node:test';
import assert from 'node:assert/strict';
import { monthlyMortgagePayment, simulateBuyVsRent } from '../web/src/buyVsRent.js';

test('monthlyMortgagePayment computes standard 30-year Taiwan mortgage accurately', () => {
  // 10,000,000 NTD at 2.32% over 30 years ≈ 38,582 NTD/mo
  const pmt = monthlyMortgagePayment(10_000_000, 2.32, 30);
  assert.ok(pmt > 38_400 && pmt < 38_700, `Expected ~38582, got ${pmt}`);
});

test('simulateBuyVsRent returns 31 yearly points and valid milestones with zero NaN', () => {
  const res = simulateBuyVsRent({
    homePriceNtd: 20_000_000,
    monthlyRentNtd: 35_000,
    downPaymentPct: 20,
    mortgageRatePct: 2.32,
    loanYears: 30,
    investReturnPct: 6.0,
    rentGrowthPct: 1.5,
    priceGrowthPct: 2.0,
  });

  assert.equal(res.series.length, 31);
  assert.equal(res.downPayment, 4_000_000);
  assert.equal(res.milestones.y10.year, 10);
  assert.equal(res.milestones.y20.year, 20);
  assert.equal(res.milestones.y30.year, 30);
  assert.equal(res.milestones.y30.remainingLoan, 0);
  for (const pt of res.series) {
    assert.ok(Number.isFinite(pt.buyerNetWorth));
    assert.ok(Number.isFinite(pt.renterNetWorth));
  }
});

test('simulateBuyVsRent detects crossover when house appreciation outpaces low investment return', () => {
  const res = simulateBuyVsRent({
    homePriceNtd: 15_000_000,
    monthlyRentNtd: 35_000,
    downPaymentPct: 20,
    mortgageRatePct: 2.2,
    loanYears: 30,
    investReturnPct: 3.0,
    rentGrowthPct: 2.0,
    priceGrowthPct: 4.5,
  });
  assert.ok(res.milestones.y30.buyerNetWorth > res.milestones.y30.renterNetWorth);
});
