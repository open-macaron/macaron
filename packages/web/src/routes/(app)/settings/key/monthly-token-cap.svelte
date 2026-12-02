<script lang="ts">
  import { toast } from "svelte-sonner";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as Field from "#lib/components/ui/field/index.js";
  import { Input } from "#lib/components/ui/input/index.js";
  import { Progress } from "#lib/components/ui/progress/index.js";
  import { Spinner } from "#lib/components/ui/spinner/index.js";
  import { formatTokens } from "#lib/format.js";
  import { type LlmKey, TokenCapInput } from "#lib/keys/forms.js";
  import { setTokenCap } from "./key.remote.ts";

  let { llmKey }: { llmKey: LlmKey } = $props();
  // One form instance per key.
  const cap = $derived(setTokenCap.for(llmKey.id));
  const month = $derived(llmKey.month);
  const committed = $derived(month.tokensUsed + month.tokensReserved);
</script>

<section class="grid gap-3" aria-labelledby="monthly-token-cap-{llmKey.id}">
  <div>
    <h3 id="monthly-token-cap-{llmKey.id}" class="text-sm font-medium">Monthly token cap</h3>
    <p class="text-sm text-muted-foreground">
      The most tokens this key's runs on free models may use each calendar month (UTC): they cost $0, so the dollar cap can't bound them. A run that could pass it is refused, with what's left.
    </p>
  </div>
  <div class="grid gap-2">
    <div class="flex items-baseline justify-between text-sm">
      <span>
        <span class="font-medium tabular-nums">{formatTokens(month.tokensUsed)}</span> tokens used this month{#if month.tokensReserved > 0}, {formatTokens(month.tokensReserved)} reserved by runs in progress{/if}
      </span>
      <span class="text-muted-foreground">{month.monthlyTokenCap === null ? "No cap" : `of ${formatTokens(month.monthlyTokenCap)}`}</span>
    </div>
    {#if month.monthlyTokenCap !== null}
      <Progress value={Math.min(100, (committed / month.monthlyTokenCap) * 100)} aria-label="Share of the monthly token cap of {llmKey.name} used" />
    {/if}
  </div>
  <form
    class="flex flex-wrap items-start gap-3"
    {...cap.preflight(TokenCapInput).enhance(async (form) => {
      if (!(await form.submit())) return;
      const saved = cap.result;
      if (saved === undefined) return;
      toast.success(saved.monthlyTokenCap === null ? `The monthly token cap of "${saved.name}" is cleared` : `The monthly token cap of "${saved.name}" is ${formatTokens(saved.monthlyTokenCap)} tokens`);
    })}
  >
    <input {...cap.fields.keyId.as("hidden", llmKey.id)} />
    <Field.Field class="w-56">
      <Field.Label for="monthly-token-cap-input-{llmKey.id}" class="sr-only">Monthly token cap of {llmKey.name} in millions of tokens</Field.Label>
      <Input
        id="monthly-token-cap-input-{llmKey.id}"
        placeholder="No cap"
        step="1"
        {...cap.fields.monthlyTokenCapMillions.as("number")}
        value={month.monthlyTokenCap === null ? undefined : month.monthlyTokenCap / 1_000_000}
      />
      <Field.Description>In millions of tokens.</Field.Description>
      <Field.Error errors={cap.fields.monthlyTokenCapMillions.issues()} />
    </Field.Field>
    <Button type="submit" variant="outline" disabled={cap.pending > 0}>
      {#if cap.pending > 0}<Spinner />{/if}
      Save token cap
    </Button>
  </form>
</section>
