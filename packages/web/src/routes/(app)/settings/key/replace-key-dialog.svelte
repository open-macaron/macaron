<script lang="ts">
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import { toast } from "svelte-sonner";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Spinner } from "#lib/components/ui/spinner/index.js";
  import { type LlmKey, ReplaceKeyInput } from "#lib/keys/forms.js";
  import { replaceKey } from "./key.remote.ts";
  import SignInAgain from "./sign-in-again.svelte";

  /** A new secret for `llmKey` on its endpoint: it keeps its name, what it pays for, its models and caps. `onSaved` runs after it is stored. */
  let { llmKey, freshUntil, onSaved }: { llmKey: LlmKey; freshUntil: string; onSaved: () => void } = $props();

  let open = $state(false);
  // Decided when the dialog opens, and again if the controller says so: the sign-in may age meanwhile.
  let stale = $state(false);
  // One form instance per key: each dialog keeps its own fields and issues.
  const replace = $derived(replaceKey.for(llmKey.id));

  function onOpenChange(next: boolean): void {
    if (next) stale = Date.now() > Date.parse(freshUntil);
  }
</script>

<Dialog.Root bind:open {onOpenChange}>
  <Dialog.Trigger>
    {#snippet child({ props })}
      <Button variant="outline" size="sm" {...props}><RefreshCwIcon />Replace</Button>
    {/snippet}
  </Dialog.Trigger>
  <Dialog.Content class="sm:max-w-xl">
    <Dialog.Header>
      <Dialog.Title>Replace your key "{llmKey.name}"</Dialog.Title>
      <Dialog.Description>A new key for {llmKey.endpoint.name} takes its place: what it pays for, its models and its monthly caps stay. A key for another endpoint is another key.</Dialog.Description>
    </Dialog.Header>
    {#if stale}
      <SignInAgain action="save a key" />
    {:else}
      <form
        class="grid gap-6"
        {...replace.preflight(ReplaceKeyInput).enhance(async (form) => {
          if (!(await form.submit())) return;
          const result = replace.result;
          if (result === undefined) return;
          if (!result.saved) {
            stale = true;
            return;
          }
          form.element.reset();
          open = false;
          onSaved();
          toast.success(`Your key "${result.name}" is replaced`, { description: `For ${result.endpointName}, it ends in ${result.last4}.` });
          if (result.missingModels.length > 0) {
            toast.warning(`${result.endpointName} doesn't list every model the bot uses`, { description: `Missing: ${result.missingModels.join(", ")}. Runs that need them will fail.`, duration: 20_000 });
          }
        })}
      >
        <input {...replace.fields.keyId.as("hidden", llmKey.id)} />
        <Field.Group>
          <Field.Field>
            <Field.Label for="key-value-{llmKey.id}">API key</Field.Label>
            <Input id="key-value-{llmKey.id}" autocomplete="off" spellcheck={false} placeholder="Paste the key" {...replace.fields._key.as("password")} />
            <Field.Description>It is checked with the endpoint before it is saved, then never shown again.</Field.Description>
            <Field.Error errors={replace.fields._key.issues()} />
          </Field.Field>
        </Field.Group>
        {#each replace.fields.issues() ?? [] as issue (issue.message)}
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
          <Button type="submit" disabled={replace.pending > 0}>
            {#if replace.pending > 0}<Spinner />{/if}
            Check and save
          </Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
