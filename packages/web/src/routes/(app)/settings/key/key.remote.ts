import { invalid } from "@sveltejs/kit";
import { command, form, query } from "$app/server";
import { z } from "zod";
import { AddKeyInput, CapInput, HISTORY_PAGE, ModelPreferenceInput, ReplaceKeyInput, TargetInput, TokenCapInput } from "#lib/keys/forms.js";
import { requireUser } from "#lib/server/admin/access.js";
import { controller, errorCode, fieldRefusal, unwrap, unwrapEmpty } from "#lib/server/controller/index.js";
import {
  addMyLlmKey,
  deleteMyLlmKey,
  getMyLlmKeyEvents,
  getMyLlmKeys,
  getMyModels,
  removeMyLlmKeyTarget,
  replaceMyLlmKey,
  setMyLlmKeyTarget,
  setMyModels,
  updateMyLlmKey,
} from "#lib/server/controller/generated/sdk.gen.js";

/** The signed-in user's keys (never the keys themselves), what each pays for, the endpoints they may pick, and until when they may change them. */
export const getMyKeys = query(async () => {
  requireUser();
  return unwrap(await getMyLlmKeys({ client: controller() }));
});

/** A page of the keys' history, newest first; `before` is the previous page's cursor. */
export const getKeyEvents = query(z.object({ before: z.string().max(200).optional(), limit: z.int().min(1).max(100).default(25) }), async ({ before, limit }) => {
  requireUser();
  return unwrap(await getMyLlmKeyEvents({ client: controller(), query: before === undefined ? { limit } : { before, limit } }));
});

/** Saved, or why not when the form can't show it on a field. */
export type SaveOutcome = { readonly saved: true; readonly name: string; readonly endpointName: string; readonly last4: string; readonly missingModels: readonly string[] } | { readonly saved: false; readonly reason: "fresh_session_required" };

/**
 * What both key forms do with the controller's answer: a field refusal (`refuse` shows it on its
 * field), an error code, or the saved key.
 */
function saved(result: Awaited<ReturnType<typeof addMyLlmKey>>, refuse: (field: string, message: string) => never): SaveOutcome {
  // Refused or not, the attempt is in the history.
  void getKeyEvents({ limit: HISTORY_PAGE }).refresh();
  const refusal = fieldRefusal(result);
  if (refusal !== undefined) refuse(refusal.field, refusal.message);
  const code = errorCode(result);
  if (code === "fresh_session_required") return { saved: false, reason: code };
  if (code === "too_many_attempts") invalid("You tried 5 keys within the last hour. Try again later.");
  if (code === "key_storage_unavailable") invalid("This deployment can't store keys yet. Ask an administrator.");
  const { key, missingModels } = unwrap(result);
  void getMyKeys().refresh();
  return { saved: true, name: key.name, endpointName: key.endpoint.name, last4: key.last4, missingModels };
}

export const addKey = form(AddKeyInput, async ({ name, endpointId, _key }, issue): Promise<SaveOutcome> => {
  requireUser();
  return saved(await addMyLlmKey({ client: controller(), body: { name, endpointId, key: _key } }), (field, message) =>
    invalid(field === "endpointId" ? issue.endpointId(message) : field === "name" ? issue.name(message) : field === "key" ? issue._key(message) : message),
  );
});

export const replaceKey = form(ReplaceKeyInput, async ({ keyId, endpointId, _key }, issue): Promise<SaveOutcome> => {
  requireUser();
  return saved(await replaceMyLlmKey({ client: controller(), path: { id: keyId }, body: { endpointId, key: _key } }), (field, message) =>
    invalid(field === "endpointId" ? issue.endpointId(message) : field === "key" ? issue._key(message) : message),
  );
});

export const deleteKey = command(z.uuid(), async (id): Promise<{ readonly deleted: boolean }> => {
  requireUser();
  const result = await deleteMyLlmKey({ client: controller(), path: { id } });
  if (errorCode(result) === "fresh_session_required") return { deleted: false };
  unwrapEmpty(result);
  void getMyKeys().refresh();
  void getKeyEvents({ limit: HISTORY_PAGE }).refresh();
  return { deleted: true };
});

export const makeDefault = command(z.uuid(), async (id) => {
  requireUser();
  const key = unwrap(await updateMyLlmKey({ client: controller(), path: { id }, body: { isDefault: true } }));
  void getMyKeys().refresh();
  return { name: key.name };
});

export const setCap = form(CapInput, async ({ keyId, monthlyCapUsd }) => {
  requireUser();
  const key = unwrap(await updateMyLlmKey({ client: controller(), path: { id: keyId }, body: { monthlyCapUsd } }));
  void getMyKeys().refresh();
  return { name: key.name, monthlyCapUsd: key.month.monthlyCapUsd };
});

export const setTokenCap = form(TokenCapInput, async ({ keyId, monthlyTokenCapMillions }) => {
  requireUser();
  const monthlyTokenCap = monthlyTokenCapMillions === null ? null : monthlyTokenCapMillions * 1_000_000;
  const key = unwrap(await updateMyLlmKey({ client: controller(), path: { id: keyId }, body: { monthlyTokenCap } }));
  void getMyKeys().refresh();
  return { name: key.name, monthlyTokenCap: key.month.monthlyTokenCap };
});

/** Bills the runs on an organisation or repository to one key; setting it again moves it. */
export const setTarget = form(TargetInput, async ({ target, keyId }, issue) => {
  requireUser();
  const result = await setMyLlmKeyTarget({ client: controller(), body: { target, keyId } });
  const refusal = fieldRefusal(result);
  if (refusal !== undefined) invalid(refusal.field === "keyId" ? issue.keyId(refusal.message) : issue.target(refusal.message));
  unwrapEmpty(result);
  void getMyKeys().refresh();
  return { target: target.toLowerCase() };
});

export const removeTarget = command(z.string().min(1).max(141), async (target) => {
  requireUser();
  unwrapEmpty(await removeMyLlmKeyTarget({ client: controller(), query: { target } }));
  void getMyKeys().refresh();
});

/** The models the gateway prices, and the ones the signed-in user picked. */
export const getModels = query(async () => {
  requireUser();
  return unwrap(await getMyModels({ client: controller() }));
});

export const setModels = form(ModelPreferenceInput, async (preference, issue) => {
  requireUser();
  const result = await setMyModels({ client: controller(), body: { preference } });
  const refusal = fieldRefusal(result);
  if (refusal !== undefined) {
    const field = refusal.field === "fastModel" || refusal.field === "reviewModel" ? refusal.field : "model";
    invalid(issue[field](refusal.message));
  }
  const models = unwrap(result);
  void getModels().refresh();
  return models;
});
