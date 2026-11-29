"use server";

import type {
  ListGeorefLocalitiesInput,
  QuoteCartShippingInput,
  QuoteProductShippingInput,
  ShippingQuoteResult,
} from "@/schemas/shippingConfig";
import {
  listPublicGeorefLocalitiesService,
  listPublicGeorefProvincesService,
  quoteCartShippingService,
  quoteProductShippingService,
  type GeorefLocalitiesListResult,
  type GeorefProvincesListResult,
} from "@/server/services/shippingConfigService";

export async function listPublicGeorefProvincesAction(): Promise<GeorefProvincesListResult> {
  return listPublicGeorefProvincesService();
}

export async function listPublicGeorefLocalitiesAction(
  input: ListGeorefLocalitiesInput
): Promise<GeorefLocalitiesListResult> {
  return listPublicGeorefLocalitiesService(input);
}

export async function quoteCartShippingAction(
  input: QuoteCartShippingInput
): Promise<ShippingQuoteResult> {
  return quoteCartShippingService(input);
}

export async function quoteProductShippingAction(
  input: QuoteProductShippingInput
): Promise<ShippingQuoteResult> {
  return quoteProductShippingService(input);
}
