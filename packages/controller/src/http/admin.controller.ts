import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Req } from "@nestjs/common";
import { ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import {
  type AdminModelStats,
  AdminModelStats as AdminModelStatsSchema,
  AdminModelStatsQuery,
  type AdminRefusalsPage,
  AdminRefusalsPage as AdminRefusalsPageSchema,
  AdminRefusalsQuery,
  type AdminRunsPage,
  AdminRunsPage as AdminRunsPageSchema,
  AdminRunsQuery,
  type CatalogReport,
  CatalogReport as CatalogReportSchema,
  CreateEndpoint,
  CreateInvitation,
  type EndpointModels,
  EndpointModels as EndpointModelsSchema,
  type Endpoint,
  Endpoint as EndpointSchema,
  type Endpoints,
  Endpoints as EndpointsSchema,
  FieldError,
  type Invitation,
  Invitation as InvitationSchema,
  type Invitations,
  Invitations as InvitationsSchema,
  SetCapabilities,
  SetEndpointDefaults,
  SetEndpointEnabled,
  SetOfferedModels,
  UploadPricing,
  type UserAccount,
  UserAccount as UserAccountSchema,
  type UserAccounts,
  UserAccounts as UserAccountsSchema,
} from "@open-macaron/contracts";
import type { Request } from "express";
import { z } from "zod";
import { ActivityService } from "../accounts/activity.service.ts";
import { ModelCatalogService } from "../catalog/model-catalog.service.ts";
import { EndpointsService } from "../endpoints/endpoints.service.ts";
import { InvitationsService } from "../accounts/invitations.service.ts";
import { SessionsService } from "../accounts/sessions.service.ts";
import { UsersService } from "../accounts/users.service.ts";

/**
 * Invitations, capabilities, endpoints and the bot's activity. Admins only: every handler checks the session's role first. Reached
 * only by the web app (the edge never routes /v1/admin).
 */
@ApiTags("admin")
@ApiCookieAuth()
@Controller("v1/admin")
export class AdminController {
  constructor(
    private readonly sessions: SessionsService,
    private readonly invitations: InvitationsService,
    private readonly users: UsersService,
    private readonly endpoints: EndpointsService,
    private readonly catalog: ModelCatalogService,
    private readonly activity: ActivityService,
  ) {}

  @Get("runs")
  @ApiOperation({ operationId: "listRuns", summary: "Every run, newest first, with who asked for it" })
  @ApiResponse({ status: 200, standardSchema: AdminRunsPageSchema })
  @ApiResponse({ status: 403, description: "Not an admin" })
  async listRuns(@Req() request: Request, @Query({ schema: AdminRunsQuery }) query: AdminRunsQuery): Promise<AdminRunsPage> {
    await this.sessions.admin(request.headers);
    return this.activity.runs(query);
  }

  @Get("refusals")
  @ApiOperation({ operationId: "listRefusals", summary: "The requests the bot refused, newest first, with the reason it gave" })
  @ApiResponse({ status: 200, standardSchema: AdminRefusalsPageSchema })
  @ApiResponse({ status: 403, description: "Not an admin" })
  async listRefusals(@Req() request: Request, @Query({ schema: AdminRefusalsQuery }) query: AdminRefusalsQuery): Promise<AdminRefusalsPage> {
    await this.sessions.admin(request.headers);
    return this.activity.refusals(query);
  }

  @Get("models")
  @ApiOperation({ operationId: "getModelStats", summary: "Each model's average and total cost and tokens over the settled runs of a range" })
  @ApiResponse({ status: 200, standardSchema: AdminModelStatsSchema })
  @ApiResponse({ status: 403, description: "Not an admin" })
  async getModelStats(@Req() request: Request, @Query({ schema: AdminModelStatsQuery }) query: AdminModelStatsQuery): Promise<AdminModelStats> {
    await this.sessions.admin(request.headers);
    return this.activity.models(query.range);
  }

  @Get("invitations")
  @ApiOperation({ operationId: "listInvitations", summary: "Every invitation, newest first" })
  @ApiResponse({ status: 200, standardSchema: InvitationsSchema })
  @ApiResponse({ status: 403, description: "Not an admin" })
  async listInvitations(@Req() request: Request): Promise<Invitations> {
    await this.sessions.admin(request.headers);
    return { invitations: await this.invitations.list() };
  }

  @Post("invitations")
  @ApiOperation({ operationId: "createInvitation", summary: "Invite a GitHub account, with the capabilities it will have" })
  @ApiResponse({ status: 201, standardSchema: InvitationSchema })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "Unknown login, an account or a pending invitation already" })
  async createInvitation(@Req() request: Request, @Body({ schema: CreateInvitation }) body: CreateInvitation): Promise<Invitation> {
    const admin = await this.sessions.admin(request.headers);
    return this.invitations.invite(body.githubLogin, body.capabilities, admin);
  }

  @Post("invitations/:id/revoke")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ operationId: "revokeInvitation", summary: "Revoke a pending invitation" })
  @ApiResponse({ status: 204, description: "Revoked, or not pending anymore" })
  async revokeInvitation(@Req() request: Request, @Param("id", { schema: z.uuid() }) id: string): Promise<void> {
    const admin = await this.sessions.admin(request.headers);
    await this.invitations.revoke(id, admin);
  }

  @Get("users")
  @ApiOperation({ operationId: "listUsers", summary: "Every account, oldest first" })
  @ApiResponse({ status: 200, standardSchema: UserAccountsSchema })
  async listUsers(@Req() request: Request): Promise<UserAccounts> {
    await this.sessions.admin(request.headers);
    return { users: await this.users.list() };
  }

  @Put("users/:id/capabilities")
  @ApiOperation({ operationId: "setUserCapabilities", summary: "Replace what a user may ask the bot for" })
  @ApiResponse({ status: 200, standardSchema: UserAccountSchema })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "Unknown user, or an admin" })
  async setCapabilities(@Req() request: Request, @Param("id", { schema: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }) id: string, @Body({ schema: SetCapabilities }) body: SetCapabilities): Promise<UserAccount> {
    const admin = await this.sessions.admin(request.headers);
    return this.users.setCapabilities(id, body.capabilities, admin);
  }

  @Get("endpoints")
  @ApiOperation({ operationId: "listEndpoints", summary: "Every LLM endpoint, approved first to last" })
  @ApiResponse({ status: 200, standardSchema: EndpointsSchema })
  async listEndpoints(@Req() request: Request): Promise<Endpoints> {
    await this.sessions.admin(request.headers);
    return { endpoints: await this.endpoints.list() };
  }

  @Post("endpoints")
  @ApiOperation({ operationId: "approveEndpoint", summary: "Approve an LLM endpoint users may send their key to" })
  @ApiResponse({ status: 201, standardSchema: EndpointSchema })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "A private or unresolvable host, or a base URL already approved" })
  async approveEndpoint(@Req() request: Request, @Body({ schema: CreateEndpoint }) body: CreateEndpoint): Promise<Endpoint> {
    const admin = await this.sessions.admin(request.headers);
    return this.endpoints.approve(body, admin);
  }

  @Put("endpoints/:id/enabled")
  @ApiOperation({ operationId: "setEndpointEnabled", summary: "Enable or disable an endpoint (its base URL never changes)" })
  @ApiResponse({ status: 200, standardSchema: EndpointSchema })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "Unknown endpoint" })
  async setEndpointEnabled(@Req() request: Request, @Param("id", { schema: z.uuid() }) id: string, @Body({ schema: SetEndpointEnabled }) body: SetEndpointEnabled): Promise<Endpoint> {
    const admin = await this.sessions.admin(request.headers);
    return this.endpoints.setEnabled(id, body.enabled, admin);
  }

  @Get("endpoints/:id/models")
  @ApiOperation({ operationId: "listEndpointModels", summary: "An endpoint's models, with their current prices" })
  @ApiResponse({ status: 200, standardSchema: EndpointModelsSchema })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "Unknown endpoint" })
  async listEndpointModels(@Req() request: Request, @Param("id", { schema: z.uuid() }) id: string): Promise<EndpointModels> {
    await this.sessions.admin(request.headers);
    return { models: await this.catalog.listModels(id) };
  }

  @Put("endpoints/:id/pricing")
  @ApiOperation({ operationId: "uploadEndpointPricing", summary: "Replace a generic endpoint's catalog with a pricing document; models it no longer names lose their price" })
  @ApiResponse({ status: 200, standardSchema: CatalogReportSchema })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "Unknown endpoint, or one whose prices come from its provider" })
  async uploadEndpointPricing(@Req() request: Request, @Param("id", { schema: z.uuid() }) id: string, @Body({ schema: UploadPricing }) body: UploadPricing): Promise<CatalogReport> {
    const admin = await this.sessions.admin(request.headers);
    return this.catalog.uploadPricing(id, body.pricing, admin);
  }

  @Post("endpoints/:id/sync")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ operationId: "syncEndpointCatalog", summary: "Refresh an endpoint's models and prices from its provider's catalog (OpenRouter); new models stay unoffered" })
  @ApiResponse({ status: 200, standardSchema: CatalogReportSchema })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "Unknown endpoint, one priced by uploads, or a catalog that couldn't be read" })
  async syncEndpointCatalog(@Req() request: Request, @Param("id", { schema: z.uuid() }) id: string): Promise<CatalogReport> {
    const admin = await this.sessions.admin(request.headers);
    return this.catalog.sync(id, admin);
  }

  @Put("endpoints/:id/offered")
  @ApiOperation({ operationId: "setEndpointOfferedModels", summary: "The models an endpoint's users may pick; its defaults stay among them" })
  @ApiResponse({ status: 200, standardSchema: EndpointModelsSchema })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "Unknown endpoint or model, or a default left out" })
  async setEndpointOfferedModels(@Req() request: Request, @Param("id", { schema: z.uuid() }) id: string, @Body({ schema: SetOfferedModels }) body: SetOfferedModels): Promise<EndpointModels> {
    const admin = await this.sessions.admin(request.headers);
    return { models: await this.catalog.setOffered(id, body.modelIds, admin) };
  }

  @Put("endpoints/:id/defaults")
  @ApiOperation({ operationId: "setEndpointDefaults", summary: "The models runs on an endpoint use when a key picks none" })
  @ApiResponse({ status: 200, standardSchema: EndpointModelsSchema })
  @ApiResponse({ status: 409, standardSchema: FieldError, description: "Unknown endpoint, or a model not offered or not priced" })
  async setEndpointDefaults(@Req() request: Request, @Param("id", { schema: z.uuid() }) id: string, @Body({ schema: SetEndpointDefaults }) body: SetEndpointDefaults): Promise<EndpointModels> {
    const admin = await this.sessions.admin(request.headers);
    return { models: await this.catalog.setDefaults(id, body, admin) };
  }
}
