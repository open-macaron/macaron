import { invalid } from "@sveltejs/kit";
import { command, form, query } from "$app/server";
import { z } from "zod";
import { DefaultsInput, EndpointEnabled, EndpointInput, OfferedInput, OpenRouterEndpointInput, SyncCatalogInput, UploadPricingInput } from "#lib/admin/forms.js";
import { requireAdmin } from "#lib/server/admin/access.js";
import { controller, fieldRefusal, unwrap } from "#lib/server/controller/index.js";
import {
  approveEndpoint as approve,
  listEndpointModels,
  listEndpoints,
  setEndpointDefaults,
  setEndpointEnabled as setEnabled,
  setEndpointOfferedModels,
  syncEndpointCatalog,
  uploadEndpointPricing,
} from "#lib/server/controller/generated/sdk.gen.js";
import { readPricing } from "./pricing.ts";

export const getEndpoints = query(async () => {
  requireAdmin();
  return unwrap(await listEndpoints({ client: controller() })).endpoints;
});

/** An endpoint's models, with their current prices. */
export const getEndpointModels = query(z.uuid(), async (id) => {
  requireAdmin();
  return unwrap(await listEndpointModels({ client: controller(), path: { id } })).models;
});

export const approveEndpoint = form(EndpointInput, async ({ pricing: file, ...endpoint }, issue) => {
  requireAdmin();
  const document = await readPricing(file);
  if ("problem" in document) invalid(issue.pricing(document.problem));
  const result = await approve({ client: controller(), body: { provider: "generic", ...endpoint, pricing: document.pricing } });
  const refusal = fieldRefusal(result);
  if (refusal !== undefined) invalid(refusal.field === "name" ? issue.name(refusal.message) : refusal.field === "pricing" ? issue.pricing(refusal.message) : issue.baseUrl(refusal.message));
  const approved = unwrap(result);
  void getEndpoints().refresh();
  return { id: approved.id, name: approved.name, baseUrl: approved.baseUrl };
});

/** Approves OpenRouter, with the models of its public catalog, none offered yet. */
export const approveOpenRouter = form(OpenRouterEndpointInput, async (endpoint, issue) => {
  requireAdmin();
  const result = await approve({ client: controller(), body: { provider: "openrouter", ...endpoint } });
  const refusal = fieldRefusal(result);
  if (refusal !== undefined) invalid(refusal.field === "name" ? issue.name(refusal.message) : refusal.message);
  const approved = unwrap(result);
  void getEndpoints().refresh();
  return { id: approved.id, name: approved.name };
});

export const setEndpointEnabled = command(EndpointEnabled, async ({ id, enabled }) => {
  requireAdmin();
  const endpoint = unwrap(await setEnabled({ client: controller(), path: { id }, body: { enabled } }));
  void getEndpoints().refresh();
  return { name: endpoint.name, enabled: endpoint.enabled };
});

/** Replaces a generic endpoint's catalog with a pricing document. */
export const uploadPricing = form(UploadPricingInput, async ({ endpointId, pricing: file }, issue) => {
  requireAdmin();
  const document = await readPricing(file);
  if ("problem" in document) invalid(issue.pricing(document.problem));
  const result = await uploadEndpointPricing({ client: controller(), path: { id: endpointId }, body: { pricing: document.pricing } });
  const refusal = fieldRefusal(result);
  if (refusal !== undefined) invalid(issue.pricing(refusal.message));
  const report = unwrap(result);
  void getEndpointModels(endpointId).refresh();
  return report;
});

/** Refreshes an endpoint's models and prices from its provider's catalog. */
export const syncCatalog = form(SyncCatalogInput, async ({ endpointId }) => {
  requireAdmin();
  const result = await syncEndpointCatalog({ client: controller(), path: { id: endpointId } });
  const refusal = fieldRefusal(result);
  if (refusal !== undefined) invalid(refusal.message);
  const report = unwrap(result);
  void getEndpointModels(endpointId).refresh();
  return report;
});

export const setOffered = form(OfferedInput, async ({ endpointId, modelIds }, issue) => {
  requireAdmin();
  const result = await setEndpointOfferedModels({ client: controller(), path: { id: endpointId }, body: { modelIds } });
  const refusal = fieldRefusal(result);
  if (refusal !== undefined) invalid(issue.modelIds(refusal.message));
  unwrap(result);
  void getEndpointModels(endpointId).refresh();
  return { offered: modelIds.length };
});

export const setDefaults = form(DefaultsInput, async ({ endpointId, modelId, fastModelId }, issue) => {
  requireAdmin();
  const result = await setEndpointDefaults({ client: controller(), path: { id: endpointId }, body: { modelId, fastModelId } });
  const refusal = fieldRefusal(result);
  if (refusal !== undefined) invalid(refusal.field === "fastModelId" ? issue.fastModelId(refusal.message) : issue.modelId(refusal.message));
  unwrap(result);
  void getEndpointModels(endpointId).refresh();
  return { saved: true };
});
