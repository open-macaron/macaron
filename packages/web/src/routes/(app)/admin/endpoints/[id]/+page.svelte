<script lang="ts">
  import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
  import BoxesIcon from "@lucide/svelte/icons/boxes";
  import ImageIcon from "@lucide/svelte/icons/image";
  import { toast } from "svelte-sonner";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import TableSkeleton from "#lib/components/admin/table-skeleton.svelte";
  import PageHeader from "#lib/components/shell/page-header.svelte";
  import { Badge } from "#lib/components/ui/badge/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import { Checkbox } from "#lib/components/ui/checkbox/index.js";
  import * as Empty from "#lib/components/ui/empty/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Label } from "#lib/components/ui/label/index.js";
  import { Spinner } from "#lib/components/ui/spinner/index.js";
  import * as Table from "#lib/components/ui/table/index.js";
  import { formatDate, formatMillions } from "#lib/format.js";
  import { type EndpointModel, OfferedInput } from "#lib/admin/forms.js";
  import { getEndpointModels, getEndpoints, setOffered } from "../endpoints.remote.ts";
  import { providerLabel } from "../providers.ts";
  import { perMTok } from "./prices.ts";
  import DefaultsCard from "./defaults-card.svelte";
  import SyncCatalog from "./sync-catalog.svelte";
  import UploadPricingDialog from "./upload-pricing-dialog.svelte";

  const endpointId = $derived(page.params.id ?? "");
  // One form instance per endpoint.
  const offered = $derived(setOffered.for(endpointId));
  // Filtering hides rows rather than dropping them: every checkbox stays in the form it saves.
  let search = $state("");
  let offeredOnly = $state<boolean>(false);
  const shown = (model: EndpointModel): boolean => {
    const words = search.trim().toLowerCase();
    return (!offeredOnly || model.offered) && (words === "" || `${model.name} ${model.label ?? ""}`.toLowerCase().includes(words));
  };
  const sources: Readonly<Record<NonNullable<EndpointModel["priced"]>["source"], string>> = { seed: "Seeded", upload: "Uploaded", feed: "From the provider" };
</script>

<svelte:boundary>
  {@const endpoint = (await getEndpoints()).find((candidate) => candidate.id === endpointId)}
  {#if endpoint === undefined}
    <Empty.Root>
      <Empty.Header>
        <Empty.Title>No such endpoint</Empty.Title>
        <Empty.Description>It may have been approved on another deployment.</Empty.Description>
      </Empty.Header>
      <Empty.Content><Button href={resolve("/(app)/admin/endpoints")} variant="outline"><ArrowLeftIcon />All endpoints</Button></Empty.Content>
    </Empty.Root>
  {:else}
    <PageHeader title={endpoint.name} description={endpoint.pricingNote ?? "The models this endpoint offers its users, and what each costs."}>
      {#snippet actions()}
        <Button href={resolve("/(app)/admin/endpoints")} variant="ghost"><ArrowLeftIcon />All endpoints</Button>
        {#if endpoint.provider === "generic"}
          <UploadPricingDialog endpointId={endpoint.id} endpointName={endpoint.name} />
        {/if}
      {/snippet}
    </PageHeader>
    <div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      <Badge variant="outline">{providerLabel[endpoint.provider]}</Badge>
      <span class="font-mono text-xs">{endpoint.baseUrl}</span>
      {#if !endpoint.enabled}<Badge variant="secondary">Disabled</Badge>{/if}
    </div>
    {#if endpoint.provider === "openrouter"}
      <SyncCatalog endpointId={endpoint.id} endpointName={endpoint.name} />
    {/if}

    <Card.Root class="gap-0 py-0">
      <Card.Header class="border-b py-4">
        <Card.Title>Models</Card.Title>
        <Card.Description>Users pick among the offered models. A model without a usable price can't be offered: runs would have no budget on it.</Card.Description>
      </Card.Header>
      <svelte:boundary>
        {@const models = await getEndpointModels(endpointId)}
        {#if models.length === 0}
          <Empty.Root>
            <Empty.Header>
              <Empty.Media variant="icon"><BoxesIcon /></Empty.Media>
              <Empty.Title>No models yet</Empty.Title>
              <Empty.Description>
                {endpoint.provider === "generic" ? "Upload this endpoint's pricing.json" : "Sync its catalog"}: runs on it are refused until it offers models at a price.
              </Empty.Description>
            </Empty.Header>
          </Empty.Root>
        {:else}
          <form
            {...offered.preflight(OfferedInput).enhance(async (form) => {
              if (!(await form.submit())) return;
              toast.success(`${endpoint.name} offers ${String(offered.result?.offered ?? 0)} models`);
            })}
          >
            <input {...offered.fields.endpointId.as("hidden", endpointId)} />
            {#if models.length > 10}
              <div class="flex flex-wrap items-center gap-4 border-b px-6 py-3">
                <Input type="search" class="max-w-xs" placeholder="Filter models" aria-label="Filter models" bind:value={search} />
                <div class="flex items-center gap-2">
                  <Checkbox id="offered-only-{endpointId}" bind:checked={offeredOnly} />
                  <Label for="offered-only-{endpointId}">Offered only</Label>
                </div>
                <span class="ms-auto text-sm text-muted-foreground">{String(models.filter((model) => model.offered).length)} of {String(models.length)} offered</span>
              </div>
            {/if}
            <Table.Root>
              <Table.Header>
                <Table.Row>
                  <Table.Head class="w-12 ps-6"><span class="sr-only">Offered</span></Table.Head>
                  <Table.Head>Model</Table.Head>
                  <Table.Head class="text-end">Input / MTok</Table.Head>
                  <Table.Head class="text-end">Output / MTok</Table.Head>
                  <Table.Head class="text-end">Cache read / MTok</Table.Head>
                  <Table.Head class="pe-6">Price</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each models as model (model.id)}
                  {@const attrs = offered.fields.modelIds.as("checkbox", model.id, model.offered)}
                  <Table.Row class={shown(model) ? "" : "hidden"}>
                    <Table.Cell class="ps-6">
                      <Checkbox
                        id="offered-{model.id}"
                        name={attrs.name}
                        value={model.id}
                        checked={attrs.checked}
                        disabled={model.price === null}
                        aria-label="Offer {model.name}"
                      />
                    </Table.Cell>
                    <Table.Cell>
                      <div class="flex flex-wrap items-center gap-2">
                        <label for="offered-{model.id}" class="font-mono text-xs">{model.name}</label>
                        {#if model.readsImages}<ImageIcon class="size-3.5 text-muted-foreground" aria-label="Reads images" />{/if}
                        {#if model.isDefault}<Badge variant="secondary">Default</Badge>{/if}
                        {#if model.isDefaultFast}<Badge variant="secondary">Fast default</Badge>{/if}
                      </div>
                      {#if model.label !== null && model.label !== model.name}<div class="text-xs text-muted-foreground">{model.label}</div>{/if}
                    </Table.Cell>
                    <Table.Cell class="text-end tabular-nums">{perMTok(model.price, "input_cost_per_token")}</Table.Cell>
                    <Table.Cell class="text-end tabular-nums">{perMTok(model.price, "output_cost_per_token")}</Table.Cell>
                    <Table.Cell class="text-end tabular-nums">{perMTok(model.price, "cache_read_input_token_cost")}</Table.Cell>
                    <Table.Cell class="pe-6 text-muted-foreground">
                      {#if model.price === null}
                        <Badge variant="destructive">Unpriced</Badge>
                      {:else if model.price.free}
                        Free, up to {formatMillions(model.price.maxRunTokens)} tokens a run
                      {:else if model.priced !== null}
                        {sources[model.priced.source]} {formatDate(model.priced.at)}
                      {/if}
                    </Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
            <div class="flex items-center justify-between gap-4 border-t px-6 py-4">
              <Field.Error errors={offered.fields.modelIds.issues()} />
              <Button type="submit" class="ms-auto" disabled={offered.pending > 0}>
                {#if offered.pending > 0}<Spinner />{/if}
                Save offered models
              </Button>
            </div>
          </form>
        {/if}
        {#snippet pending()}
          <TableSkeleton />
        {/snippet}
        {#snippet failed(error, reset)}
          <Empty.Root>
            <Empty.Header>
              <Empty.Title>The models could not be loaded</Empty.Title>
              <Empty.Description>{error instanceof Error ? error.message : "Try again in a moment."}</Empty.Description>
            </Empty.Header>
            <Empty.Content><Button variant="outline" onclick={reset}>Try again</Button></Empty.Content>
          </Empty.Root>
        {/snippet}
      </svelte:boundary>
    </Card.Root>

    <svelte:boundary>
      <DefaultsCard endpointId={endpoint.id} endpointName={endpoint.name} models={await getEndpointModels(endpointId)} />
      {#snippet pending()}
        <TableSkeleton rows={2} />
      {/snippet}
    </svelte:boundary>
  {/if}
  {#snippet pending()}
    <TableSkeleton />
  {/snippet}
  {#snippet failed(error, reset)}
    <Empty.Root>
      <Empty.Header>
        <Empty.Title>The endpoint could not be loaded</Empty.Title>
        <Empty.Description>{error instanceof Error ? error.message : "Try again in a moment."}</Empty.Description>
      </Empty.Header>
      <Empty.Content><Button variant="outline" onclick={reset}>Try again</Button></Empty.Content>
    </Empty.Root>
  {/snippet}
</svelte:boundary>
