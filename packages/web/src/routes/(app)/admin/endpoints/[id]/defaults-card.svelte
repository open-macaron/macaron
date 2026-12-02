<script lang="ts">
  import { toast } from "svelte-sonner";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import * as NativeSelect from "#lib/components/ui/native-select/index.js";
  import { Spinner } from "#lib/components/ui/spinner/index.js";
  import { DefaultsInput, type EndpointModel } from "#lib/admin/forms.js";
  import { setDefaults } from "../endpoints.remote.ts";

  let { endpointId, endpointName, models }: { endpointId: string; endpointName: string; models: readonly EndpointModel[] } = $props();
  // One form instance per endpoint.
  const defaults = $derived(setDefaults.for(endpointId));
  const offered = $derived(models.filter((model) => model.offered && model.price !== null));
  const label = (model: EndpointModel): string => `${model.label ?? model.name}${model.price?.free === true ? " (free)" : ""}`;
</script>

<Card.Root>
  <Card.Header>
    <Card.Title>Defaults</Card.Title>
    <Card.Description>The models a run on {endpointName} uses when its key picks none. Rules are checked on the model unless the key picks a review model.</Card.Description>
  </Card.Header>
  <Card.Content>
    <form
      class="grid gap-4"
      {...defaults.preflight(DefaultsInput).enhance(async (form) => {
        if (!(await form.submit())) return;
        toast.success(`${endpointName}'s defaults are saved`);
      })}
    >
      <input {...defaults.fields.endpointId.as("hidden", endpointId)} />
      <Field.Group class="grid gap-4 sm:grid-cols-2">
        <Field.Field>
          <Field.Label for="default-model-{endpointId}">Default model</Field.Label>
          <NativeSelect.Root id="default-model-{endpointId}" class="w-full" {...defaults.fields.modelId.as("select")} value={models.find((model) => model.isDefault)?.id ?? ""}>
            <NativeSelect.Option value="" disabled>Choose a model</NativeSelect.Option>
            {#each offered as model (model.id)}
              <NativeSelect.Option value={model.id}>{label(model)}</NativeSelect.Option>
            {/each}
          </NativeSelect.Root>
          <Field.Error errors={defaults.fields.modelId.issues()} />
        </Field.Field>
        <Field.Field>
          <Field.Label for="default-fast-model-{endpointId}">Fast model</Field.Label>
          <NativeSelect.Root id="default-fast-model-{endpointId}" class="w-full" {...defaults.fields.fastModelId.as("select")} value={models.find((model) => model.isDefaultFast)?.id ?? ""}>
            <NativeSelect.Option value="" disabled>Choose a model</NativeSelect.Option>
            {#each offered as model (model.id)}
              <NativeSelect.Option value={model.id}>{label(model)}</NativeSelect.Option>
            {/each}
          </NativeSelect.Root>
          <Field.Description>For quick chores: titles, summaries.</Field.Description>
          <Field.Error errors={defaults.fields.fastModelId.issues()} />
        </Field.Field>
      </Field.Group>
      <div>
        <Button type="submit" variant="outline" disabled={defaults.pending > 0 || offered.length === 0}>
          {#if defaults.pending > 0}<Spinner />{/if}
          Save defaults
        </Button>
      </div>
    </form>
  </Card.Content>
</Card.Root>
