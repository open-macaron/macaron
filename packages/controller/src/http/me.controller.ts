import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query, Req } from "@nestjs/common";
import { ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import {
  AddLlmKey,
  FieldError,
  GitHubLogin,
  KeyTargetQuery,
  type LlmKey,
  LlmKey as LlmKeySchema,
  type LlmKeyEvents,
  LlmKeyEvents as LlmKeyEventsSchema,
  LlmKeyEventsQuery,
  type Me,
  Me as MeSchema,
  type MyLlmKeys,
  MyLlmKeys as MyLlmKeysSchema,
  type MyModels,
  MyModels as MyModelsSchema,
  ReplaceLlmKey,
  type SavedLlmKey,
  SavedLlmKey as SavedLlmKeySchema,
  SaveModelPreference,
  SetKeyTarget,
  UpdateLlmKey,
  type UsagePage,
  UsagePage as UsagePageSchema,
  UsageQuery,
} from "@open-macaron/contracts";
import type { Request } from "express";
import { z } from "zod";
import { SessionsService } from "../accounts/sessions.service.ts";
import { UsageService } from "../accounts/usage.service.ts";
import { UsersService } from "../accounts/users.service.ts";
import { SignInRequired } from "../common/errors.ts";
import { LlmKeysService } from "../keys/llm-keys.service.ts";
import { ModelPreferencesService } from "../keys/model-preferences.service.ts";

/** The signed-in user's own data. Reached only by the web app (the edge never routes /v1/me). */
@ApiTags("me")
@ApiCookieAuth()
@Controller("v1/me")
export class MeController {
  constructor(
    private readonly sessions: SessionsService,
    private readonly users: UsersService,
    private readonly usage: UsageService,
    private readonly keys: LlmKeysService,
    private readonly preferences: ModelPreferencesService,
  ) {}

  @Get()
  @ApiOperation({ operationId: "getMe", summary: "The signed-in user, with their capabilities" })
  @ApiResponse({ status: 200, standardSchema: MeSchema })
  @ApiResponse({ status: 401, description: "No valid session" })
  async me(@Req() request: Request): Promise<Me> {
    const user = await this.sessions.user(request.headers);
    const account = await this.users.get(user.id);
    if (account === undefined) throw new SignInRequired("the session's user no longer exists");
    const onboardedAt = await this.users.onboardedAt(user.id);
    return { githubId: user.githubId, githubLogin: GitHubLogin.parse(user.githubLogin), name: user.name, avatarUrl: user.image, role: user.role, capabilities: account.capabilities, onboardedAt: onboardedAt?.toISOString() ?? null };
  }

  @Put("onboarding")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ operationId: "completeMyOnboarding", summary: "Record that the signed-in user closed the onboarding; the first time is kept" })
  @ApiResponse({ status: 204, description: "Recorded" })
  @ApiResponse({ status: 401, description: "No valid session" })
  async completeOnboarding(@Req() request: Request): Promise<void> {
    const user = await this.sessions.user(request.headers);
    await this.users.completeOnboarding(user.id);
  }

  @Get("usage")
  @ApiOperation({ operationId: "getMyUsage", summary: "The runs the signed-in user asked for, newest first" })
  @ApiResponse({ status: 200, standardSchema: UsagePageSchema })
  @ApiResponse({ status: 401, description: "No valid session" })
  async myUsage(@Req() request: Request, @Query({ schema: UsageQuery }) query: UsageQuery): Promise<UsagePage> {
    const user = await this.sessions.user(request.headers);
    return this.usage.page(user.githubId, query.limit, query.before);
  }

  @Get("llm-keys")
  @ApiOperation({ operationId: "getMyLlmKeys", summary: "The signed-in user's LLM keys (never the keys themselves), what they pay for, and the endpoints they may pick" })
  @ApiResponse({ status: 200, standardSchema: MyLlmKeysSchema })
  @ApiResponse({ status: 401, description: "No valid session" })
  async myLlmKeys(@Req() request: Request): Promise<MyLlmKeys> {
    const user = await this.sessions.user(request.headers);
    return this.keys.mine(user);
  }

  @Post("llm-keys")
  @ApiOperation({ operationId: "addMyLlmKey", summary: "Check a new key against its endpoint, then seal and store it; the first becomes the default" })
  @ApiResponse({ status: 201, standardSchema: SavedLlmKeySchema })
  @ApiResponse({ status: 401, description: "No valid session" })
  @ApiResponse({ status: 403, description: "fresh_session_required: signed in over 10 minutes ago" })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "The endpoint refused the key or couldn't check it, the name is taken, or there are too many keys" })
  @ApiResponse({ status: 429, description: "too_many_attempts: 5 attempts within the hour, or a save under way" })
  @ApiResponse({ status: 503, description: "key_storage_unavailable: no key-encryption key on this deployment" })
  async addMyLlmKey(@Req() request: Request, @Body({ schema: AddLlmKey }) body: AddLlmKey): Promise<SavedLlmKey> {
    const user = await this.sessions.user(request.headers);
    return this.keys.add(user, body);
  }

  @Put("llm-keys/:id")
  @ApiOperation({ operationId: "replaceMyLlmKey", summary: "Check a new secret for a saved key, then seal it in its place; its name, targets and caps stay" })
  @ApiResponse({ status: 200, standardSchema: SavedLlmKeySchema })
  @ApiResponse({ status: 401, description: "No valid session" })
  @ApiResponse({ status: 403, description: "fresh_session_required: signed in over 10 minutes ago" })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "Unknown key, or the endpoint refused the key or couldn't check it" })
  @ApiResponse({ status: 429, description: "too_many_attempts: 5 attempts within the hour, or a save under way" })
  @ApiResponse({ status: 503, description: "key_storage_unavailable: no key-encryption key on this deployment" })
  async replaceMyLlmKey(@Req() request: Request, @Param("id", { schema: z.uuid() }) id: string, @Body({ schema: ReplaceLlmKey }) body: ReplaceLlmKey): Promise<SavedLlmKey> {
    const user = await this.sessions.user(request.headers);
    return this.keys.replace(user, id, body);
  }

  @Patch("llm-keys/:id")
  @ApiOperation({ operationId: "updateMyLlmKey", summary: "Rename a key, make it the default, or set or clear its monthly caps" })
  @ApiResponse({ status: 200, standardSchema: LlmKeySchema })
  @ApiResponse({ status: 401, description: "No valid session" })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "Unknown key, or the name is taken" })
  async updateMyLlmKey(@Req() request: Request, @Param("id", { schema: z.uuid() }) id: string, @Body({ schema: UpdateLlmKey }) body: UpdateLlmKey): Promise<LlmKey> {
    const user = await this.sessions.user(request.headers);
    return this.keys.update(user, id, body);
  }

  @Delete("llm-keys/:id")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ operationId: "deleteMyLlmKey", summary: "Delete one of the signed-in user's LLM keys; what it paid for falls back to the default" })
  @ApiResponse({ status: 204, description: "Deleted" })
  @ApiResponse({ status: 401, description: "No valid session" })
  @ApiResponse({ status: 403, description: "fresh_session_required: signed in over 10 minutes ago" })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "Unknown key" })
  async deleteMyLlmKey(@Req() request: Request, @Param("id", { schema: z.uuid() }) id: string): Promise<void> {
    const user = await this.sessions.user(request.headers);
    await this.keys.remove(user, id);
  }

  @Put("llm-key-targets")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ operationId: "setMyLlmKeyTarget", summary: "Bill the runs on an organisation or repository to one of the signed-in user's keys instead of the default" })
  @ApiResponse({ status: 204, description: "Set" })
  @ApiResponse({ status: 401, description: "No valid session" })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "Unknown key, or too many targets" })
  async setMyLlmKeyTarget(@Req() request: Request, @Body({ schema: SetKeyTarget }) body: SetKeyTarget): Promise<void> {
    const user = await this.sessions.user(request.headers);
    await this.keys.setTarget(user, body);
  }

  @Delete("llm-key-targets")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ operationId: "removeMyLlmKeyTarget", summary: "Bill the runs on an organisation or repository to the default key again" })
  @ApiResponse({ status: 204, description: "Removed, or not set" })
  @ApiResponse({ status: 401, description: "No valid session" })
  async removeMyLlmKeyTarget(@Req() request: Request, @Query({ schema: KeyTargetQuery }) query: KeyTargetQuery): Promise<void> {
    const user = await this.sessions.user(request.headers);
    await this.keys.removeTarget(user, query.target);
  }

  @Get("llm-keys/events")
  @ApiOperation({ operationId: "getMyLlmKeyEvents", summary: "The history of the signed-in user's keys, newest first" })
  @ApiResponse({ status: 200, standardSchema: LlmKeyEventsSchema })
  @ApiResponse({ status: 401, description: "No valid session" })
  async myLlmKeyEvents(@Req() request: Request, @Query({ schema: LlmKeyEventsQuery }) query: LlmKeyEventsQuery): Promise<LlmKeyEvents> {
    const user = await this.sessions.user(request.headers);
    return this.keys.events(user.id, query.limit, query.before);
  }

  @Get("models")
  @ApiOperation({ operationId: "getMyModels", summary: "The models the gateway prices, and the ones the signed-in user picked" })
  @ApiResponse({ status: 200, standardSchema: MyModelsSchema })
  @ApiResponse({ status: 401, description: "No valid session" })
  async myModels(@Req() request: Request): Promise<MyModels> {
    const user = await this.sessions.user(request.headers);
    return this.preferences.mine(user.id);
  }

  @Put("models")
  @ApiOperation({ operationId: "setMyModels", summary: "Store the models the signed-in user's runs use, among the ones the gateway prices" })
  @ApiResponse({ status: 200, standardSchema: MyModelsSchema })
  @ApiResponse({ status: 401, description: "No valid session" })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "A pick has no pinned price" })
  async setMyModels(@Req() request: Request, @Body({ schema: SaveModelPreference }) body: SaveModelPreference): Promise<MyModels> {
    const user = await this.sessions.user(request.headers);
    return this.preferences.save(user.id, body.preference);
  }
}
