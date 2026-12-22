/**
 * Dynamic Buy vs. Rent + Invest Opportunity Cost Model (30-year horizon).
 *
 * Both paths maintain identical annual living cashflow:
 * - Year 0: Buyer pays down payment (price * downPct); Renter invests the same amount.
 * - Each year t = 1..30:
 *     buyerOutflow = annualMortgage (while t <= loanYears) + homeValue * annualHoldingCostRate
 *     renterOutflow = annualRent (growing at rentGrowthPct/yr)
 *     If buyerOutflow > renterOutflow: Renter invests the surplus into the portfolio.
 *     If renterOutflow > buyerOutflow: Buyer invests the surplus into a side portfolio.
 * - Net worth at year t:
 *     buyerNetWorth = homeValue(t) - remainingLoan(t) + buyerSidePortfolio(t)
 *     renterNetWorth = renterPortfolio(t)
 */

export function monthlyMortgagePayment(principal, annualRatePct, years) {
  if (principal <= 0 || years <= 0) return 0;
  const n = Math.round(years * 12);
  const r = annualRatePct / 100 / 12;
  if (r <= 0) return principal / n;
  const factor = Math.pow(1 + r, n);
  return (principal * r * factor) / (factor - 1);
}

export function simulateBuyVsRent({
  homePriceNtd,
  monthlyRentNtd,
  downPaymentPct = 20,
  mortgageRatePct = 2.32,
  loanYears = 30,
  investReturnPct = 6.0,
  rentGrowthPct = 1.5,
  priceGrowthPct = 2.0,
  holdingCostPct = 0.4, // 房屋稅、地價稅、保險與基礎修繕年持有率
  horizonYears = 30,
}) {
  const downPayment = homePriceNtd * (downPaymentPct / 100);
  const loanPrincipal = Math.max(0, homePriceNtd - downPayment);
  const monthlyPmt = monthlyMortgagePayment(loanPrincipal, mortgageRatePct, loanYears);
  const monthlyLoanRate = mortgageRatePct / 100 / 12;

  let homeValue = homePriceNtd;
  let remainingLoan = loanPrincipal;
  let buyerSidePortfolio = 0;
  let renterPortfolio = downPayment;
  let curAnnualRent = monthlyRentNtd * 12;

  const series = [
    {
      year: 0,
      buyerNetWorth: Math.round(downPayment),
      renterNetWorth: Math.round(downPayment),
      homeValue: Math.round(homeValue),
      remainingLoan: Math.round(remainingLoan),
      annualRent: Math.round(curAnnualRent),
      diff: 0,
    },
  ];

  let crossoverYear = null;
  let crossoverDirection = null; // 'buy_overtakes_rent' | 'rent_overtakes_buy'

  for (let yr = 1; yr <= horizonYears; yr++) {
    // Advance mortgage amortization 12 months
    let annualMortgagePaid = 0;
    if (yr <= loanYears && remainingLoan > 0) {
      for (let m = 0; m < 12; m++) {
        if (remainingLoan <= 0) break;
        const interest = remainingLoan * monthlyLoanRate;
        const principalPaid = Math.min(remainingLoan, monthlyPmt - interest);
        remainingLoan = Math.max(0, remainingLoan - principalPaid);
        annualMortgagePaid += interest + principalPaid;
      }
    }

    const annualHoldingCost = homeValue * (holdingCostPct / 100);
    const buyerOutflow = annualMortgagePaid + annualHoldingCost;
    const renterOutflow = curAnnualRent;

    // Compound existing portfolios first, then add mid-year averaged cashflow surplus
    const invRate = investReturnPct / 100;
    renterPortfolio *= 1 + invRate;
    buyerSidePortfolio *= 1 + invRate;

    const cashflowDiff = buyerOutflow - renterOutflow;
    if (cashflowDiff > 0) {
      renterPortfolio += cashflowDiff * (1 + invRate * 0.5);
    } else if (cashflowDiff < 0) {
      buyerSidePortfolio += Math.abs(cashflowDiff) * (1 + invRate * 0.5);
    }

    // Appreciate home value and grow rent for next year
    homeValue *= 1 + priceGrowthPct / 100;
    const buyerNetWorth = homeValue - remainingLoan + buyerSidePortfolio;
    const renterNetWorth = renterPortfolio;
    const prevDiff = series[yr - 1].buyerNetWorth - series[yr - 1].renterNetWorth;
    const curDiff = buyerNetWorth - renterNetWorth;

    if (crossoverYear === null && yr >= 2) {
      if (prevDiff <= 0 && curDiff > 0) {
        crossoverYear = yr;
        crossoverDirection = 'buy_overtakes_rent';
      } else if (prevDiff >= 0 && curDiff < 0) {
        crossoverYear = yr;
        crossoverDirection = 'rent_overtakes_buy';
      }
    }

    series.push({
      year: yr,
      buyerNetWorth: Math.round(buyerNetWorth),
      renterNetWorth: Math.round(renterNetWorth),
      homeValue: Math.round(homeValue),
      remainingLoan: Math.round(remainingLoan),
      annualRent: Math.round(curAnnualRent),
      diff: Math.round(curDiff),
    });

    curAnnualRent *= 1 + rentGrowthPct / 100;
  }

  return {
    monthlyMortgage: Math.round(monthlyPmt),
    downPayment: Math.round(downPayment),
    series,
    milestones: {
      y10: series[Math.min(10, horizonYears)],
      y20: series[Math.min(20, horizonYears)],
      y30: series[Math.min(30, horizonYears)],
    },
    crossoverYear,
    crossoverDirection,
  };
}
