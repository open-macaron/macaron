<script lang="ts">
  import PlusIcon from "@lucide/svelte/icons/plus";
  import { toast } from "svelte-sonner";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import * as NativeSelect from "#lib/components/ui/native-select/index.js";
  import { Spinner } from "#lib/components/ui/spinner/index.js";
  import { AddKeyInput, type EndpointChoice } from "#lib/keys/forms.js";
  import { addKey } from "./key.remote.ts";
  import SignInAgain from "./sign-in-again.svelte";

  /**
   * `first`: the user has no key yet. `hasDefault`: they have a default key; without one, this key
   * becomes it. `onSaved` runs after it is stored.
   */
  let { endpoints, freshUntil, first, hasDefault, onSaved }: { endpoints: readonly EndpointChoice[]; freshUntil: string; first: boolean; hasDefault: boolean; onSaved: () => void } = $props();

  let open = $state(false);
  // Decided when the dialog opens, and again if the controller says so: the sign-in may age meanwhile.
  let stale = $state(false);
  let endpointId = $derived(endpoints[0]?.id);
  const chosen = $derived(endpoints.find((endpoint) => endpoint.id === endpointId));
  const fields = addKey.fields;

  function onOpenChange(next: boolean): void {
    if (next) stale = Date.now() > Date.parse(freshUntil);
  }
</script>

<Dialog.Root bind:open {onOpenChange}>
  <Dialog.Trigger>
    {#snippet child({ props })}
      <Button variant={first ? "default" : "outline"} {...props}><PlusIcon />Add a key</Button>
    {/snippet}
  </Dialog.Trigger>
  <Dialog.Content class="sm:max-w-xl">
    <Dialog.Header>
      <Dialog.Title>Add an LLM key</Dialog.Title>
      <Dialog.Description>
        {#if first}
          The runs you ask for are billed to this key.
        {:else if hasDefault}
          It pays for the organisations and repositories you set it for; your default key pays for the rest.
        {:else}
          You have no default key, so this one becomes it: it pays for every run, except on the organisations and repositories you set another key for.
        {/if}
      </Dialog.Description>
    </Dialog.Header>
    {#if stale}
      <SignInAgain action="save a key" />
    {:else}
      <form
        class="grid gap-6"
        {...addKey.preflight(AddKeyInput).enhance(async (form) => {
          if (!(await form.submit())) return;
          const result = addKey.result;
          if (result === undefined) return;
          if (!result.saved) {
            stale = true;
            return;
          }
          form.element.reset();
          open = false;
          onSaved();
          toast.success(`Your key "${result.name}" is saved`, { description: `For ${result.endpointName}, it ends in ${result.last4}.` });
          if (result.missingModels.length > 0) {
            toast.warning(`${result.endpointName} doesn't list every model the bot uses`, { description: `Missing: ${result.missingModels.join(", ")}. Runs that need them will fail.`, duration: 20_000 });
          }
        })}
      >
        <Field.Group>
          <Field.Field>
            <Field.Label for="key-name">Name</Field.Label>
            <Input id="key-name" autocomplete="off" placeholder={first ? "Personal" : "Work"} {...fields.name.as("text")} />
            <Field.Description>How you tell it from your other keys. Refusals on GitHub quote it.</Field.Description>
            <Field.Error errors={fields.name.issues()} />
          </Field.Field>
          <Field.Field>
            <Field.Label for="key-endpoint">Endpoint</Field.Label>
            <NativeSelect.Root id="key-endpoint" class="w-full" {...fields.endpointId.as("select")} bind:value={endpointId}>
              {#each endpoints as endpoint (endpoint.id)}
                <NativeSelect.Option value={endpoint.id}>{endpoint.name} ({endpoint.baseUrl})</NativeSelect.Option>
              {/each}
            </NativeSelect.Root>
            {#if chosen?.pricingNote}
              <Field.Description>{chosen.pricingNote}</Field.Description>
            {/if}
            <Field.Error errors={fields.endpointId.issues()} />
          </Field.Field>
          <Field.Field>
            <Field.Label for="key-value">API key</Field.Label>
            <Input id="key-value" autocomplete="off" spellcheck={false} placeholder="Paste the key" {...fields._key.as("password")} />
            <Field.Description>It is checked with the endpoint before it is saved, then never shown again.</Field.Description>
            <Field.Error errors={fields._key.issues()} />
          </Field.Field>
        </Field.Group>
        {#each fields.issues() ?? [] as issue (issue.message)}
          <Alert.Root variant="destructive">
            <Alert.Description>{issue.message}</Alert.Description>
          </Alert.Root>
        {/each}
        <Dialog.Footer>
          <Dialog.Close>
            {#snippet child({ props })}
              <Button variant="outline" {...props}>Cancel</Button>
            {/snippet}
          </Dialog.Close>
          <Button type="submit" disabled={addKey.pending > 0}>
            {#if addKey.pending > 0}<Spinner />{/if}
            Check and save
          </Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
