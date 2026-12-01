import { randomUUID } from "node:crypto";
import process from "node:process";
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import { SETUP_URL } from "./onboarding.js";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const operation = z.string().min(1).max(64).describe("Operation name from discover_platforms for the chosen platform, such as profile, posts, comments, followers, hashtag, search or adlibrary_search. Example: posts");
const platform = z.string().min(1).max(32).describe("Platform name from discover_platforms: instagram, tiktok, youtube, x or facebook. Example: instagram");
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const jobId = id.describe("Job id: job.id from create_extraction, job_id from extract_now, or an id listed by list_extractions, get_batch, get_schedule or get_plan.");
const batchId = id.describe("Batch id returned by create_batch or listed by list_batches.");
const scheduleId = id.describe("Schedule id returned by create_schedule or listed by list_schedules.");
const planId = id.describe("Plan id returned as id by plan_template.");
const target = z.string().min(1).max(2_000).describe("What to collect from; the format depends on the operation: a username without @, a post or video URL, an ID, a hashtag without #, a search query or a country code. Example: nike");
const targets = z.array(z.string().min(1).max(2_000)).min(1).max(100).describe("Targets to run the operation for, 1-100, each in the same format as target and up to 255 characters; duplicates (ignoring case) are rejected. Example: [\"nike\", \"adidas\"]");
const limit = z.number().int().min(1).max(25_000).default(12).describe("Maximum results to collect per target, from 1 up to the operation's max_results in discover_platforms. Default 12. Single-item operations (profile, post, video, transcript, playlist, adlibrary_ad, adlibrary_ad_transcript, profile_analytics) always count as 1; Instagram highlights, highlight_items and stories ignore limit. Example: 50");
const includePosts = z.number().int().min(0).max(200).default(0).describe("Only for operation profile: also return this many recent posts, 0 up to the posts operation's max_results (200 at most; 50 at most in extract_now), billed at the posts rate. Default 0. Example: 12");
const idempotencyKey = z.string().min(1).max(128).optional().describe("Optional retry key, 1-128 characters. Repeating the call with the same key and identical arguments returns the original request instead of starting and charging a new one. Reusing a key with different arguments is rejected. Leave it out to get a generated key back as idempotency_key. Example: nike-posts-2026-12-01");
const textOffset = z.number().int().min(0).default(0).describe("Character to start from in long text fields such as transcripts. Default 0. Use that field's pagination next_offset to read on.");
const textLimit = z.number().int().min(1).max(50_000).default(20_000).describe("Characters of each long text field to return, 1-50,000. Default 20,000.");
const listLimit = (fallback, things) => z.number().int().min(1).max(100).default(fallback).describe(`Number of ${things} to return, newest first, 1-100. Default ${fallback}.`);

// Shown when a tool that needs an account runs without a key (for example in a browser playground).
export const KEY_REQUIRED_MESSAGE = `Add your Caelario key to use this tool. Get one free at ${SETUP_URL} (choose Another app), then set it as CAELARIO_API_KEY in this app's MCP server settings. Browsing platforms, prices and templates works without a key.`;

function apiConfiguration() {
  const apiKey = (process.env.CAELARIO_API_KEY || "").trim();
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

// open: the endpoint is public, so it runs without a key (discovery, prices and templates).
async function api(method, path, { body, params, idempotencyKey, open = false } = {}) {
  const { apiKey, baseUrl } = apiConfiguration();
  if (!apiKey && !open) throw new ApiError(KEY_REQUIRED_MESSAGE, { error: "key_required", setup_url: SETUP_URL, retryable: false });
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
        ...(apiKey ? { "X-API-Key": apiKey } : {}),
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
    const safeMessage = typeof message === "string" ? (apiKey ? message.replaceAll(apiKey, "[redacted]") : message) : undefined;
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
  target,
  limit,
  include_posts: includePosts,
  cursor: z.string().max(8_000).optional().describe("Only for Instagram followers and following: the next_cursor from an earlier result, to continue where that run stopped. Leave it out to start from the beginning."),
  idempotency_key: idempotencyKey,
});
const compactParam = (extra) => z.boolean().default(true).describe(`Default true: empty fields left out, media links and long text shortened, page capped at about 40,000 characters${extra}. false returns full rows.`);

// Shared wording, kept in step with src/social_api/mcp/server.py.
const PER_RESULT = "Uses credits for delivered results at the rate get_operation_guide shows (per result, or a flat amount for a few collections); credits are held at the start and the unused part is released, and failed, cancelled or empty runs are free.";

// Every tool carries a title and an explicit read/write hint. "write" creates work
// or spends credits; "destructive" stops, changes or deletes existing jobs or schedules.
export const TOOL_ANNOTATIONS = {
  discover_platforms: ["Discover platforms", "read"],
  get_operation_guide: ["Get operation guide", "read"],
  get_account: ["Get account", "read"],
  get_credit_usage: ["Get credit usage", "read"],
  estimate_credits: ["Estimate credits", "read"],
  create_extraction: ["Create extraction", "write"],
  extract_now: ["Extract now", "write"],
  list_extractions: ["List extractions", "read"],
  get_extraction: ["Get extraction", "read"],
  get_extraction_result: ["Get extraction result", "read"],
  wait_for_extraction: ["Wait for extraction", "read"],
  cancel_extraction: ["Cancel extraction", "destructive"],
  create_batch: ["Create batch", "write"],
  list_batches: ["List batches", "read"],
  get_batch: ["Get batch", "read"],
  cancel_batch: ["Cancel batch", "destructive"],
  list_schedules: ["List schedules", "read"],
  get_schedule: ["Get schedule", "read"],
  create_schedule: ["Create schedule", "write"],
  update_schedule: ["Update schedule", "destructive"],
  manage_schedule: ["Pause, resume, run or delete schedule", "destructive"],
  list_templates: ["List research templates", "read"],
  plan_template: ["Preview research template", "write"],
  get_plan: ["Get research plan", "read"],
  run_plan: ["Run research plan", "write"],
};

function annotationsFor(name) {
  const entry = TOOL_ANNOTATIONS[name];
  if (!entry) throw new Error(`Missing annotations for tool ${name}`);
  const [title, kind] = entry;
  const readOnly = kind === "read";
  return { title, annotations: { title, readOnlyHint: readOnly, destructiveHint: !readOnly && kind === "destructive", idempotentHint: readOnly, openWorldHint: !readOnly } };
}

export function createServer() {
  const server = new McpServer(
    { name: "Caelario", version: VERSION },
    { instructions: "discover_platforms, get_operation_guide, estimate_credits and list_templates work without a key. For other tools without a connection key, direct the user to https://app.caelario.com/connect to create an account and get one. Never ask them to paste the key into chat. Use discover_platforms and get_operation_guide before unfamiliar or expensive work. Prefer extract_now for one bounded target. Use durable jobs or batches for larger work, then wait and page the result. For common research jobs (competitor reviews, creator vetting, hashtag and market trends, ad research, audience and post-engagement studies) call list_templates, preview one with plan_template (free; shows each step and its credit estimate), confirm with the user, then run_plan and read each job's result. Only a Caelario workspace API key is needed; never ask users for social-network credentials." },
  );
  const tool = (name, description, inputSchema, handler) => server.registerTool(name, { ...annotationsFor(name), description, inputSchema }, async (input) => {
    try {
      return response(await handler(input));
    } catch (error) {
      const failure = { message: error.message, ...(error instanceof ApiError ? error.metadata : { error: "mcp_request_failed" }) };
      return { isError: true, content: [{ type: "text", text: JSON.stringify(failure) }] };
    }
  });

  tool("discover_platforms", "List every platform Caelario covers (instagram, tiktok, youtube, x, facebook, including the Meta and TikTok ad libraries) with each operation's max_results, credit rate and availability. Free and read-only. Call it first to get the platform and operation names the other tools take, then get_operation_guide for one operation. Returns a list of platforms, each with an operations array (operation, max_results, credits_per_result, results_per_credit, base_credits, available).", z.object({}), () => api("GET", "/v1/platforms", { open: true }));
  tool("get_operation_guide", "Check one operation before running it: its max_results, availability and a plain sentence on how it is billed. Free and read-only. Use it after discover_platforms and before extract_now, create_extraction, create_batch or create_schedule, especially for large or unfamiliar work. Returns platform, operation, capability and billing; fails if the platform does not offer the operation.", z.object({ platform, operation }), async (input) => {
    const catalog = await api("GET", "/v1/platforms", { open: true });
    const { capability } = capabilityFor(catalog, input.platform, input.operation);
    return { platform: input.platform.toLowerCase(), operation: input.operation, capability, billing: billing(capability) };
  });
  tool("get_account", "Return the workspace this connection belongs to and its limits: monthly quota, requests per minute, largest result limit and most active jobs at once. Free and read-only. Use it to confirm the connection works; use get_credit_usage for the credit balance.", z.object({}), () => api("GET", "/v1/account"));
  tool("get_credit_usage", "Return the workspace's credits for the current period: remaining, reserved by running jobs, used, purchased and promotional (with expiry dates), plus lifetime totals. Free and read-only. Check it before large work; use estimate_credits to price one request.", z.object({}), () => api("GET", "/v1/usage/current"));
  tool("estimate_credits", "Work out the most credits a request can hold before you start it, using the live price list. Free and read-only; nothing runs. Use it before create_extraction, create_batch or create_schedule with large limits or many targets. Returns normalized_limit, maximum_reserved_credits_per_target and maximum_reserved_credits_total; actual billing counts only delivered results and releases the rest.", z.object({ platform, operation, limit, include_posts: includePosts, target_count: z.number().int().min(1).max(100).default(1).describe("How many targets the same request will cover, 1-100, as in create_batch or create_schedule. Default 1. Example: 20") }), async (input) => {
    const catalog = await api("GET", "/v1/platforms", { open: true });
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
  tool("extract_now", `Run one operation on one target and return the first page of results in the same call. ${PER_RESULT} Best for a single profile, post or short list (limit and include_posts up to 50); use create_extraction for larger or slower work and create_batch for many targets. Returns idempotency_key, job_id, status, result_count, billed_credits, notices, next_cursor, result and pagination; read more rows with get_extraction_result(job_id, offset=pagination next_offset). Safe to retry with the same idempotency_key.`, extractionSchema.extend({ result_offset: z.number().int().min(0).default(0).describe("Row to start from in each result list. Default 0; page later with get_extraction_result."), result_limit: z.number().int().min(1).max(100).default(50).describe("Rows per result list in this response, 1-100. Default 50."), text_offset: textOffset, text_limit: textLimit, compact: compactParam("") }), async (input) => {
    const idempotencyKey = input.idempotency_key || randomUUID();
    const job = await api("POST", "/v1/extract", { body: requestBody(input), idempotencyKey });
    return { idempotency_key: idempotencyKey, ...pagedResult(job, input.result_offset, input.result_limit, input.text_offset, input.text_limit, input.compact) };
  });
  tool("create_extraction", `Start one extraction job that runs in the background and return its job record right away, without results. ${PER_RESULT} Use it for one target when the limit is above 50 or the work may take a while; use extract_now for small immediate answers and create_batch for many targets. Next call wait_for_extraction with job.id, then get_extraction_result. Safe to retry with the same idempotency_key.`, extractionSchema, async (input) => {
    const idempotencyKey = input.idempotency_key || randomUUID();
    return { idempotency_key: idempotencyKey, job: withoutResult(await api("POST", "/v1/jobs", { body: requestBody(input), idempotencyKey })) };
  });
  tool("list_extractions", "List the workspace's recent extraction jobs, newest first, with status, target, result_count and billed_credits but without result rows. Free and read-only. Use it to find a job id you no longer have, then call get_extraction or get_extraction_result.", z.object({ limit: listLimit(25, "jobs") }), (input) => api("GET", "/v1/jobs", { params: input }));
  tool("get_extraction", "Get one job's status (queued, running, completed, failed or cancelled), progress, result_count, billed_credits, notices and error, without result rows. Free and read-only. Use it for a quick check; use wait_for_extraction to wait for the end and get_extraction_result to read the data.", z.object({ job_id: jobId }), async ({ job_id }) => withoutResult(await api("GET", `/v1/jobs/${job_id}`)));
  tool("get_extraction_result", "Read a finished job's results one page at a time. Free and read-only; reading results again costs nothing. Returns ready, status, result_count, billed_credits, notices, next_cursor, result and pagination: each list has offset, returned, total and next_offset, so call again with offset=next_offset until it is null. A job that has not finished returns ready=false; wait with wait_for_extraction first.", z.object({ job_id: jobId, offset: z.number().int().min(0).default(0).describe("Row to start from in each result list. Default 0. Use the previous page's pagination next_offset."), limit: z.number().int().min(1).max(100).default(50).describe("Rows per result list on this page, 1-100. Default 50; compact pages can return fewer and set stopped_at_char_budget."), text_offset: textOffset, text_limit: textLimit, compact: compactParam(" (follow pagination.next_offset)") }), async (input) => pagedResult(await api("GET", `/v1/jobs/${input.job_id}`), input.offset, input.limit, input.text_offset, input.text_limit, input.compact));
  tool("wait_for_extraction", "Wait until one job finishes (completed, failed or cancelled) or the timeout passes, then return its status without result rows. Free and read-only. Use it after create_extraction, or for a job id from get_batch or get_plan. Returns timed_out and job; if timed_out is true, call it again. Then read the data with get_extraction_result.", z.object({ job_id: jobId, timeout_seconds: z.number().min(1).max(120).default(60).describe("Longest time to wait, in seconds, up to 120. Default 60."), poll_interval_seconds: z.number().min(.5).max(10).default(2).describe("Seconds between status checks, 0.5-10. Default 2.") }), async (input) => {
    const deadline = Date.now() + input.timeout_seconds * 1_000;
    while (true) {
      const job = await api("GET", `/v1/jobs/${input.job_id}`);
      if (TERMINAL.has(job.status)) return { timed_out: false, job: withoutResult(job) };
      if (Date.now() >= deadline) return { timed_out: true, job: withoutResult(job) };
      await new Promise((resolve) => setTimeout(resolve, input.poll_interval_seconds * 1_000));
    }
  });
  tool("cancel_extraction", "Cancel one job. A queued job stops at once; a running job stops after its current step. Credits held for a cancelled job are released. A cancelled job keeps no results and costs nothing. Safe to repeat; a job that already finished is left as it is. Returns the job record with its new status.", z.object({ job_id: jobId }), ({ job_id }) => api("POST", `/v1/jobs/${job_id}/cancel`));
  tool("create_batch", `Run one operation for up to 100 targets at once as a background batch with one job per target, and return the batch right away. ${PER_RESULT} Use it instead of repeated extract_now or create_extraction calls when you have a list; for large lists run estimate_credits with target_count first. Returns idempotency_key and the batch (id, status, per-status counts, reserved_credits, billed_credits); follow with get_batch, then read each job with get_extraction_result. Safe to retry with the same idempotency_key.`, z.object({ platform, operation, targets, limit, include_posts: includePosts, idempotency_key: idempotencyKey }), async ({ idempotency_key, ...input }) => {
    const idempotencyKey = idempotency_key || randomUUID();
    return { idempotency_key: idempotencyKey, batch: await api("POST", "/v1/batches", { body: input, idempotencyKey }) };
  });
  tool("list_batches", "List the workspace's recent batches, newest first, with status, per-status job counts and billed_credits. Free and read-only. Set include_jobs=true to add each batch's jobs; use get_batch for one batch.", z.object({ limit: listLimit(25, "batches"), include_jobs: z.boolean().default(false).describe("true adds each batch's jobs to the response. Default false.") }), (input) => api("GET", "/v1/batches", { params: input }));
  tool("get_batch", "Get one batch's overall status, per-status job counts, reserved and billed credits, and its jobs (id, target, status, result_count). Free and read-only. Poll it after create_batch, then read each finished job with get_extraction_result.", z.object({ batch_id: batchId }), ({ batch_id }) => api("GET", `/v1/batches/${batch_id}`));
  tool("cancel_batch", "Cancel every unfinished job in a batch: queued jobs stop at once and running jobs stop after their current step. Credits held for cancelled jobs are released and cancelled jobs keep no results and cost nothing; finished jobs keep their results and charges. Safe to repeat. Returns the updated batch.", z.object({ batch_id: batchId }), ({ batch_id }) => api("POST", `/v1/batches/${batch_id}/cancel`));
  tool("list_schedules", "List the workspace's schedules that are not deleted (active, paused or completed), newest first, with targets, frequency, status and next_run_at. Free and read-only. Use get_schedule for one schedule's run history.", z.object({ limit: listLimit(50, "schedules") }), (input) => api("GET", "/v1/schedules", { params: input }));
  tool("get_schedule", "Get one schedule's settings and its recent runs, each with status and the job_id or batch_id it started. Free and read-only. Read a run's data with get_extraction_result or get_batch.", z.object({ schedule_id: scheduleId }), ({ schedule_id }) => api("GET", `/v1/schedules/${schedule_id}`));
  const scheduleSchema = z.object({ name: z.string().min(1).max(120).describe("Schedule name shown in lists, 1-120 characters. Example: Nike weekly posts"), platform, operation, targets, frequency: z.enum(["once", "daily", "weekly", "monthly"]).describe("How often to run: once, daily, weekly or monthly."), timezone: z.string().min(1).max(100).describe("IANA timezone the schedule follows, so runs keep the same local time. Example: America/New_York"), starts_at: z.iso.datetime({ offset: true }).describe("First run time in ISO 8601 with a UTC offset or Z. Example: 2026-12-02T09:00:00Z"), limit, include_posts: includePosts });
  tool("create_schedule", `Create a schedule that runs one operation for up to 100 targets once, daily, weekly or monthly in a chosen timezone, to track changes over time. Creating it is free; each run starts jobs billed like create_batch, with credits for each delivered result and nothing for failed or empty runs. If a run is still going when the next is due, the next one is skipped. Each call creates a new schedule. Returns the schedule with its id and next_run_at; change it with update_schedule or manage_schedule.`, scheduleSchema, (input) => api("POST", "/v1/schedules", { body: { ...input, overlap_policy: "skip" } }));
  tool("update_schedule", "Replace every setting of an existing schedule; send all fields, not only the changed ones. Its run history is kept and a paused schedule stays paused. Free; later runs use credits as in create_schedule. Returns the updated schedule.", scheduleSchema.extend({ schedule_id: scheduleId }), ({ schedule_id, ...input }) => api("PUT", `/v1/schedules/${schedule_id}`, { body: { ...input, overlap_policy: "skip" } }));
  tool("manage_schedule", "Pause, resume, run now or delete one schedule. pause and resume are free; resume fails for a once schedule that already ran. run starts one run now (skipped if the previous run is still going) and uses credits like a scheduled run; delete stops all future runs and removes the schedule from lists, while past jobs and results stay. Returns the updated schedule; delete returns nothing.", z.object({ schedule_id: scheduleId, action: z.enum(["pause", "resume", "run", "delete"]).describe("pause stops future runs, resume restarts them (fails for a once schedule that already ran), run starts one run now (skipped if the previous run is still going), delete removes the schedule.") }), ({ schedule_id, action }) => action === "delete" ? api("DELETE", `/v1/schedules/${schedule_id}`) : api("POST", `/v1/schedules/${schedule_id}/${action}`));
  tool("list_templates", "List ready-made research templates (competitor review, creator vetting, hashtag and market trends, ad research, audience and post-engagement studies) with each one's id, inputs, steps and flat price in credits. Free and read-only. Use it for common research jobs instead of planning single extractions by hand, then preview one with plan_template using its id and input keys. basic_steps is what run_plan performs; deep_steps are extra context for a full report.", z.object({}), () => ((process.env.CAELARIO_API_KEY || "").trim() ? api("GET", "/v1/assistant/templates") : api("GET", "/v1/public/templates", { open: true })));
  tool("plan_template", "Preview a template for given inputs: saves a plan listing its steps and the template's flat price in credits (estimated_credits). Free; nothing runs or is charged until run_plan, and each call saves a new plan. Follow-up steps pick their targets from earlier results. Steps marked deep=true are extra context for a full report and are not run by run_plan. Show the user the steps and price, then pass the returned id to run_plan.", z.object({ template_id: id.describe("Template id from list_templates. Example: instagram-competitor"), inputs: z.record(z.string(), z.string().max(2_000)).default({}).describe("Template inputs as an object of input key to value. Every input key list_templates shows for the template is required. Example: {\"handle\": \"nike\"}") }), ({ template_id, inputs }) => api("POST", `/v1/assistant/templates/${template_id}/plans`, { body: { inputs } }));
  tool("get_plan", "Get a plan's status, its steps and the job id started for each step, with each step's status, result_count and billed_credits. Free and read-only. After run_plan, poll it until every step has finished (some follow-up steps start later), then read each job with get_extraction_result. For a template plan the charge is in recipe (price, settled once finished, returned); per-step billed_credits stays 0.", z.object({ plan_id: planId }), ({ plan_id }) => api("GET", `/v1/assistant/plans/${plan_id}`));
  tool("run_plan", "Start a plan made by plan_template as extraction jobs. Uses credits: the template's flat price, less when results are thin and nothing when they are empty. Confirm the price with the user first. A plan that has started cannot run again (a second call returns plan_not_approvable); if it fails for lack of credits nothing is charged and it can be run again after topping up. Returns the plan with the job ids started; follow-up steps start as results come in, so poll get_plan.", z.object({ plan_id: planId }), ({ plan_id }) => api("POST", `/v1/assistant/plans/${plan_id}/approve`));
  return server;
}

export async function runServer() {
  await serveStdio(createServer);
}
