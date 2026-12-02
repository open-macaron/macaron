<script lang="ts">
  import StarIcon from "@lucide/svelte/icons/star";
  import { toast } from "svelte-sonner";
  import StatusBadge from "#lib/components/admin/status-badge.svelte";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { Separator } from "#lib/components/ui/separator/index.js";
  import { formatDate } from "#lib/format.js";
  import type { LlmKey, MyLlmKeys } from "#lib/keys/forms.js";
  import DeleteKey from "./delete-key.svelte";
  import { makeDefault } from "./key.remote.ts";
  import KeyModels from "./key-models.svelte";
  import MonthlyCap from "./monthly-cap.svelte";
  import MonthlyTokenCap from "./monthly-token-cap.svelte";
  import ReplaceKeyDialog from "./replace-key-dialog.svelte";

  /** One of `mine.keys`; `onChanged` runs after a change the history shows. */
  let { llmKey, mine, onChanged }: { llmKey: LlmKey; mine: MyLlmKeys; onChanged: () => void } = $props();
  const defaultKey = $derived(mine.keys.find((key) => key.isDefault));
  let promoting = $state(false);

  async function promote(): Promise<void> {
    promoting = true;
    try {
      const { name } = await makeDefault(llmKey.id);
      toast.success(`"${name}" is your default key`, { description: "It pays for every repository your other keys aren't set for." });
    } catch {
      toast.error("The default key could not be changed", { description: "Try again in a moment." });
    } finally {
      promoting = false;
    }
  }
</script>

<Card.Root>
  <Card.Header>
    <Card.Title class="flex items-center gap-2">
      {llmKey.name}
      {#if llmKey.isDefault}<Badge variant="secondary">Default</Badge>{/if}
    </Card.Title>
    <Card.Description>{llmKey.endpoint.name} <span class="font-mono text-xs">({llmKey.endpoint.baseUrl})</span></Card.Description>
    <Card.Action class="flex flex-wrap justify-end gap-2">
      {#if !llmKey.isDefault}
        <Button variant="outline" size="sm" disabled={promoting} onclick={promote}><StarIcon />Make default</Button>
      {/if}
      {#if mine.storage && mine.endpoints.length > 0}
        <ReplaceKeyDialog {llmKey} freshUntil={mine.freshUntil} onSaved={onChanged} />
      {/if}
      <DeleteKey {llmKey} defaultName={defaultKey?.name} others={mine.keys.length - 1} freshUntil={mine.freshUntil} onDeleted={onChanged} />
    </Card.Action>
  </Card.Header>
  <Card.Content class="grid gap-6">
    <dl class="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-4">
      <div class="grid gap-1">
        <dt class="text-muted-foreground">Key</dt>
        <dd class="font-mono">••••••••{llmKey.last4}</dd>
      </div>
      <div class="grid gap-1">
        <dt class="text-muted-foreground">Status</dt>
        <dd>
          {#if !llmKey.endpoint.enabled}
            <StatusBadge tone="inactive" label="Endpoint disabled" />
          {:else if llmKey.status === "rejected"}
            <StatusBadge tone="danger" label="Refused by the endpoint" />
          {:else}
            <StatusBadge tone="success" label="Valid" />
          {/if}
        </dd>
      </div>
      <div class="grid gap-1">
        <dt class="text-muted-foreground">Last checked</dt>
        <dd>{formatDate(llmKey.validatedAt)}</dd>
      </div>
      <div class="grid gap-1">
        <dt class="text-muted-foreground">Pays for</dt>
        <dd class="flex flex-wrap gap-1">
          {#if llmKey.isDefault}
            <span>Every repository no other key is set for</span>
          {/if}
          {#each llmKey.targets as target (target)}<Badge variant="outline" class="font-mono">{target}</Badge>{/each}
          {#if !llmKey.isDefault && llmKey.targets.length === 0}
            <span class="text-muted-foreground">Nothing yet: set it for an organisation or a repository below</span>
          {/if}
        </dd>
      </div>
    </dl>
    {#if !llmKey.endpoint.enabled}
      <Alert.Root variant="destructive">
        <Alert.Description>An administrator disabled {llmKey.endpoint.name}: the bot can't use this key. Replace it with a key for another endpoint.</Alert.Description>
      </Alert.Root>
    {:else if llmKey.status === "rejected"}
      <Alert.Root variant="destructive">
        <Alert.Description>{llmKey.endpoint.name} refused this key during a run. Save it again, or another one.</Alert.Description>
      </Alert.Root>
    {/if}
    {#if llmKey.endpoint.pricingNote !== null}
      <p class="text-sm text-muted-foreground">{llmKey.endpoint.pricingNote}</p>
    {/if}
    <Separator />
    <KeyModels {llmKey} endpoint={mine.endpoints.find((endpoint) => endpoint.id === llmKey.endpoint.id)} />
    <Separator />
    <div class="grid gap-8 lg:grid-cols-2">
      <MonthlyCap {llmKey} />
      <MonthlyTokenCap {llmKey} />
    </div>
  </Card.Content>
</Card.Root>
