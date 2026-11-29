/**
 * SALES-022 — public helper path for the price-list version resolver.
 * Implementation lives in common/ so sales does not import across slices.
 */
export { getEffectivePrice } from '../../common/price-list-versions';
export type { EffectivePrice } from '../../common/price-list-versions';
