<script lang="ts">
  import PlusIcon from "@lucide/svelte/icons/plus";
  import { toast } from "svelte-sonner";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Spinner } from "#lib/components/ui/spinner/index.js";
  import * as Tabs from "#lib/components/ui/tabs/index.js";
  import { Textarea } from "#lib/components/ui/textarea/index.js";
  import { EndpointInput, OpenRouterEndpointInput } from "#lib/admin/forms.js";
  import { approveEndpoint, approveOpenRouter } from "./endpoints.remote.ts";

  let open = $state(false);
  let provider = $state("generic");
  const fields = approveEndpoint.fields;
</script>

{#snippet footer(pending: boolean)}
  <Dialog.Footer>
    <Dialog.Close>
      {#snippet child({ props })}
        <Button variant="outline" {...props}>Cancel</Button>
      {/snippet}
    </Dialog.Close>
    <Button type="submit" disabled={pending}>
      {#if pending}<Spinner />{/if}
      Approve
    </Button>
  </Dialog.Footer>
{/snippet}

<Dialog.Root bind:open>
  <Dialog.Trigger>
    {#snippet child({ props })}
      <Button {...props}>
        <PlusIcon />
        Approve endpoint
      </Button>
    {/snippet}
  </Dialog.Trigger>
  <Dialog.Content class="sm:max-w-xl">
    <Dialog.Header>
      <Dialog.Title>Approve an endpoint</Dialog.Title>
      <Dialog.Description>Users' keys are only ever sent to an endpoint's base URL, which can't be changed afterwards.</Dialog.Description>
    </Dialog.Header>
    <Tabs.Root bind:value={provider} class="gap-6">
      <Tabs.List class="w-full">
        <Tabs.Trigger value="generic">Generic</Tabs.Trigger>
        <Tabs.Trigger value="openrouter">OpenRouter</Tabs.Trigger>
      </Tabs.List>
      <!-- Only the chosen provider's form is rendered: each has its own Name field. -->
      <Tabs.Content value="generic">
        {#if provider === "generic"}
        <p class="mb-6 text-sm text-muted-foreground">Any API speaking Anthropic's Messages API, with the models it offers and their prices.</p>
        <form
          class="grid gap-6"
          enctype="multipart/form-data"
          {...approveEndpoint.preflight(EndpointInput).enhance(async (form) => {
            if (!(await form.submit())) return;
            const result = approveEndpoint.result;
            form.element.reset();
            open = false;
            if (result !== undefined) toast.success(`${result.name} is approved`, { description: "Choose its default models on its page: runs use them when a key picks none." });
          })}
        >
          <Field.Group>
            <Field.Field>
              <Field.Label for="endpoint-name">Name</Field.Label>
              <Input id="endpoint-name" placeholder="Company gateway" autocomplete="off" {...fields.name.as("text")} />
              <Field.Error errors={fields.name.issues()} />
            </Field.Field>
            <Field.Field>
              <Field.Label for="endpoint-base-url">Base URL</Field.Label>
              <Input id="endpoint-base-url" placeholder="https://api.anthropic.com" autocomplete="off" spellcheck={false} {...fields.baseUrl.as("url")} />
              <Field.Description>https only. Its host must resolve to public addresses.</Field.Description>
              <Field.Error errors={fields.baseUrl.issues()} />
            </Field.Field>
            <Field.Field>
              <Field.Label for="endpoint-pricing-note">Pricing note <span class="font-normal text-muted-foreground">(optional)</span></Field.Label>
              <Textarea id="endpoint-pricing-note" rows={3} placeholder="Billed by the company at a negotiated rate: costs shown are list-price estimates." {...fields.pricingNote.as("text")} />
              <Field.Description>Shown to users next to their estimated costs.</Field.Description>
              <Field.Error errors={fields.pricingNote.issues()} />
            </Field.Field>
            <Field.Field>
              <Field.Label for="endpoint-pricing">Models and prices</Field.Label>
              {@const pricing = fields.pricing.as("file")}
              <Input id="endpoint-pricing" type="file" accept=".json,application/json" name={pricing.name} aria-invalid={pricing["aria-invalid"]} />
              <Field.Description>
                A <code>pricing.json</code> in Bifrost's price-list format: prices per token for each model, or <code>"free": true</code> with <code>"max_run_tokens"</code>. A model without a usable price stays unoffered.
              </Field.Description>
              <Field.Error errors={fields.pricing.issues()} />
            </Field.Field>
          </Field.Group>
          {@render footer(approveEndpoint.pending > 0)}
        </form>
        {/if}
      </Tabs.Content>
      <Tabs.Content value="openrouter">
        {#if provider === "openrouter"}
        <form
          class="grid gap-6"
          {...approveOpenRouter.preflight(OpenRouterEndpointInput).enhance(async (form) => {
            if (!(await form.submit())) return;
            const result = approveOpenRouter.result;
            form.element.reset();
            open = false;
            if (result !== undefined) toast.success(`${result.name} is approved`, { description: "Its models are read from OpenRouter's catalog, daily: offer some and choose the defaults on its page." });
          })}
        >
          <p class="text-sm text-muted-foreground">
            Keys go to <code>https://openrouter.ai/api</code>. Models and prices come from OpenRouter's public catalog, refreshed daily; none is offered until you choose.
          </p>
          <Field.Group>
            <Field.Field>
              <Field.Label for="openrouter-name">Name</Field.Label>
              <Input id="openrouter-name" placeholder="OpenRouter" autocomplete="off" {...approveOpenRouter.fields.name.as("text")} />
              <Field.Error errors={approveOpenRouter.fields.name.issues()} />
            </Field.Field>
            <Field.Field>
              <Field.Label for="openrouter-pricing-note">Pricing note <span class="font-normal text-muted-foreground">(optional)</span></Field.Label>
              <Textarea id="openrouter-pricing-note" rows={3} placeholder="Billed by OpenRouter to each user's own account." {...approveOpenRouter.fields.pricingNote.as("text")} />
              <Field.Description>Shown to users next to their estimated costs.</Field.Description>
              <Field.Error errors={approveOpenRouter.fields.pricingNote.issues()} />
            </Field.Field>
            <Field.Error errors={approveOpenRouter.fields.issues()} />
          </Field.Group>
          {@render footer(approveOpenRouter.pending > 0)}
        </form>
        {/if}
      </Tabs.Content>
    </Tabs.Root>
  </Dialog.Content>
</Dialog.Root>
