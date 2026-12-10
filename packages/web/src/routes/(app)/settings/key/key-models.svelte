<script lang="ts">
  import { Mode } from "@open-macaron/contracts/mode";
  import { toast } from "svelte-sonner";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import * as NativeSelect from "#lib/components/ui/native-select/index.js";
  import { Spinner } from "#lib/components/ui/spinner/index.js";
  import { type EndpointChoice, type LlmKey, type OfferedModel, PicksInput } from "#lib/keys/forms.js";
  import { modeInfo } from "#lib/keys/modes.js";
  import { setPicks } from "./key.remote.ts";

  /** `endpoint`: the key's, as users pick from it; undefined when an administrator disabled it. */
  let { llmKey, endpoint }: { llmKey: LlmKey; endpoint: EndpointChoice | undefined } = $props();
  // One form instance per key.
  const picks = $derived(setPicks.for(llmKey.id));
  const models = $derived(endpoint?.models ?? []);
  const defaultModel = $derived(models.find((model) => model.isDefault));
  const defaultFast = $derived(models.find((model) => model.isDefaultFast));

  const modes = Mode.options;

  const label = (model: OfferedModel): string => `${model.label ?? model.name}${model.free ? " (free, capped by tokens)" : ""}`;
  const fallback = (model: OfferedModel | undefined): string => (model === undefined ? "Endpoint default (none set)" : `Endpoint default (${label(model)})`);
</script>

<section class="grid gap-3" aria-labelledby="key-models-{llmKey.id}">
  <div>
    <h3 id="key-models-{llmKey.id}" class="text-sm font-medium">Models</h3>
    <p class="text-sm text-muted-foreground">What this key's runs use, among what {llmKey.endpoint.name} offers. Left blank, a run uses the endpoint's default. A free model is capped by tokens instead of dollars.</p>
  </div>
  {#if endpoint === undefined}
    <p class="text-sm text-muted-foreground">An administrator disabled {llmKey.endpoint.name}: there is nothing to pick.</p>
  {:else}
    <form
      class="grid gap-4"
      {...picks.preflight(PicksInput).enhance(async (form) => {
        if (!(await form.submit())) return;
        toast.success(`The models of "${llmKey.name}" are saved`);
      })}
    >
      <input {...picks.fields.keyId.as("hidden", llmKey.id)} />
      <Field.Group class="grid gap-4 lg:grid-cols-2">
        <Field.Field>
          <Field.Label for="key-model-{llmKey.id}">Model</Field.Label>
          <NativeSelect.Root id="key-model-{llmKey.id}" class="w-full" {...picks.fields.modelId.as("select")} value={llmKey.picks.modelId ?? ""}>
            <NativeSelect.Option value="">{fallback(defaultModel)}</NativeSelect.Option>
            {#each models as model (model.id)}
              <NativeSelect.Option value={model.id}>{label(model)}</NativeSelect.Option>
            {/each}
          </NativeSelect.Root>
          <Field.Description>Every command runs on it, unless a model is picked for it below.</Field.Description>
          <Field.Error errors={picks.fields.modelId.issues()} />
        </Field.Field>
        <Field.Field>
          <Field.Label for="key-fast-model-{llmKey.id}">Fast model</Field.Label>
          <NativeSelect.Root id="key-fast-model-{llmKey.id}" class="w-full" {...picks.fields.fastModelId.as("select")} value={llmKey.picks.fastModelId ?? ""}>
            <NativeSelect.Option value="">{fallback(defaultFast)}</NativeSelect.Option>
            {#each models as model (model.id)}
              <NativeSelect.Option value={model.id}>{label(model)}</NativeSelect.Option>
            {/each}
          </NativeSelect.Root>
          <Field.Description>For quick chores: titles, summaries.</Field.Description>
          <Field.Error errors={picks.fields.fastModelId.issues()} />
        </Field.Field>
      </Field.Group>
      <Field.Set>
        <Field.Legend variant="label">Per command</Field.Legend>
        <Field.Description>Left blank, a command runs on the model above.</Field.Description>
        <Field.Group class="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {#each modes as mode (mode)}
            <Field.Field>
              <Field.Label for="key-{mode}-model-{llmKey.id}"><code>{modeInfo[mode].command}</code></Field.Label>
              <NativeSelect.Root id="key-{mode}-model-{llmKey.id}" class="w-full" {...picks.fields.modes[mode].as("select")} value={llmKey.picks.modes[mode] ?? ""}>
                <NativeSelect.Option value="">Same as the model</NativeSelect.Option>
                {#each models as model (model.id)}
                  <NativeSelect.Option value={model.id}>{label(model)}</NativeSelect.Option>
                {/each}
              </NativeSelect.Root>
              <Field.Description>{modeInfo[mode].description}</Field.Description>
              <Field.Error errors={picks.fields.modes[mode].issues()} />
            </Field.Field>
          {/each}
        </Field.Group>
      </Field.Set>
      <div>
        <Button type="submit" variant="outline" disabled={picks.pending > 0}>
          {#if picks.pending > 0}<Spinner />{/if}
          Save models
        </Button>
      </div>
    </form>
  {/if}
</section>
