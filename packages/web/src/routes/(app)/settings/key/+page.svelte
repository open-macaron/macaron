<script lang="ts">
  import KeyRoundIcon from "@lucide/svelte/icons/key-round";
  import ServerOffIcon from "@lucide/svelte/icons/server-off";
  import ShieldCheckIcon from "@lucide/svelte/icons/shield-check";
  import StarOffIcon from "@lucide/svelte/icons/star-off";
  import PageHeader from "#lib/components/shell/page-header.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as Empty from "#lib/components/ui/empty/index.js";
  import { Skeleton } from "#lib/components/ui/skeleton/index.js";
  import AddKeyDialog from "./add-key-dialog.svelte";
  import KeyCard from "./key-card.svelte";
  import KeyHistory from "./key-history.svelte";
  import KeyTargets from "./key-targets.svelte";
  import { getModels, getMyKeys } from "./key.remote.ts";
  import ModelPreference from "./model-preference.svelte";

  // Bumped after a change: the history starts again from its newest page.
  let historyVersion = $state(0);
  const changed = (): void => {
    historyVersion += 1;
  };
</script>

<PageHeader title="LLM keys" description="The endpoints and keys that pay for the runs you ask for, which one pays where, and how much each may spend." />

<svelte:boundary>
  {@const mine = await getMyKeys()}
  {#if !mine.storage}
    <Alert.Root variant="destructive">
      <ServerOffIcon />
      <Alert.Title>Keys can't be saved yet</Alert.Title>
      <Alert.Description>This deployment has no encryption key for users' keys. Ask an administrator.</Alert.Description>
    </Alert.Root>
  {/if}
  {#if mine.keys.length === 0}
    <Card.Root>
      <Card.Content>
        <Empty.Root>
          <Empty.Header>
            <Empty.Media variant="icon"><KeyRoundIcon /></Empty.Media>
            <Empty.Title>No key yet</Empty.Title>
            <Empty.Description>
              {mine.endpoints.length === 0 ? "No endpoint is approved yet: ask an administrator to approve one." : "Choose one of the endpoints your administrators approved, then paste a key for it."}
            </Empty.Description>
          </Empty.Header>
          {#if mine.storage && mine.endpoints.length > 0}
            <Empty.Content>
              <AddKeyDialog endpoints={mine.endpoints} freshUntil={mine.freshUntil} first={true} hasDefault={false} onSaved={changed} />
            </Empty.Content>
          {/if}
        </Empty.Root>
      </Card.Content>
    </Card.Root>
  {:else}
    {#if !mine.keys.some((key) => key.isDefault)}
      <Alert.Root variant="destructive">
        <StarOffIcon />
        <Alert.Title>You have no default key</Alert.Title>
        <Alert.Description>The bot refuses your runs on every repository your keys aren't set for. Make one of your keys the default.</Alert.Description>
      </Alert.Root>
    {/if}
    {#each mine.keys as llmKey (llmKey.id)}
      <KeyCard {llmKey} {mine} onChanged={changed} />
    {/each}
    {#if mine.storage && mine.endpoints.length > 0 && mine.keys.length < mine.maxKeys}
      <div><AddKeyDialog endpoints={mine.endpoints} freshUntil={mine.freshUntil} first={false} hasDefault={mine.keys.some((key) => key.isDefault)} onSaved={changed} /></div>
    {/if}
    <KeyTargets keys={mine.keys} />
  {/if}
  {#snippet pending()}
    <Card.Root><Card.Content class="grid gap-3"><Skeleton class="h-5 w-48" /><Skeleton class="h-4 w-72" /></Card.Content></Card.Root>
  {/snippet}
  {#snippet failed(error, reset)}
    <Empty.Root>
      <Empty.Header>
        <Empty.Title>Your keys could not be loaded</Empty.Title>
        <Empty.Description>{error instanceof Error ? error.message : "Try again in a moment."}</Empty.Description>
      </Empty.Header>
      <Empty.Content><Button variant="outline" onclick={reset}>Try again</Button></Empty.Content>
    </Empty.Root>
  {/snippet}
</svelte:boundary>

<svelte:boundary>
  <ModelPreference models={await getModels()} />
  {#snippet pending()}
    <Card.Root><Card.Content class="grid gap-3"><Skeleton class="h-5 w-32" /><Skeleton class="h-9 w-full" /></Card.Content></Card.Root>
  {/snippet}
  {#snippet failed(error, reset)}
    <Empty.Root>
      <Empty.Header>
        <Empty.Title>Your models could not be loaded</Empty.Title>
        <Empty.Description>{error instanceof Error ? error.message : "Try again in a moment."}</Empty.Description>
      </Empty.Header>
      <Empty.Content><Button variant="outline" onclick={reset}>Try again</Button></Empty.Content>
    </Empty.Root>
  {/snippet}
</svelte:boundary>

<Alert.Root>
  <ShieldCheckIcon />
  <Alert.Title>How your keys are protected</Alert.Title>
  <Alert.Description>
    <p>
      Each is encrypted (AES-256-GCM) before it is stored, under a key kept outside the database. It is never shown again, never logged, and never given to the machines that run the bot: each run gets a short-lived key with its own budget.
    </p>
    <p>The administrators of the cluster macaron runs on can read its secrets, so they could decrypt them. Use keys you may revoke, and revoke them if you stop using macaron.</p>
  </Alert.Description>
</Alert.Root>

<Card.Root class="gap-0 py-0">
  <Card.Header class="border-b py-4">
    <Card.Title>History</Card.Title>
    <Card.Description>Every change to your keys, and every run they paid for.</Card.Description>
  </Card.Header>
  {#key historyVersion}
    <KeyHistory />
  {/key}
</Card.Root>
