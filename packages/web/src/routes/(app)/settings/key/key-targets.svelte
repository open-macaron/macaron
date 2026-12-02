<script lang="ts">
  import XIcon from "@lucide/svelte/icons/x";
  import { toast } from "svelte-sonner";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Card from "#lib/components/ui/card/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import * as NativeSelect from "#lib/components/ui/native-select/index.js";
  import { Spinner } from "#lib/components/ui/spinner/index.js";
  import * as Table from "#lib/components/ui/table/index.js";
  import { type LlmKey, TargetInput } from "#lib/keys/forms.js";
  import { removeTarget, setTarget } from "./key.remote.ts";

  let { keys }: { keys: readonly LlmKey[] } = $props();
  // Repositories under their organisation, organisations first: the order in which they win reads top to bottom.
  const rows = $derived(keys.flatMap((key) => key.targets.map((target) => ({ target, key }))).toSorted((a, b) => a.target.localeCompare(b.target)));
  const defaultKey = $derived(keys.find((key) => key.isDefault));
  let keyId = $derived(keys.find((key) => !key.isDefault)?.id ?? keys[0]?.id);
  let removing = $state<string | undefined>(undefined);
  const fields = setTarget.fields;

  async function remove(target: string): Promise<void> {
    removing = target;
    try {
      await removeTarget(target);
      toast.success(`${target} is billed to ${defaultKey === undefined ? "no key: you have no default" : `your default key "${defaultKey.name}"`}`);
    } catch {
      toast.error(`${target} could not be removed`, { description: "Try again in a moment." });
    } finally {
      removing = undefined;
    }
  }
</script>

<Card.Root class="gap-0 pb-0">
  <Card.Header class="pb-6">
    <Card.Title>Organisations and repositories</Card.Title>
    <Card.Description>
      Runs on these are billed to the key set for them instead of your default{defaultKey === undefined ? "" : ` ("${defaultKey.name}")`}. A repository wins over its organisation. Setting one again moves it to another key.
    </Card.Description>
  </Card.Header>
  <Card.Content class="grid gap-6 px-0">
    <form
      class="flex flex-wrap items-start gap-3 px-6"
      {...setTarget.preflight(TargetInput).enhance(async (form) => {
        if (!(await form.submit())) return;
        const saved = setTarget.result;
        if (saved === undefined) return;
        form.element.reset();
        toast.success(`${saved.target} is billed to the key you chose`);
      })}
    >
      <Field.Field class="min-w-64 flex-1">
        <Field.Label for="key-target">Organisation or repository</Field.Label>
        <Input id="key-target" autocomplete="off" spellcheck={false} placeholder="podman-desktop or podman-desktop/extension-bootc" {...fields.target.as("text")} />
        <Field.Error errors={fields.target.issues()} />
      </Field.Field>
      <Field.Field class="w-56">
        <Field.Label for="key-target-key">Key</Field.Label>
        <NativeSelect.Root id="key-target-key" class="w-full" {...fields.keyId.as("select")} bind:value={keyId}>
          {#each keys as key (key.id)}
            <NativeSelect.Option value={key.id}>{key.name}</NativeSelect.Option>
          {/each}
        </NativeSelect.Root>
        <Field.Error errors={fields.keyId.issues()} />
      </Field.Field>
      <Button type="submit" class="mt-6" disabled={setTarget.pending > 0}>
        {#if setTarget.pending > 0}<Spinner />{/if}
        Set key
      </Button>
    </form>
    {#if rows.length > 0}
      <Table.Root>
        <Table.Header>
          <Table.Row>
            <Table.Head class="ps-6">Organisation or repository</Table.Head>
            <Table.Head>Billed to</Table.Head>
            <Table.Head class="pe-6"><span class="sr-only">Actions</span></Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each rows as row (row.target)}
            <Table.Row>
              <Table.Cell class="ps-6 font-mono text-xs">{row.target}</Table.Cell>
              <Table.Cell>{row.key.name}</Table.Cell>
              <Table.Cell class="pe-6 text-end">
                <Button variant="ghost" size="sm" disabled={removing === row.target} aria-label="Remove {row.target}" onclick={() => remove(row.target)}>
                  {#if removing === row.target}<Spinner />{:else}<XIcon />{/if}
                  Remove
                </Button>
              </Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    {:else}
      <p class="border-t px-6 py-4 text-sm text-muted-foreground">None yet: your default key pays for every run.</p>
    {/if}
  </Card.Content>
</Card.Root>
