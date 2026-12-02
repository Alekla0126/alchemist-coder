import { describe, expect, it } from 'vitest';
import { calculateFounder, cleanMetric, emptyPlan, founderBrief, readPlan } from '../src/renderer/src/founder-model';
describe('Founder Studio', () => {
  it('calculates manual monthly economics without treating revenue as profit', () => {
    const m = { customers: 250, monthlyPrice: 19, variableCost: 2, fixedCost: 150, marketingCost: 100, targetMrr: 5000 };
    expect(calculateFounder(m)).toEqual({ mrr: 4750, operatingCost: 750, profit: 4000, annualized: 57000, breakEvenCustomers: 15, customersToTarget: 14 });
  });
  it('handles zero price and negative margins', () => {
    expect(calculateFounder(emptyPlan().metrics).breakEvenCustomers).toBeNull();
    expect(calculateFounder({ ...emptyPlan().metrics, monthlyPrice: 1, variableCost: 2 }).breakEvenCustomers).toBeNull();
    expect(calculateFounder(emptyPlan().metrics).customersToTarget).toBeNull();
  });
  it('validates persisted input and prepares an explicitly hypothetical brief', () => {
    expect(cleanMetric('customers', -4)).toBe(0);
    expect(cleanMetric('customers', 4.8)).toBe(4);
    expect(readPlan('null')).toEqual(emptyPlan());
    expect(readPlan(JSON.stringify({ ...emptyPlan(), stage: 'invalid', complete: ['grow','grow','fake'] })).complete).toEqual(['grow']);
    expect(founderBrief(emptyPlan(), false)).toContain('not verified revenue');
  });
});
