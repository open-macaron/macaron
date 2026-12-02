<script lang="ts">
  import ChevronDownIcon from "@lucide/svelte/icons/chevron-down";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import { toast } from "svelte-sonner";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Collapsible from "#lib/components/ui/collapsible/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Spinner } from "#lib/components/ui/spinner/index.js";
  import { SyncCatalogInput } from "#lib/admin/forms.js";
  import { syncCatalog } from "../endpoints.remote.ts";

  let { endpointId, endpointName }: { endpointId: string; endpointName: string } = $props();
  // One form instance per endpoint.
  const sync = $derived(syncCatalog.for(endpointId));

  const count = (names: readonly unknown[], one: string): string => `${String(names.length)} ${one}${names.length === 1 ? "" : "s"}`;
</script>

<form
  class="grid gap-3"
  {...sync.preflight(SyncCatalogInput).enhance(async (form) => {
    if (!(await form.submit())) return;
    if (sync.result !== undefined) toast.success(`${endpointName}'s catalog is up to date`);
  })}
>
  <input {...sync.fields.endpointId.as("hidden", endpointId)} />
  <div class="flex flex-wrap items-center justify-between gap-3">
    <p class="text-sm text-muted-foreground">Models and prices come from OpenRouter's public catalog, refreshed every day. New models stay unoffered until you offer them.</p>
    <Button type="submit" variant="outline" disabled={sync.pending > 0}>
      {#if sync.pending > 0}<Spinner />{:else}<RefreshCwIcon />{/if}
      Sync now
    </Button>
  </div>
  <Field.Error errors={sync.fields.issues()} />
  {#if sync.result !== undefined}
    {@const report = sync.result}
    <Alert.Root>
      <RefreshCwIcon />
      <Alert.Title>{count(report.added, "model")} added, {count(report.repriced, "price")} changed, {count(report.unpriced, "model")} without a usable price</Alert.Title>
      {#if report.unpriced.length > 0}
        <Alert.Description>
          <Collapsible.Root>
            <Collapsible.Trigger>
              {#snippet child({ props })}
                <Button variant="link" class="h-auto p-0" {...props}>Why some models have no price <ChevronDownIcon /></Button>
              {/snippet}
            </Collapsible.Trigger>
            <Collapsible.Content>
              <ul class="mt-2 grid gap-1">
                {#each report.unpriced as model (model.name)}
                  <li><span class="font-mono text-xs">{model.name}</span>: {model.reason}</li>
                {/each}
              </ul>
            </Collapsible.Content>
          </Collapsible.Root>
        </Alert.Description>
      {/if}
    </Alert.Root>
  {/if}
</form>
