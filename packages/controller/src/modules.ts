import { Global, Module } from "@nestjs/common";
import { TerminusModule } from "@nestjs/terminus";
import { BifrostKeys } from "./budget/bifrost-keys.ts";
import { BudgetService } from "./budget/budget.service.ts";
import { RunKeys } from "./budget/run-keys.ts";
import { APP_ENV, type AppEnv } from "./config/env.ts";
import { ConfigSnapshotStore, DrizzleConfigSnapshotStore } from "./config/config-snapshots.store.ts";
import { ConfigUpdates } from "./config/config-updates.ts";
import { PublishedConfigClient } from "./config/published-config.client.ts";
import { GitHubOwnerLogins, OwnerLogins } from "./config/owner-logins.ts";
import { RepoConfigService } from "./config/repo-config.service.ts";
import { BotIdentity } from "./github/bot-identity.ts";
import { InvitationsService } from "./accounts/invitations.service.ts";
import { MonthlyCapService } from "./accounts/monthly-cap.service.ts";
import { SessionsService } from "./accounts/sessions.service.ts";
import { ActivityService } from "./accounts/activity.service.ts";
import { UsageService } from "./accounts/usage.service.ts";
import { UsersService } from "./accounts/users.service.ts";
import { EndpointsService, RESOLVE } from "./endpoints/endpoints.service.ts";
import { resolveAll } from "./endpoints/public-address.ts";
import { PROVIDERS } from "@open-macaron/providers";
import { ModelCatalogService } from "./catalog/model-catalog.service.ts";
import { PROVIDER_HTTP, PROVIDER_LIST, providerHttp, ProviderRegistry } from "./catalog/provider-registry.ts";
import { RunModelResolver } from "./catalog/run-model-resolver.ts";
import { KeyRing } from "./keys/key-ring.ts";
import { GATEWAYS, KEY_CHECK, KEY_RING, LlmKeysService, OFFERED_MODELS } from "./keys/llm-keys.service.ts";
import { ModelPreferencesService, OFFERED_NAMES } from "./keys/model-preferences.service.ts";
import { AdminController } from "./http/admin.controller.ts";
import { BootstrapController } from "./http/bootstrap.controller.ts";
import { MeController } from "./http/me.controller.ts";
import { OrgsController } from "./http/orgs.controller.ts";
import { HealthController } from "./http/health.controller.ts";
import { WebhookController } from "./http/webhook.controller.ts";
import { ContextBuilder } from "./ingest/context-builder.ts";
import { EventsRepository } from "./ingest/events.repository.ts";
import { IngestService } from "./ingest/ingest.service.ts";
import { NotificationSink, NotificationsPoller, PgBossPollScheduler, PollScheduler } from "./ingest/notifications-poller.ts";
import { NotificationsApi, NotificationsSource } from "./ingest/notifications-source.ts";
import { DrizzlePollStateStore, PollStateStore } from "./ingest/poll-state.store.ts";
import { ThreadWorker } from "./ingest/thread-worker.ts";
import { Jobs } from "./jobs/jobs.ts";
import { EvidenceHost } from "./publish/evidence-host.ts";
import { ForkCommitter } from "./publish/fork-committer.ts";
import { DrizzleForkStore, ForkRegistry, ForkStore } from "./publish/fork-registry.ts";
import { OrgsService } from "./publish/orgs.service.ts";
import { OnboardingNotice } from "./config/onboarding-notice.ts";
import { Publisher } from "./publish/publisher.ts";
import { KnowledgeProposer } from "./knowledge/knowledge-proposer.ts";
import { ReactionTargets } from "./publish/reaction-targets.ts";
import { UpstreamWriter } from "./publish/upstream-writer.ts";
import { KnowledgeClient } from "./review/knowledge-client.ts";
import { PullDiffReader } from "./review/pull-diff.ts";
import { ArtifactDownloader } from "./runs/artifact.ts";
import { Housekeeping } from "./runs/housekeeping.ts";
import { githubJwks, OIDC_KEYS, OidcVerifier } from "./runs/oidc-verifier.ts";
import { RunLauncher } from "./runs/run-launcher.ts";
import { RunsRepository } from "./runs/runs.repository.ts";
import { ThreadStates } from "./routing/thread-states.ts";

/** Shared state: configuration, queues, repositories, locks, the bot's identity. */
@Global()
@Module({
  providers: [
    RepoConfigService,
    { provide: OwnerLogins, useClass: GitHubOwnerLogins },
    PublishedConfigClient,
    { provide: ConfigSnapshotStore, useClass: DrizzleConfigSnapshotStore },
    ConfigUpdates,
    Jobs,
    BotIdentity,
    RunsRepository,
    EventsRepository,
    { provide: PollStateStore, useClass: DrizzlePollStateStore },
  ],
  exports: [RepoConfigService, ConfigUpdates, Jobs, BotIdentity, RunsRepository, EventsRepository, PollStateStore],
})
export class CoreModule {}

/** Run keys: the only module holding the credentials that mint them. */
@Module({
  providers: [
    { provide: RunKeys, inject: [APP_ENV], useFactory: (env: AppEnv) => new BifrostKeys(env.bifrost) },
    BudgetService,
  ],
  exports: [BudgetService],
})
export class BudgetModule {}

/** Everything that writes to GitHub, and the bot's forks it writes to. */
@Module({
  providers: [
    ForkCommitter,
    UpstreamWriter,
    ReactionTargets,
    EvidenceHost,
    KnowledgeProposer,
    Publisher,
    { provide: ForkStore, useClass: DrizzleForkStore },
    ForkRegistry,
    OnboardingNotice,
    OrgsService,
  ],
  exports: [ForkCommitter, UpstreamWriter, ReactionTargets, Publisher, ForkRegistry, OrgsService],
})
export class PublishModule {}

/** What reviews read: knowledge rules (Pages read API) and pull request diffs (GitHub). */
@Module({ providers: [KnowledgeClient, PullDiffReader], exports: [KnowledgeClient, PullDiffReader] })
export class ReviewModule {}

/** Each endpoint's provider, models and prices: the only source of the names and prices runs use. */
@Module({
  providers: [{ provide: PROVIDER_LIST, useValue: PROVIDERS }, { provide: PROVIDER_HTTP, useValue: providerHttp }, ProviderRegistry, ModelCatalogService, RunModelResolver],
  exports: [ProviderRegistry, ModelCatalogService, RunModelResolver],
})
export class CatalogModule {}

/** The web app's users: sign-in (better-auth), invitations, capabilities, usage and activity, endpoints and their LLM keys. */
@Module({
  imports: [CatalogModule],
  providers: [
    InvitationsService,
    SessionsService,
    UsersService,
    UsageService,
    ActivityService,
    EndpointsService,
    LlmKeysService,
    ModelPreferencesService,
    MonthlyCapService,
    { provide: RESOLVE, useValue: resolveAll },
    { provide: KEY_CHECK, inject: [ProviderRegistry], useFactory: (registry: ProviderRegistry) => registry.checkKey.bind(registry) },
    { provide: GATEWAYS, inject: [ProviderRegistry], useFactory: (registry: ProviderRegistry) => registry.gateway.bind(registry) },
    {
      provide: OFFERED_MODELS,
      inject: [ModelCatalogService],
      useFactory: (catalog: ModelCatalogService) => async (endpointId: string) =>
        (await catalog.listModels(endpointId)).filter((model) => model.offered && model.price !== null).map((model) => model.name),
    },
    { provide: OFFERED_NAMES, inject: [ModelCatalogService], useFactory: (catalog: ModelCatalogService) => () => catalog.offeredNames() },
    { provide: KEY_RING, inject: [APP_ENV], useFactory: (env: AppEnv) => (env.LLM_KEK_DIR === undefined ? undefined : KeyRing.fromDirectory(env.LLM_KEK_DIR)) },
  ],
  exports: [InvitationsService, SessionsService, UsersService, UsageService, ActivityService, EndpointsService, LlmKeysService, ModelPreferencesService, MonthlyCapService, CatalogModule],
})
export class AccountsModule {}

/** A run's lifecycle: launch, bootstrap, completion, safety nets. */
@Module({
  imports: [BudgetModule, PublishModule, ReviewModule, AccountsModule, CatalogModule],
  providers: [{ provide: OIDC_KEYS, useFactory: githubJwks }, OidcVerifier, ArtifactDownloader, RunLauncher, Housekeeping],
  exports: [RunLauncher],
})
export class RunsModule {}

/** From GitHub notifications to launched runs. */
@Module({
  imports: [RunsModule, PublishModule, ReviewModule, AccountsModule],
  providers: [
    { provide: NotificationsApi, useClass: NotificationsSource },
    { provide: NotificationSink, useClass: IngestService },
    { provide: PollScheduler, useClass: PgBossPollScheduler },
    NotificationsPoller,
    ContextBuilder,
    ThreadStates,
    ThreadWorker,
  ],
})
export class IngestModule {}


/**
 * The edge exposes /v1/bootstrap and /v1/webhook (and better-auth's /api/auth, mounted in main.ts).
 * /v1/me, /v1/admin and /v1/orgs are reached only by the web app, through the cluster Service.
 */
@Module({
  imports: [RunsModule, AccountsModule, PublishModule, TerminusModule],
  controllers: [BootstrapController, WebhookController, HealthController, MeController, AdminController, OrgsController],
})
export class HttpModule {}
