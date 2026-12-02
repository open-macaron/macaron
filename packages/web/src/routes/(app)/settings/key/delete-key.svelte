<script lang="ts">
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import TriangleAlertIcon from "@lucide/svelte/icons/triangle-alert";
  import { toast } from "svelte-sonner";
  import * as Alert from "#lib/components/ui/alert/index.js";
  import * as AlertDialog from "#lib/components/ui/alert-dialog/index.js";
  import { Button } from "#lib/components/ui/button/index.js";
  import type { LlmKey } from "#lib/keys/forms.js";
  import { deleteKey } from "./key.remote.ts";
  import SignInAgain from "./sign-in-again.svelte";

  /** `defaultName`: the user's default key, if they have one; `others`: how many keys they keep. */
  let { llmKey, defaultName, others, freshUntil, onDeleted }: { llmKey: LlmKey; defaultName: string | undefined; others: number; freshUntil: string; onDeleted: () => void } = $props();
  let open = $state(false);
  let stale = $state(false);

  function onOpenChange(next: boolean): void {
    if (next) stale = Date.now() > Date.parse(freshUntil);
  }

  async function remove(): Promise<void> {
    try {
      const { deleted } = await deleteKey(llmKey.id);
      if (!deleted) {
        stale = true;
        return;
      }
      open = false;
      onDeleted();
      toast.success(`Your key "${llmKey.name}" is deleted`, { description: others === 0 ? "The bot can't run for you until you save another." : undefined });
    } catch {
      toast.error("Your key could not be deleted", { description: "Try again in a moment." });
    }
  }
</script>

<AlertDialog.Root bind:open {onOpenChange}>
  <AlertDialog.Trigger>
    {#snippet child({ props })}
      <Button variant="outline" size="sm" {...props}>
        <Trash2Icon />
        Delete
      </Button>
    {/snippet}
  </AlertDialog.Trigger>
  <AlertDialog.Content>
    <AlertDialog.Header>
      <AlertDialog.Title>Delete your key "{llmKey.name}", ending in {llmKey.last4}?</AlertDialog.Title>
      <AlertDialog.Description>It is erased from macaron. Its history stays.</AlertDialog.Description>
    </AlertDialog.Header>
    {#if others === 0}
      <Alert.Root variant="destructive">
        <TriangleAlertIcon />
        <Alert.Title>It's your only key</Alert.Title>
        <Alert.Description>The bot refuses the runs you ask for until you save another.</Alert.Description>
      </Alert.Root>
    {:else if llmKey.isDefault}
      <Alert.Root variant="destructive">
        <TriangleAlertIcon />
        <Alert.Title>It's your default key</Alert.Title>
        <Alert.Description>You will have no default: the bot refuses your runs on every repository your other keys aren't set for, until you make one of them the default.</Alert.Description>
      </Alert.Root>
    {/if}
    {#if llmKey.targets.length > 0 && others > 0 && !llmKey.isDefault}
      <Alert.Root variant={defaultName === undefined ? "destructive" : "default"}>
        <TriangleAlertIcon />
        <Alert.Title>{defaultName === undefined ? "You have no default key: the bot will refuse your runs on" : `Your default key "${defaultName}" will pay for`}</Alert.Title>
        <Alert.Description>
          <ul class="list-inside list-disc font-mono text-xs">
            {#each llmKey.targets as target (target)}<li>{target}</li>{/each}
          </ul>
        </Alert.Description>
      </Alert.Root>
    {/if}
    {#if stale}
      <SignInAgain action="delete a key" />
    {/if}
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Keep it</AlertDialog.Cancel>
      {#if !stale}
        <!-- A plain button: the dialog stays open if the controller asks for a fresh sign-in. -->
        <Button variant="destructive" onclick={remove}>Delete</Button>
      {/if}
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
