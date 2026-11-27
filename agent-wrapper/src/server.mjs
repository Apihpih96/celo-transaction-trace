import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { analyzeReceipt } from "./receipt.mjs";
import { createWrapperX402DemoGate } from "./x402-demo-gate.mjs";
import { getTestnetStatus, verifyTestnetBadge } from "./concordium.mjs";

const MAX_BODY_BYTES = 256 * 1024;
const CELO_MAINNET_RPCS = ["https://forno.celo.org", "https://1rpc.io/celo", "https://rpc.ankr.com/celo"];
const concordiumAgentCard = readFileSync(new URL("./concordium-agent-card.json", import.meta.url), "utf8");
const registrationSchema = readFileSync(new URL("./registration-schema.b64", import.meta.url), "utf8").trim();
const registrationHelperHtml = readFileSync(new URL("./registration-helper.html", import.meta.url), "utf8");
const registrationHelperJs = readFileSync(new URL("./registration-helper.js", import.meta.url), "utf8");
const registrationPayloadModule = readFileSync(new URL("./registration-payload.mjs", import.meta.url), "utf8");
const verifiedReceiptDemoHtml = readFileSync(new URL("./verified-receipt-demo.html", import.meta.url), "utf8");
const verifiedReceiptDemoJs = readFileSync(new URL("./verified-receipt-demo.js", import.meta.url), "utf8");

function publicOrigin(req) {
  const configured = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL;
  if (configured) {
    const url = new URL(configured);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("PUBLIC_BASE_URL must use HTTP or HTTPS.");
    return url.origin;
  }
  const forwardedProto = req.headers["x-forwarded-proto"]?.split(",")[0]?.trim();
  const protocol = forwardedProto === "https" || req.socket.encrypted ? "https" : "http";
  return `${protocol}://${req.headers.host || "127.0.0.1"}`;
}

function json(res, status, value, extraHeaders = {}) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  // Only x402 protocol headers may cross this boundary; never forward arbitrary SDK headers.
  for (const [name, headerValue] of Object.entries(extraHeaders ?? {})) {
    const lower = name.toLowerCase();
    if ((lower === "payment-required" || lower === "payment-response") && typeof headerValue === "string") {
      headers[lower] = headerValue;
    }
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(value));
}

const REQUIRED_BADGE_CHECKS = [
  "on_chain_agent_found",
  "status_active",
  "has_agent_uri",
  "card_fetched",
  "hash_matches_on_chain",
  "badge_present",
  "badge_well_formed",
  "token_address_matches",
  "owner_matches",
  "contracts_match",
  "verify_present",
  "extension_conformant",
  "verification_present",
  "verify_url_matches",
];

function passesTestnetBadgeGate(verification, requestedTokenAddress) {
  return verification?.network === "testnet"
    && verification?.token_address === requestedTokenAddress
    && verification?.badge_valid === true
    && verification?.on_chain?.status === "Active"
    && typeof verification?.card_sha256 === "string"
    && verification?.on_chain?.metadata_hash_hex === verification.card_sha256
    && REQUIRED_BADGE_CHECKS.every((name) => verification?.checks?.[name] === true);
}

async function readJson(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) throw Object.assign(new Error("Request body exceeds 256 KiB."), { statusCode: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("Request body must be valid JSON."), { statusCode: 400 }); }
}

async function celoRpcRequest(endpoint, method, params, fetchImpl) {
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("Celo RPC request failed.");
  const raw = await response.text();
  if (raw.length > 1_000_000) throw new Error("Celo RPC response was too large.");
  try { return JSON.parse(raw); }
  catch { throw new Error("Celo RPC returned unreadable data."); }
}

async function fetchCeloReceipt(transactionHash, fetchImpl) {
  let sawCeloNetwork = false;
  let sawMissingReceipt = false;
  for (const endpoint of CELO_MAINNET_RPCS) {
    try {
      const chain = await celoRpcRequest(endpoint, "eth_chainId", [], fetchImpl);
      if (chain?.error || typeof chain?.result !== "string" || chain.result.toLowerCase() !== "0xa4ec") continue;
      sawCeloNetwork = true;
      const payload = await celoRpcRequest(endpoint, "eth_getTransactionReceipt", [transactionHash], fetchImpl);
      if (payload?.error) continue;
      if (payload?.result == null) {
        sawMissingReceipt = true;
        continue;
      }
      if (typeof payload.result.transactionHash !== "string"
          || payload.result.transactionHash.toLowerCase() !== transactionHash.toLowerCase()) continue;
      return { receipt: payload.result, rpc: endpoint };
    } catch {
      // A fixed public RPC may be rate-limited or unavailable; try the next fixed Celo endpoint.
    }
  }
  if (sawCeloNetwork && sawMissingReceipt) {
    throw Object.assign(new Error("The public Celo Mainnet RPCs did not return a receipt for that transaction."), { statusCode: 404 });
  }
  throw Object.assign(new Error("Could not retrieve a matching receipt from the public Celo Mainnet RPCs."), { statusCode: 502 });
}

export function createAgentServer({ fetchImpl = fetch, x402DemoEnabled = process.env.CONCORDIUM_X402_DEMO_ENABLED === "true" } = {}) {
  const x402DemoGatePromise = x402DemoEnabled ? createWrapperX402DemoGate({ analyze: analyzeReceipt }) : null;
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    try {
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(302, { location: "/verified-receipt-demo", "cache-control": "no-store" });
        return res.end();
      }
      if (req.method === "GET" && url.pathname === "/healthz") {
        return json(res, 200, { ok: true, service: "Celo Transaction Trace agent wrapper", mode: "read-only" });
      }
      if (req.method === "GET" && url.pathname === "/agent-card.json") {
        const origin = publicOrigin(req);
        return json(res, 200, {
          type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
          name: "Celo Transaction Trace Agent Wrapper (prototype)",
          description: "A read-only prototype service that analyzes supplied transaction receipt JSON and checks Concordium testnet registry badges. This prototype is not registered on Concordium.",
          services: [
            { name: "receipt-analysis", endpoint: `${origin}/api/analyze-receipt`, description: "POST supplied receipt JSON for offline parsing; no receipt lookup or signing." },
            { name: "concordium-testnet-status", endpoint: `${origin}/api/concordium/testnet`, network: "ccd:testnet", description: "Read testnet registry contract and node/indexer status from Concordium's hosted MCP." },
            { name: "concordium-testnet-badge-check", endpoint: `${origin}/api/concordium/badges/{token_address}`, network: "ccd:testnet", description: "Read-only verification of a supplied Concordium testnet agent badge." },
          ],
          x402Support: false,
          active: true,
          registrations: [],
        });
      }
      if (req.method === "GET" && url.pathname === "/concordium-agent-card.json") {
        res.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        return res.end(concordiumAgentCard);
      }
      if (req.method === "GET" && url.pathname === "/verified-receipt-demo") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "x-frame-options": "DENY",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        });
        return res.end(verifiedReceiptDemoHtml);
      }
      if (req.method === "GET" && url.pathname === "/verified-receipt-demo.js") {
        res.writeHead(200, {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        });
        return res.end(verifiedReceiptDemoJs);
      }
      if (req.method === "GET" && url.pathname === "/registration-helper") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "x-frame-options": "DENY",
        });
        return res.end(registrationHelperHtml);
      }
      if (req.method === "GET" && url.pathname === "/registration-helper.js") {
        res.writeHead(200, {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        });
        return res.end(registrationHelperJs);
      }
      if (req.method === "GET" && url.pathname === "/registration-payload.mjs") {
        res.writeHead(200, {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        });
        return res.end(registrationPayloadModule);
      }
      if (req.method === "GET" && url.pathname === "/api/concordium/registry-schema") {
        res.writeHead(200, {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        });
        return res.end(registrationSchema);
      }
      if (req.method === "GET" && url.pathname === "/api/x402/demo-status") {
        return json(res, 200, {
          enabled: Boolean(x402DemoGatePromise),
          mode: "local synthetic simulation only",
          settlementEnabled: false,
          note: x402DemoGatePromise
            ? "Enabled explicitly for local demonstration; synthetic test fixture only, never a payment."
            : "Disabled by default. Set CONCORDIUM_X402_DEMO_ENABLED=true only for the local synthetic demonstration.",
        });
      }
      if (req.method === "POST" && url.pathname === "/api/x402/demo-protected-analysis") {
        if (!x402DemoGatePromise) return json(res, 404, { error: "The x402 demo gate is disabled by default." });
        const body = await readJson(req);
        const receipt = body && typeof body === "object" && !Array.isArray(body) && "receipt" in body ? body.receipt : body;
        if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) || !Array.isArray(receipt.logs)) {
          return json(res, 400, { error: "Provide a receipt object with a logs array." });
        }
        const gate = await x402DemoGatePromise;
        const result = await gate.handle({
          method: req.method,
          path: gate.path,
          headers: req.headers,
          body: { receipt },
        });
        return json(res, result.status, result.body, result.headers);
      }
      if (req.method === "POST" && url.pathname === "/api/x402/demo-run") {
        if (!x402DemoGatePromise) return json(res, 404, { error: "The x402 demo gate is disabled by default." });
        const body = await readJson(req);
        const receipt = body && typeof body === "object" && !Array.isArray(body) && "receipt" in body ? body.receipt : body;
        if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) || !Array.isArray(receipt.logs)) {
          return json(res, 400, { error: "Provide a receipt object with a logs array." });
        }
        const gate = await x402DemoGatePromise;
        const challenge = await gate.handle({ method: "POST", body: { receipt } });
        const simulated = await gate.handle({
          method: "POST",
          headers: { "PAYMENT-SIGNATURE": gate.syntheticPaymentHeader },
          body: { receipt },
        });
        return json(res, 200, {
          mode: "SIMULATION ONLY — NOT PAID",
          challenge: { status: challenge.status, terms: gate.terms, simulationOnly: true },
          result: simulated.body,
          noLiveTransaction: true,
        });
      }
      if (req.method === "POST" && url.pathname === "/api/celo/receipt") {
        const body = await readJson(req);
        if (!body || typeof body !== "object" || Array.isArray(body)
            || typeof body.transaction_hash !== "string"
            || !/^0x[0-9a-fA-F]{64}$/.test(body.transaction_hash)) {
          return json(res, 400, { error: "Provide a valid 0x-prefixed 32-byte Celo transaction hash." });
        }
        const result = await fetchCeloReceipt(body.transaction_hash, fetchImpl);
        return json(res, 200, { network: "celo-mainnet", rpc: result.rpc, receipt: result.receipt });
      }
      if (req.method === "POST" && url.pathname === "/api/analyze-receipt") {
        const body = await readJson(req);
        const receipt = body && typeof body === "object" && !Array.isArray(body) && "receipt" in body ? body.receipt : body;
        return json(res, 200, { analysis: analyzeReceipt(receipt) });
      }
      if (req.method === "POST" && url.pathname === "/api/verified/analyze-receipt") {
        const body = await readJson(req);
        if (!body || typeof body !== "object" || Array.isArray(body)
            || typeof body.token_address !== "string" || !("receipt" in body)) {
          return json(res, 400, { error: "Provide token_address and receipt." });
        }
        let verification;
        try {
          verification = await verifyTestnetBadge(body.token_address, fetchImpl);
        } catch {
          return json(res, 502, {
            error: "Concordium Testnet badge check is unavailable; receipt was not analyzed.",
          });
        }
        if (!passesTestnetBadgeGate(verification, body.token_address)) {
          return json(res, 403, {
            error: "Concordium Testnet badge verification did not pass; receipt was not analyzed.",
            verification: {
              network: verification?.network ?? null,
              token_address: verification?.token_address ?? null,
              badge_valid: verification?.badge_valid === true,
              issues: Array.isArray(verification?.issues) ? verification.issues : [],
            },
          });
        }
        return json(res, 200, {
          gate: { network: "testnet", token_address: body.token_address, badge_valid: true },
          analysis: analyzeReceipt(body.receipt),
        });
      }
      if (req.method === "GET" && url.pathname === "/api/concordium/testnet") {
        try {
          return json(res, 200, await getTestnetStatus(fetchImpl));
        } catch {
          return json(res, 502, { error: "Concordium Testnet status is unavailable." });
        }
      }
      const badgeMatch = req.method === "GET" && url.pathname.match(/^\/api\/concordium\/badges\/([^/]+)$/);
      if (badgeMatch) {
        let tokenAddress;
        try { tokenAddress = decodeURIComponent(badgeMatch[1]); }
        catch { return json(res, 400, { error: "Malformed token address." }); }
        try {
          return json(res, 200, { verification: await verifyTestnetBadge(tokenAddress, fetchImpl) });
        } catch {
          return json(res, 502, { error: "Concordium Testnet badge check is unavailable." });
        }
      }
      return json(res, 404, { error: "Not found." });
    } catch (error) {
      const status = Number.isInteger(error?.statusCode) ? error.statusCode : 502;
      return json(res, status, { error: error instanceof Error ? error.message : "Request failed." });
    }
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT ?? 4174);
  const host = process.env.HOST ?? "127.0.0.1";
  createAgentServer().listen(port, host, () => console.log(`Read-only agent wrapper: http://${host}:${port}`));
}
