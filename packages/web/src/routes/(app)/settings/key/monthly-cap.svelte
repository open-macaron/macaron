<script lang="ts">
  import { toast } from "svelte-sonner";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Progress } from "#lib/components/ui/progress/index.js";
  import { Spinner } from "#lib/components/ui/spinner/index.js";
  import { formatUsd } from "#lib/format.js";
  import { CapInput, type LlmKey } from "#lib/keys/forms.js";
  import { setCap } from "./key.remote.ts";

  let { llmKey }: { llmKey: LlmKey } = $props();
  // One form instance per key.
  const cap = $derived(setCap.for(llmKey.id));
  const month = $derived(llmKey.month);
  const committed = $derived(month.spentUsd + month.reservedUsd);
</script>

<section class="grid gap-3" aria-labelledby="monthly-cap-{llmKey.id}">
  <div>
    <h3 id="monthly-cap-{llmKey.id}" class="text-sm font-medium">Monthly cap</h3>
    <p class="text-sm text-muted-foreground">The most this key may be billed each calendar month (UTC). A run that could pass it is refused, with what's left. Repository caps apply as well.</p>
  </div>
  <div class="grid gap-2">
    <div class="flex items-baseline justify-between text-sm">
      <span>
        <span class="font-medium tabular-nums">{formatUsd(month.spentUsd)}</span> billed this month{#if month.reservedUsd > 0}, {formatUsd(month.reservedUsd)} reserved by runs in progress{/if}
      </span>
      <span class="text-muted-foreground">{month.monthlyCapUsd === null ? "No cap" : `of ${formatUsd(month.monthlyCapUsd)}`}</span>
    </div>
    {#if month.monthlyCapUsd !== null}
      <Progress value={Math.min(100, (committed / month.monthlyCapUsd) * 100)} aria-label="Share of the monthly cap of {llmKey.name} used" />
    {/if}
  </div>
  <form
    class="flex flex-wrap items-start gap-3"
    {...cap.preflight(CapInput).enhance(async (form) => {
      if (!(await form.submit())) return;
      const saved = cap.result;
      if (saved === undefined) return;
      toast.success(saved.monthlyCapUsd === null ? `The monthly cap of "${saved.name}" is cleared` : `The monthly cap of "${saved.name}" is ${formatUsd(saved.monthlyCapUsd)}`);
    })}
  >
    <input {...cap.fields.keyId.as("hidden", llmKey.id)} />
    <Field.Field class="w-56">
      <Field.Label for="monthly-cap-input-{llmKey.id}" class="sr-only">Monthly cap of {llmKey.name} in dollars</Field.Label>
      <Input id="monthly-cap-input-{llmKey.id}" placeholder="No cap" step="0.01" {...cap.fields.monthlyCapUsd.as("number")} value={month.monthlyCapUsd ?? undefined} />
      <Field.Error errors={cap.fields.monthlyCapUsd.issues()} />
    </Field.Field>
    <Button type="submit" variant="outline" disabled={cap.pending > 0}>
      {#if cap.pending > 0}<Spinner />{/if}
      Save cap
    </Button>
  </form>
</section>
