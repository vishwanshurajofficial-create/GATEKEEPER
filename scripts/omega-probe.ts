import { gatewayModel, runModelProviderSmokeProof } from "@future-agi/omega-core";

// One harmless inference probe: no tools, no project source, no filesystem access.
// Reads credentials only from OMEGA_MODEL_BASE_URL / OMEGA_MODEL / OMEGA_MODEL_API_KEY,
// inherited from a parent that prompted for them. Never prints the key.

const required = ["OMEGA_MODEL_BASE_URL", "OMEGA_MODEL", "OMEGA_MODEL_API_KEY"] as const;
const missing = required.filter((name) => (process.env[name] ?? "").length === 0);
if (missing.length > 0) {
  console.error(`probe: ${missing.join(", ")} unset — refusing to run against a fallback`);
  process.exit(2);
}

// apiMode "chat" because FreePi is OpenAI Chat-Completions compatible; the model name is not
// in the Responses-preferred list, but pinning it removes the guess.
const provider = gatewayModel({ apiMode: "chat" });

console.log(`probe: base_url=${process.env.OMEGA_MODEL_BASE_URL}`);
console.log(`probe: model=${process.env.OMEGA_MODEL}`);
console.log(`probe: key=<set, ${(process.env.OMEGA_MODEL_API_KEY ?? "").length} chars, not shown>`);

const receipt = await runModelProviderSmokeProof({
  provider,
  providerKind: "gateway",
  providerModel: process.env.OMEGA_MODEL,
  prompt: "Reply with exactly: PROBE_OK",
  expectedText: "PROBE_OK",
  timeoutMs: 90_000,
  live: true,
});

// Scrub the key from any echoed text before printing.
const key = process.env.OMEGA_MODEL_API_KEY ?? "";
const scrub = (value: unknown): string =>
  (typeof value === "string" ? value : JSON.stringify(value)).split(key).join("<redacted>");

console.log(`probe: providerId=${receipt.providerId}`);
console.log(`probe: status=${receipt.status}`);
console.log(`probe: model=${process.env.OMEGA_MODEL}`);
console.log(`probe: base_url=${process.env.OMEGA_MODEL_BASE_URL}`);
console.log(`probe: challengePassed=${receipt.challengePassed}`);
console.log(`probe: responseLength=${receipt.responseContentLength}`);
console.log(`probe: preview=${scrub(receipt.responsePreview)}`);

const ok = receipt.status === "passed";
console.log(`probe: exit=${ok ? 0 : 1}`);
process.exitCode = ok ? 0 : 1;
