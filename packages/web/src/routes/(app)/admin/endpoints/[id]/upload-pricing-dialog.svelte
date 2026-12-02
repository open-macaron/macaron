<script lang="ts">
  import UploadIcon from "@lucide/svelte/icons/upload";
  import { toast } from "svelte-sonner";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Dialog from "#lib/components/ui/dialog/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Spinner } from "#lib/components/ui/spinner/index.js";
  import { UploadPricingInput } from "#lib/admin/forms.js";
  import { uploadPricing } from "../endpoints.remote.ts";

  let { endpointId, endpointName }: { endpointId: string; endpointName: string } = $props();
  let open = $state(false);
  // One form instance per endpoint.
  const upload = $derived(uploadPricing.for(endpointId));

  const count = (names: readonly unknown[], one: string): string => `${String(names.length)} ${one}${names.length === 1 ? "" : "s"}`;
</script>

<Dialog.Root bind:open>
  <Dialog.Trigger>
    {#snippet child({ props })}
      <Button variant="outline" {...props}><UploadIcon />Upload pricing</Button>
    {/snippet}
  </Dialog.Trigger>
  <Dialog.Content class="sm:max-w-xl">
    <form
      class="grid gap-6"
      enctype="multipart/form-data"
      {...upload.preflight(UploadPricingInput).enhance(async (form) => {
        if (!(await form.submit())) return;
        const report = upload.result;
        if (report === undefined) return;
        form.element.reset();
        open = false;
        toast.success(`${endpointName}'s prices are updated`, {
          description: `${count(report.added, "model")} added, ${count(report.repriced, "price")} changed${report.unpriced.length > 0 ? `, ${count(report.unpriced, "model")} without a usable price` : ""}.`,
        });
      })}
    >
      <Dialog.Header>
        <Dialog.Title>Upload {endpointName}'s pricing</Dialog.Title>
        <Dialog.Description>
          It replaces the catalog: a changed price is kept in the model's history, and a model the file no longer names loses its price, so runs stop using it.
        </Dialog.Description>
      </Dialog.Header>
      <input {...upload.fields.endpointId.as("hidden", endpointId)} />
      <Field.Field>
        <Field.Label for="upload-pricing-{endpointId}">pricing.json</Field.Label>
        {@const pricing = upload.fields.pricing.as("file")}
        <Input id="upload-pricing-{endpointId}" type="file" accept=".json,application/json" name={pricing.name} aria-invalid={pricing["aria-invalid"]} />
        <Field.Description>Bifrost's price-list format: prices per token, or <code>"free": true</code> with <code>"max_run_tokens"</code>.</Field.Description>
        <Field.Error errors={upload.fields.pricing.issues()} />
      </Field.Field>
      <Dialog.Footer>
        <Dialog.Close>
          {#snippet child({ props })}
            <Button variant="outline" {...props}>Cancel</Button>
          {/snippet}
        </Dialog.Close>
        <Button type="submit" disabled={upload.pending > 0}>
          {#if upload.pending > 0}<Spinner />{/if}
          Upload
        </Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
