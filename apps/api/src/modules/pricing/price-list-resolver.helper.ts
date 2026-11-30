/**
 * SALES-025 — public helper path for the price-list fallback resolver.
 * Implementation lives in common/ so sales does not import across slices.
 */
export { resolvePriceListId } from '../../common/price-list-resolver';
export type { PriceListResolutionParams } from '../../common/price-list-resolver';
