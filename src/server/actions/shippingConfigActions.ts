"use server";

import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/session";
import type {
  CreateShippingMethodInput,
  DeleteShippingMethodInput,
  ListGeorefLocalitiesInput,
  ReorderShippingMethodsInput,
  ToggleShippingMethodActiveInput,
  UpdateShippingMethodInput,
} from "@/schemas/shippingConfig";
import {
  createShippingMethodService,
  deleteShippingMethodService,
  listGeorefLocalitiesAdminService,
  listGeorefProvincesAdminService,
  listShippingMethodsAdminService,
  reorderShippingMethodsService,
  toggleShippingMethodActiveService,
  updateShippingMethodService,
  type GeorefLocalitiesListResult,
  type GeorefProvincesListResult,
  type ShippingMethodDeleteResult,
  type ShippingMethodSingleResult,
  type ShippingMethodsListResult,
} from "@/server/services/shippingConfigService";

function revalidateShippingAdminPaths(): void {
  try {
    revalidatePath("/admin");
    revalidatePath("/admin/envios");
  } catch {
    // Silenciado en scripts CLI fuera del ciclo HTTP de Next.js
  }
}

async function resolveActorUserId(): Promise<string | null> {
  try {
    const session = await getSession();
    return session?.userId ?? null;
  } catch {
    return null;
  }
}

export async function listShippingMethodsAdminAction(): Promise<ShippingMethodsListResult> {
  const userId = await resolveActorUserId();
  return listShippingMethodsAdminService(userId);
}

export async function listGeorefProvincesAdminAction(): Promise<GeorefProvincesListResult> {
  const userId = await resolveActorUserId();
  return listGeorefProvincesAdminService(userId);
}

export async function listGeorefLocalitiesAdminAction(
  input: ListGeorefLocalitiesInput
): Promise<GeorefLocalitiesListResult> {
  const userId = await resolveActorUserId();
  return listGeorefLocalitiesAdminService(userId, input);
}

export async function createShippingMethodAction(
  input: CreateShippingMethodInput
): Promise<ShippingMethodSingleResult> {
  const userId = await resolveActorUserId();
  const result = await createShippingMethodService(userId, input);
  if (result.success) {
    revalidateShippingAdminPaths();
  }
  return result;
}

export async function updateShippingMethodAction(
  input: UpdateShippingMethodInput
): Promise<ShippingMethodSingleResult> {
  const userId = await resolveActorUserId();
  const result = await updateShippingMethodService(userId, input);
  if (result.success) {
    revalidateShippingAdminPaths();
  }
  return result;
}

export async function toggleShippingMethodActiveAction(
  input: ToggleShippingMethodActiveInput
): Promise<ShippingMethodSingleResult> {
  const userId = await resolveActorUserId();
  const result = await toggleShippingMethodActiveService(userId, input);
  if (result.success) {
    revalidateShippingAdminPaths();
  }
  return result;
}

export async function deleteShippingMethodAction(
  input: DeleteShippingMethodInput
): Promise<ShippingMethodDeleteResult> {
  const userId = await resolveActorUserId();
  const result = await deleteShippingMethodService(userId, input);
  if (result.success) {
    revalidateShippingAdminPaths();
  }
  return result;
}

export async function reorderShippingMethodsAction(
  input: ReorderShippingMethodsInput
): Promise<ShippingMethodsListResult> {
  const userId = await resolveActorUserId();
  const result = await reorderShippingMethodsService(userId, input);
  if (result.success) {
    revalidateShippingAdminPaths();
  }
  return result;
}
