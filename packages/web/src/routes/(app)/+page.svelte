<script lang="ts">
  import ActivityIcon from "@lucide/svelte/icons/activity";
  import ArrowRightIcon from "@lucide/svelte/icons/arrow-right";
  import KeyRoundIcon from "@lucide/svelte/icons/key-round";
  import CircleDollarSignIcon from "@lucide/svelte/icons/circle-dollar-sign";
  import CoinsIcon from "@lucide/svelte/icons/coins";
  import ShieldCheckIcon from "@lucide/svelte/icons/shield-check";
  import { resolve } from "$app/paths";
  import CapabilityBadges from "#lib/components/admin/capability-badges.svelte";
  import TableSkeleton from "#lib/components/admin/table-skeleton.svelte";
  import PageHeader from "#lib/components/shell/page-header.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as Empty from "#lib/components/ui/empty/index.js";
  import { Skeleton } from "#lib/components/ui/skeleton/index.js";
  import RunsTable from "#lib/components/usage/runs-table.svelte";
  import { formatTokens, formatUsd } from "#lib/format.js";
  import type { KeyMonth, MyLlmKeys } from "#lib/keys/forms.js";
  import { getMe, getUsage } from "./me.remote.ts";
  import { Progress } from "#lib/components/ui/progress/index.js";
  import OnboardingDialog from "./onboarding/onboarding-dialog.svelte";
  import { getMyKeys } from "./settings/key/key.remote.ts";
  /** Why the bot can't run for this user now, or undefined when their default key is usable. */
  function keyProblem(mine: MyLlmKeys): string | undefined {
    if (mine.keys.length === 0) return "Every run is billed to the LLM key of whoever asks for it, and you haven't saved one.";
    const fallback = mine.keys.find((key) => key.isDefault);
    if (fallback === undefined) return "None of your keys is the default, so it refuses your runs on every repository your keys aren't set for.";
    if (!fallback.endpoint.enabled) return `An administrator disabled ${fallback.endpoint.name}, the endpoint of your default key "${fallback.name}".`;
    if (fallback.status === "rejected") return `${fallback.endpoint.name} refused your default key "${fallback.name}".`;
    return undefined;
  }

  /** This month across all the user's keys; each key's caps are on the key page. */
  function total(mine: MyLlmKeys): Pick<KeyMonth, "spentUsd" | "tokensUsed"> {
    return { spentUsd: mine.keys.reduce((sum, key) => sum + key.month.spentUsd, 0), tokensUsed: mine.keys.reduce((sum, key) => sum + key.month.tokensUsed, 0) };
  }
</script>

<PageHeader title="Overview" description="What you asked the bot for this month, what it cost, and what you may ask for.">
  {#snippet actions()}
    <Button href={resolve("/(app)/usage")} variant="outline">
      Full usage
      <ArrowRightIcon />
    </Button>
  {/snippet}
</PageHeader>

<svelte:boundary>
  {@const [me, usage, mine] = await Promise.all([getMe(), getUsage({ limit: 5 }), getMyKeys()])}
  {@const problem = keyProblem(mine)}
  {@const month = total(mine)}
  {@const fallback = mine.keys.find((key) => key.isDefault)}
  <OnboardingDialog onboarded={me.onboardedAt !== null} />
  {#if problem !== undefined}
    <Alert.Root variant="destructive">
      <KeyRoundIcon />
      <Alert.Title>The bot can't run for you yet</Alert.Title>
      <Alert.Description>{problem} Until then, it answers your mentions with a refusal.</Alert.Description>
      <Button href={resolve("/(app)/settings/key")} size="sm" class="col-start-2 mt-2 w-fit">Set up your keys</Button>
    </Alert.Root>
  {/if}
  <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
    <Card.Root>
      <Card.Header>
        <Card.Description>Spend this month</Card.Description>
        <Card.Title class="text-3xl font-semibold tabular-nums">{formatUsd(month.spentUsd)}</Card.Title>
        <Card.Action><CircleDollarSignIcon class="size-4 text-muted-foreground" /></Card.Action>
      </Card.Header>
      <Card.Content class="grid gap-2">
        {#if fallback !== undefined && fallback.month.monthlyCapUsd !== null}
          <Progress value={Math.min(100, ((fallback.month.spentUsd + fallback.month.reservedUsd) / fallback.month.monthlyCapUsd) * 100)} aria-label="Share of your default key's monthly cap used" />
          <p class="text-xs text-muted-foreground">Across your keys, estimated at list prices. The bar is your default key "{fallback.name}" against its {formatUsd(fallback.month.monthlyCapUsd)} monthly cap.</p>
        {:else}
          <p class="text-xs text-muted-foreground">Across your keys, estimated at list prices. <a class="underline underline-offset-4" href={resolve("/(app)/settings/key")}>Set a monthly cap on each</a>.</p>
        {/if}
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header>
        <Card.Description>Tokens this month</Card.Description>
        <Card.Title class="text-3xl font-semibold tabular-nums">{formatTokens(month.tokensUsed)}</Card.Title>
        <Card.Action><CoinsIcon class="size-4 text-muted-foreground" /></Card.Action>
      </Card.Header>
      <Card.Content class="grid gap-2">
        {#if fallback !== undefined && fallback.month.monthlyTokenCap !== null}
          <Progress value={Math.min(100, ((fallback.month.tokensUsed + fallback.month.tokensReserved) / fallback.month.monthlyTokenCap) * 100)} aria-label="Share of your default key's monthly token cap used" />
          <p class="text-xs text-muted-foreground">Used by your runs on free models. The bar is your default key "{fallback.name}" against its {formatTokens(fallback.month.monthlyTokenCap)} monthly token cap.</p>
        {:else}
          <p class="text-xs text-muted-foreground">Used by your runs on free models. <a class="underline underline-offset-4" href={resolve("/(app)/settings/key")}>Set a monthly token cap on each key</a>.</p>
        {/if}
      </Card.Content>
    </Card.Root>

    <Card.Root class="md:col-span-2 xl:col-span-1">
      <Card.Header>
        <Card.Description>What you can ask for</Card.Description>
        <Card.Action><ShieldCheckIcon class="size-4 text-muted-foreground" /></Card.Action>
      </Card.Header>
      <Card.Content class="space-y-2">
        <CapabilityBadges capabilities={me.capabilities} />
        <p class="text-xs text-muted-foreground">Granted by an administrator.</p>
      </Card.Content>
    </Card.Root>
  </div>

  <Card.Root class="pb-0">
    <Card.Header>
      <Card.Title>Recent runs</Card.Title>
      <Card.Description>Your latest requests to the bot.</Card.Description>
    </Card.Header>
    <Card.Content class="px-0">
      {#if usage.runs.length === 0}
        <Empty.Root class="mx-6 mb-6 border border-dashed">
          <Empty.Header>
            <Empty.Media variant="icon"><ActivityIcon /></Empty.Media>
            <Empty.Title>No runs yet</Empty.Title>
            <Empty.Description>Mention @macaron-bot on an issue or a pull request of a trusted repository. Its runs show up here.</Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <RunsTable runs={usage.runs} />
      {/if}
    </Card.Content>
  </Card.Root>

  {#snippet pending()}
    <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {#each [1, 2, 3] as card (card)}<Skeleton class="h-36 rounded-xl" />{/each}
    </div>
    <Card.Root class="py-0"><TableSkeleton rows={5} /></Card.Root>
  {/snippet}
  {#snippet failed(error, reset)}
    <Empty.Root>
      <Empty.Header>
        <Empty.Title>Your overview could not be loaded</Empty.Title>
        <Empty.Description>{error instanceof Error ? error.message : "Try again in a moment."}</Empty.Description>
      </Empty.Header>
      <Empty.Content><Button variant="outline" onclick={reset}>Try again</Button></Empty.Content>
    </Empty.Root>
  {/snippet}
</svelte:boundary>
