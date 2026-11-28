// Exact, no-tools OMP authentication bridge. This module never reads credentials.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export default function bridge(pi) {
  const directory = path.dirname(fileURLToPath(import.meta.url));
  const request = JSON.parse(fs.readFileSync(path.join(directory, "request.json"), "utf8"));
  const marker = name => path.join(directory, name);
  const refuse = (reason, evidence = {}) => {
    fs.writeFileSync(marker("guard.json"), JSON.stringify({reason, ...evidence}), {mode: 0o600});
    process.exit(76);
  };
  const searchMode = fs.existsSync(marker("search-mode"));
  let requests = 0;
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const method = (init?.method ?? input?.method ?? "GET").toUpperCase();
    if (method !== "POST") return nativeFetch(input, init);
    // Never inspect headers/auth. Refuse alternate endpoints, unreserved calls,
    // native retries, hidden side requests and provider/model substitution.
    // Suppress optional startup POSTs locally. No startup data or credentials
    // are forwarded to arbitrary origins. Authentication that needs such a
    // request will fail honestly rather than widening egress permission.
    if (url.origin !== "https://api.deepseek.com" && !fs.existsSync(marker("armed"))) {
      return new Response("Unapproved startup POST blocked.", {status: 403});
    }
    if (url.origin !== "https://api.deepseek.com") refuse("unexpected_post_origin", {
      loopback: ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname),
      auth_path: /auth|credential|broker|token/i.test(url.pathname),
      completion_path: /chat\/completions|responses/i.test(url.pathname),
      before_ready: !fs.existsSync(marker("ready")),
    });
    if (!["/chat/completions", "/v1/chat/completions"].includes(url.pathname)) refuse("unexpected_post_path");
    if (!fs.existsSync(marker("armed"))) refuse("unreserved_request");
    if (++requests !== 1) refuse("second_request");
    const body = JSON.parse(init.body);
    if (body.model !== "deepseek-flash") refuse("unexpected_payload_model");
    fs.writeFileSync(marker("dispatched"), "1", {mode: 0o600});
    if (!searchMode) return nativeFetch(input, {...init, body: JSON.stringify(request)});
    // Reuse native authentication opaquely. This sends no completion/model call.
    // Never follow redirects with the native authorization header.
    const response = await nativeFetch("https://api.deepseek.com/v1/tools/search", {
      ...init, redirect: "error", body: JSON.stringify(request),
    });
    const reader = response.body?.getReader();
    const chunks = [];
    let size = 0;
    if (reader) {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 200000) {
          await reader.cancel();
          refuse("search_response_limit");
        }
        chunks.push(value);
      }
    }
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { data = null; }
    // Omit raw errors and all snippets/summaries at the bridge boundary.
    const results = data?.results;
    const candidates = Array.isArray(results) && results.length <= request.count
      ? results.map(item => ({url: item?.url, title: item?.title})) : null;
    const result = {
      search_status: response.status,
      search: response.ok ? candidates : null,
    };
    fs.writeFileSync(marker("response.tmp"), JSON.stringify(result), {mode: 0o600});
    fs.renameSync(marker("response.tmp"), marker("response.json"));
    return new Response("Search completed; native model dispatch suppressed.", {status: 400});
  };
  pi.on("before_provider_request", (_event, ctx) => {
    if (ctx.model?.provider !== "deepseek" || ctx.model?.id !== "deepseek-flash") {
      refuse("unexpected_context_model");
    }
    return searchMode ? undefined : request;
  });
  pi.on("session_start", async () => {
    await pi.setActiveTools([]);
    if (pi.getActiveTools().length !== 0) refuse("unexpected_active_tools");
    fs.writeFileSync(marker("ready"), "1", {mode: 0o600});
  });
  pi.on("message_end", event => {
    const message = event.message;
    if (message.role !== "assistant") return;
    if (searchMode && fs.existsSync(marker("response.json"))) return;
    const result = {
      provider: message.provider,
      model: message.model,
      stop_reason: message.stopReason,
      content: message.content.filter(block => block.type === "text").map(block => block.text).join(""),
      usage: message.usage,
      error: message.errorMessage ?? "",
    };
    fs.writeFileSync(marker("response.tmp"), JSON.stringify(result), {mode: 0o600});
    fs.renameSync(marker("response.tmp"), marker("response.json"));
  });
}
