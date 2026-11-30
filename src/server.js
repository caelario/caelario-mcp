import { randomUUID } from "node:crypto";
import process from "node:process";
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import { SETUP_URL } from "./onboarding.js";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const operation = z.string().min(1).max(64).describe("Operation returned by discover_platforms");
const platform = z.string().min(1).max(32).describe("Platform returned by discover_platforms");
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

function apiConfiguration() {
  const apiKey = (process.env.CAELARIO_API_KEY || "").trim();
  if (!apiKey) throw new Error(`Create a free Caelario account and connection key at ${SETUP_URL}, then run npx -y caelario-mcp@latest install codex (or install claude). Paste the key into the installer, never into chat.`);
  const baseUrl = new URL(process.env.CAELARIO_API_URL || "https://api.caelario.com");
  if (!["https:", "http:"].includes(baseUrl.protocol)) throw new Error("CAELARIO_API_URL requires HTTP or HTTPS");
  if (baseUrl.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(baseUrl.hostname)) {
    throw new Error("CAELARIO_API_URL requires HTTPS except on loopback");
  }
  if (baseUrl.pathname !== "/" || baseUrl.search || baseUrl.hash || baseUrl.username || baseUrl.password) {
    throw new Error("CAELARIO_API_URL must contain only an API origin");
  }
  return { apiKey, baseUrl: baseUrl.origin };
}

class ApiError extends Error {
  constructor(message, metadata = {}) {
    super(message);
    this.metadata = metadata;
  }
}

async function api(method, path, { body, params, idempotencyKey } = {}) {
  const { apiKey, baseUrl } = apiConfiguration();
  const timeout = Number(process.env.CAELARIO_MCP_TIMEOUT_MS || 120_000);
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2_147_483_647) {
    throw new Error("CAELARIO_MCP_TIMEOUT_MS must be a positive integer");
  }
  const url = new URL(path, `${baseUrl}/`);
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  const recovery = idempotencyKey ? {
    idempotency_key: idempotencyKey,
    retry_instruction: "Use this idempotency_key with identical arguments to recover the original request; check its job status before starting a new request.",
  } : {};
  let response;
  try {
    response = await fetch(url, {
      method,
      redirect: "manual",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
        "User-Agent": `caelario-mcp/${VERSION}`,
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new ApiError("The Caelario API request could not complete. Its outcome is unknown.", {
      error: "api_transport_error", retryable: true, outcome_unknown: true, ...recovery,
    });
  }
  if (response.status === 204) return null;
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError("The Caelario API returned an invalid response. Check the request before retrying.", {
      error: "invalid_api_response", status_code: response.status,
      retryable: true, outcome_unknown: Boolean(idempotencyKey), ...recovery,
    });
  }
  if (!response.ok) {
    const detail = payload?.detail;
    const code = typeof detail === "object" ? detail?.error : undefined;
    const message = typeof detail === "object" ? detail?.message : typeof detail === "string" ? detail : undefined;
    const safeMessage = typeof message === "string" ? message.replaceAll(apiKey, "[redacted]") : undefined;
    const jobId = typeof detail?.job_id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(detail.job_id) ? detail.job_id : undefined;
    throw new ApiError(`Caelario API request failed (${response.status})${safeMessage ? `: ${safeMessage}` : ""}`, {
      error: typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code) ? code : "api_request_failed",
      status_code: response.status, retryable: Boolean(detail?.retryable),
      ...([401, 403].includes(response.status) ? { setup_url: SETUP_URL } : {}),
      outcome_unknown: false, ...(jobId ? { job_id: jobId } : {}), ...recovery,
    });
  }
  return payload;
}

function response(value) {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: { result: value },
  };
}

function withoutResult(job) {
  if (!job || typeof job !== "object") return job;
  const { result: _result, ...summary } = job;
  return summary;
}

function capabilityFor(catalog, platformName, operationName) {
  const definition = catalog.find((item) => item.platform === platformName.toLowerCase());
  const capability = definition?.operations?.find((item) => item.operation === operationName);
  if (!definition || !capability) throw new Error(`Unsupported operation: ${platformName}/${operationName}`);
  return { definition, capability };
}

function billing(capability) {
  if (capability.base_credits && !capability.credits_per_result) {
    return `${capability.base_credits} credits for a non-empty collection; valid empty results cost 0.`;
  }
  if (capability.results_per_credit > 1) {
    return `${capability.credits_per_result} credits per ${capability.results_per_credit} delivered results, rounded up.`;
  }
  return `${capability.credits_per_result} credit${capability.credits_per_result === 1 ? "" : "s"} per delivered result.`;
}

// Compact pages: one page of 25 Instagram posts was about 200,000 characters,
// mostly signed media links, empty fields and long nested lists.
const PAGE_CHAR_BUDGET = 40_000;
const LONG_TEXT_CHARS = 1_500;
const LIST_ITEMS_IN_ROW = 10;
const MEDIA_LINK_CHARS = 100;
const MEDIA_KEYS = new Set(["media_url", "thumbnail_url", "video_url", "display_url", "image_url", "cover_url", "profile_pic_url", "profile_image_url", "avatar_url", "audio_url", "download_url", "thumbnail", "image", "cover", "video", "preview_url", "media_urls", "image_urls"]);
const COMPACT_NOTE = "Compact view: empty fields are left out, media links and long text are shortened, lists inside a row keep their first 10 items, and a page stops at about 40,000 characters (pagination.next_offset continues). Call again with compact=false for full rows.";

const isEmpty = (value) => value == null || value === "" || (Array.isArray(value) && value.length === 0) || (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);
const sizeOf = (value) => JSON.stringify(value ?? null).length;
const shorten = (text, keep) => text.length <= keep ? text : `${text.slice(0, keep)}… (+${text.length - keep} chars)`;

function compactValue(value, key = "", depth = 0) {
  if (typeof value === "string") return MEDIA_KEYS.has(key) || (value.startsWith("http") && value.length > 300) ? shorten(value, MEDIA_LINK_CHARS) : shorten(value, LONG_TEXT_CHARS);
  if (Array.isArray(value)) {
    const items = value.slice(0, LIST_ITEMS_IN_ROW).map((item) => compactValue(item, key, depth + 1));
    if (value.length > LIST_ITEMS_IN_ROW) items.push(`… ${value.length - LIST_ITEMS_IN_ROW} more`);
    return items;
  }
  if (value && typeof value === "object") {
    if (depth > 6) return "…";
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (isEmpty(v)) continue;
      const item = compactValue(v, k, depth + 1);
      if (!isEmpty(item)) out[k] = item;
    }
    return out;
  }
  return value;
}

function pageRows(rows, offset, limit, budget) {
  const window = rows.slice(offset, offset + limit);
  const info = pageInfo(rows.length, offset, limit);
  if (!budget) return [window, info];
  const out = [];
  for (const row of window) {
    const item = compactValue(row);
    const cost = sizeOf(item);
    // Always return at least one row so paging can move forward.
    if (out.length && cost > budget.left) break;
    out.push(item);
    budget.left -= cost;
  }
  if (out.length < window.length) Object.assign(info, { returned: out.length, next_offset: offset + out.length, stopped_at_char_budget: true });
  return [out, info];
}

function pagedResult(job, offset, limit, textOffset, textLimit, compact = true) {
  const budget = compact ? { left: PAGE_CHAR_BUDGET } : null;
  let result = job.result;
  const pagination = {};
  if (Array.isArray(result)) {
    [result, pagination.result] = pageRows(result, offset, limit, budget);
  } else if (result && typeof result === "object") {
    const source = result;
    result = { ...source };
    const lists = Object.keys(source).filter((key) => Array.isArray(source[key]));
    for (const [key, value] of Object.entries(source)) {
      if (Array.isArray(value)) continue;
      if (typeof value === "string" && (textOffset || value.length > textLimit)) {
        pagination[key] = pageInfo(value.length, textOffset, textLimit);
        result[key] = value.slice(textOffset, textOffset + textLimit);
      } else if (compact) {
        result[key] = compactValue(value);
      }
      if (budget) budget.left -= sizeOf(result[key]);
    }
    for (const key of lists) [result[key], pagination[key]] = pageRows(source[key], offset, limit, budget);
    if (compact) for (const key of Object.keys(result)) if (isEmpty(result[key]) && !lists.includes(key)) delete result[key];
  }
  const extra = compact ? { compact: true, compact_note: COMPACT_NOTE } : {};
  return { ...extra, job_id: job.id, status: job.status, error: job.error ?? null, request_cursor: job.request_cursor ?? null, ready: job.status === "completed" && job.result != null, result_count: job.result_count, billed_credits: job.billed_credits, source_exhausted: Boolean(job.source_exhausted), next_cursor: job.next_cursor ?? null, notices: job.notices ?? [], result, pagination };
}

function pageInfo(total, offset, limit) {
  const returned = Math.max(0, Math.min(limit, total - offset));
  return { offset, limit, returned, total, next_offset: offset + returned < total ? offset + returned : null };
}

function requestBody(input) {
  return { platform: input.platform, operation: input.operation, target: input.target, limit: input.limit, include_posts: input.include_posts, cursor: input.cursor ?? null };
}

const extractionSchema = z.object({
  platform,
  operation,
  target: z.string().min(1).max(2_000),
  limit: z.number().int().min(1).max(25_000).default(12),
  include_posts: z.number().int().min(0).max(200).default(0),
  cursor: z.string().max(8_000).optional(),
  idempotency_key: z.string().min(1).max(128).optional(),
});

export function createServer() {
  const server = new McpServer(
    { name: "Caelario", version: VERSION },
    { instructions: "For first-time setup or a missing connection key, direct the user to https://app.caelario.com/connect to create an account and follow the browser setup. Never ask them to paste the key into chat. Use discover_platforms and get_operation_guide before unfamiliar or expensive work. Prefer extract_now for one bounded target. Use durable jobs or batches for larger work, then wait and page the result. For common research jobs (competitor reviews, creator vetting, hashtag and market trends, ad research, audience and post-engagement studies) call list_templates, preview one with plan_template (free; shows each step and its credit estimate), confirm with the user, then run_plan and read each job's result. Only a Caelario workspace API key is needed; never ask users for social-network credentials." },
  );
  const tool = (name, description, inputSchema, handler) => server.registerTool(name, { description, inputSchema }, async (input) => {
    try {
      return response(await handler(input));
    } catch (error) {
      const failure = { message: error.message, ...(error instanceof ApiError ? error.metadata : { error: "mcp_request_failed" }) };
      return { isError: true, content: [{ type: "text", text: JSON.stringify(failure) }] };
    }
  });

  tool("discover_platforms", "List every Caelario platform, operation, limit, and price.", z.object({}), () => api("GET", "/v1/platforms"));
  tool("get_operation_guide", "Explain and validate one operation before spending credits.", z.object({ platform, operation }), async (input) => {
    const catalog = await api("GET", "/v1/platforms");
    const { capability } = capabilityFor(catalog, input.platform, input.operation);
    return { platform: input.platform.toLowerCase(), operation: input.operation, capability, billing: billing(capability) };
  });
  tool("get_account", "Return workspace identity and extraction limits.", z.object({}), () => api("GET", "/v1/account"));
  tool("get_credit_usage", "Return available, reserved, promotional, purchased, and spent credits.", z.object({}), () => api("GET", "/v1/usage/current"));
  tool("estimate_credits", "Estimate the maximum reservation for one or many targets before starting work.", z.object({ platform, operation, limit: z.number().int().min(1).max(25_000).default(12), include_posts: z.number().int().min(0).max(200).default(0), target_count: z.number().int().min(1).max(100).default(1) }), async (input) => {
    const catalog = await api("GET", "/v1/platforms");
    const { definition, capability } = capabilityFor(catalog, input.platform, input.operation);
    if (capability.available === false) throw new ApiError(capability.unavailable_reason || "This operation is temporarily unavailable.", { error: "operation_unavailable", retryable: false });
    const single = new Set(["profile", "post", "video", "transcript", "adlibrary_ad", "adlibrary_ad_transcript", "profile_analytics", "playlist"]);
    const fixedCollection = input.platform.toLowerCase() === "instagram" && new Set(["highlights", "highlight_items", "stories"]).has(input.operation);
    const normalizedLimit = single.has(input.operation) ? 1 : fixedCollection ? capability.max_results : input.limit;
    if (normalizedLimit > capability.max_results) throw new Error(`limit exceeds the platform maximum of ${capability.max_results}`);
    if (input.include_posts && input.operation !== "profile") throw new Error("include_posts is supported only for profile requests");
    const posts = input.include_posts ? definition.operations.find((item) => item.operation === "posts") : null;
    if (input.include_posts > (posts?.max_results || 0)) throw new Error(`include_posts exceeds the platform maximum of ${posts?.max_results || 0}`);
    // Profile bundles use the backend's included_credit_rate. Standalone post
    // list grouping does not apply to posts embedded in a profile request.
    const included = input.include_posts * (posts?.credits_per_result || 0);
    const perTarget = capability.base_credits + Math.ceil(normalizedLimit * capability.credits_per_result / Math.max(1, capability.results_per_credit)) + Math.ceil(included);
    return { ...input, normalized_limit: normalizedLimit, maximum_reserved_credits_per_target: perTarget, maximum_reserved_credits_total: perTarget * input.target_count, settlement: "Actual billing uses delivered results and releases unused reservation." };
  });
  tool("extract_now", "Run one bounded target synchronously and return a model-safe result page.", extractionSchema.extend({ result_offset: z.number().int().min(0).default(0), result_limit: z.number().int().min(1).max(100).default(50), text_offset: z.number().int().min(0).default(0), text_limit: z.number().int().min(1).max(50_000).default(20_000), compact: z.boolean().default(true).describe("Default true: empty fields left out, media links and long text shortened, page capped at about 40,000 characters. false returns full rows.") }), async (input) => {
    const idempotencyKey = input.idempotency_key || randomUUID();
    const job = await api("POST", "/v1/extract", { body: requestBody(input), idempotencyKey });
    return { idempotency_key: idempotencyKey, ...pagedResult(job, input.result_offset, input.result_limit, input.text_offset, input.text_limit, input.compact) };
  });
  tool("create_extraction", "Create one durable extraction job for work that may continue in the background.", extractionSchema, async (input) => {
    const idempotencyKey = input.idempotency_key || randomUUID();
    return { idempotency_key: idempotencyKey, job: withoutResult(await api("POST", "/v1/jobs", { body: requestBody(input), idempotencyKey })) };
  });
  tool("list_extractions", "List recent durable extraction jobs without embedding their large results.", z.object({ limit: z.number().int().min(1).max(100).default(25) }), (input) => api("GET", "/v1/jobs", { params: input }));
  tool("get_extraction", "Get one job's progress, billing, and error metadata.", z.object({ job_id: id }), async ({ job_id }) => withoutResult(await api("GET", `/v1/jobs/${job_id}`)));
  tool("get_extraction_result", "Page through a completed job's structured result without flooding model context.", z.object({ job_id: id, offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(50), text_offset: z.number().int().min(0).default(0), text_limit: z.number().int().min(1).max(50_000).default(20_000), compact: z.boolean().default(true).describe("Default true: empty fields left out, media links and long text shortened, page capped at about 40,000 characters (follow pagination.next_offset). false returns full rows.") }), async (input) => pagedResult(await api("GET", `/v1/jobs/${input.job_id}`), input.offset, input.limit, input.text_offset, input.text_limit, input.compact));
  tool("wait_for_extraction", "Wait briefly for a durable job to become terminal without returning its large result.", z.object({ job_id: id, timeout_seconds: z.number().min(1).max(120).default(60), poll_interval_seconds: z.number().min(.5).max(10).default(2) }), async (input) => {
    const deadline = Date.now() + input.timeout_seconds * 1_000;
    while (true) {
      const job = await api("GET", `/v1/jobs/${input.job_id}`);
      if (TERMINAL.has(job.status)) return { timed_out: false, job: withoutResult(job) };
      if (Date.now() >= deadline) return { timed_out: true, job: withoutResult(job) };
      await new Promise((resolve) => setTimeout(resolve, input.poll_interval_seconds * 1_000));
    }
  });
  tool("cancel_extraction", "Cancel a queued job or request cancellation of a running job.", z.object({ job_id: id }), ({ job_id }) => api("POST", `/v1/jobs/${job_id}/cancel`));
  tool("create_batch", "Run one operation for up to 100 targets as an expandable durable batch.", z.object({ platform, operation, targets: z.array(z.string().min(1).max(2_000)).min(1).max(100), limit: z.number().int().min(1).max(25_000).default(12), include_posts: z.number().int().min(0).max(200).default(0), idempotency_key: z.string().min(1).max(128).optional() }), async ({ idempotency_key, ...input }) => {
    const idempotencyKey = idempotency_key || randomUUID();
    return { idempotency_key: idempotencyKey, batch: await api("POST", "/v1/batches", { body: input, idempotencyKey }) };
  });
  tool("list_batches", "List recent batches and optionally their child jobs.", z.object({ limit: z.number().int().min(1).max(100).default(25), include_jobs: z.boolean().default(false) }), (input) => api("GET", "/v1/batches", { params: input }));
  tool("get_batch", "Get aggregate status and child jobs for one batch.", z.object({ batch_id: id }), ({ batch_id }) => api("GET", `/v1/batches/${batch_id}`));
  tool("cancel_batch", "Cancel queued batch children and request cancellation of running children.", z.object({ batch_id: id }), ({ batch_id }) => api("POST", `/v1/batches/${batch_id}/cancel`));
  tool("list_schedules", "List active and paused extraction schedules.", z.object({ limit: z.number().int().min(1).max(100).default(50) }), (input) => api("GET", "/v1/schedules", { params: input }));
  tool("get_schedule", "Get one schedule and its recent run history.", z.object({ schedule_id: id }), ({ schedule_id }) => api("GET", `/v1/schedules/${schedule_id}`));
  const scheduleSchema = z.object({ name: z.string().min(1).max(120), platform, operation, targets: z.array(z.string().min(1).max(2_000)).min(1).max(100), frequency: z.enum(["once", "daily", "weekly", "monthly"]), timezone: z.string().min(1).max(100), starts_at: z.iso.datetime({ offset: true }), limit: z.number().int().min(1).max(25_000).default(12), include_posts: z.number().int().min(0).max(200).default(0) });
  tool("create_schedule", "Create a timezone-aware once, daily, weekly, or monthly extraction schedule.", scheduleSchema, (input) => api("POST", "/v1/schedules", { body: { ...input, overlap_policy: "skip" } }));
  tool("update_schedule", "Replace a schedule definition while preserving its run history.", scheduleSchema.extend({ schedule_id: id }), ({ schedule_id, ...input }) => api("PUT", `/v1/schedules/${schedule_id}`, { body: { ...input, overlap_policy: "skip" } }));
  tool("manage_schedule", "Pause, resume, run now, or delete an extraction schedule.", z.object({ schedule_id: id, action: z.enum(["pause", "resume", "run", "delete"]) }), ({ schedule_id, action }) => action === "delete" ? api("DELETE", `/v1/schedules/${schedule_id}`) : api("POST", `/v1/schedules/${schedule_id}/${action}`));
  tool("list_templates", "List ready-made research templates (competitor review, creator vetting, trends, ad research and more) with the inputs each one needs.", z.object({}), () => api("GET", "/v1/assistant/templates"));
  tool("plan_template", "Turn a template plus its inputs into a saved plan with every extraction step and its credit estimate. Nothing runs or is charged until run_plan.", z.object({ template_id: id, inputs: z.record(z.string(), z.string().max(2_000)).default({}) }), ({ template_id, inputs }) => api("POST", `/v1/assistant/templates/${template_id}/plans`, { body: { inputs } }));
  tool("get_plan", "Get a plan's steps, status, and the job ID started for each step.", z.object({ plan_id: id }), ({ plan_id }) => api("GET", `/v1/assistant/plans/${plan_id}`));
  tool("run_plan", "Start every step of a previewed plan as extraction jobs. Confirm the credit estimate with the user first; a plan runs only once.", z.object({ plan_id: id }), ({ plan_id }) => api("POST", `/v1/assistant/plans/${plan_id}/approve`));
  return server;
}

export async function runServer() {
  await serveStdio(createServer);
}
