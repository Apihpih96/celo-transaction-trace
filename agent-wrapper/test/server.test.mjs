import test from "node:test";
import assert from "node:assert/strict";
import { createAgentServer } from "../src/server.mjs";
import { createWrapperX402DemoGate } from "../src/x402-demo-gate.mjs";

async function withServer(fn, fetchImpl, options = {}) {
  const server = createAgentServer({ fetchImpl, ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try { await fn(`http://127.0.0.1:${port}`); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("serves a local card that explicitly has no Concordium registration", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/agent-card.json`);
    const card = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(card.registrations, []);
    assert.match(card.description, /not registered on Concordium/);
    assert.equal(card.services.length, 3);
  });
});

test("serves the registered Concordium Agent Card without changing the legacy card", async () => {
  const { createHash } = await import("node:crypto");
  await withServer(async (base) => {
    const response = await fetch(`${base}/concordium-agent-card.json`);
    const raw = await response.text();
    const card = JSON.parse(raw);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(card.url, "https://celo-agent-wrapper.onrender.com/concordium-agent-card.json");
    assert.equal(card.capabilities.extensions[0].params.tokenAddress, "ccd:4221332d34e1694168c2a0c0b3fd0f27/cis-2:JyP9UR4v2wZp4QAadLqUB");
    assert.match(card.capabilities.extensions[0].params.owner.account, /^ccd:/);
    assert.equal(createHash("sha256").update(raw).digest("hex"), "193f481b9085081d31cd591ee25058281d7ef37921131b965ee15f1091adbb2b");
    const legacy = await (await fetch(`${base}/agent-card.json`)).json();
    assert.deepEqual(legacy.registrations, []);
  });
});

test("fetches a complete receipt only after confirming a fixed RPC is Celo Mainnet", async () => {
  const transactionHash = `0x${"a".repeat(64)}`;
  const calls = [];
  const receipt = { transactionHash, status: "0x1", blockNumber: "0x10", gasUsed: "0x5208", logs: [] };
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url: String(url), options, body });
    const result = body.method === "eth_chainId" ? "0xa4ec" : receipt;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), {
      headers: { "content-type": "application/json" },
    });
  };
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/celo/receipt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ transaction_hash: transactionHash }),
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.network, "celo-mainnet");
    assert.equal(body.rpc, "https://forno.celo.org");
    assert.deepEqual(body.receipt, receipt);
    assert.deepEqual(calls.map((call) => call.url), ["https://forno.celo.org", "https://forno.celo.org"]);
    assert.deepEqual(calls.map((call) => call.body.method), ["eth_chainId", "eth_getTransactionReceipt"]);
    assert.deepEqual(calls[1].body.params, [transactionHash]);
  }, fetchImpl);
});

test("skips a wrong-chain RPC and falls through after a mismatched receipt hash", async () => {
  const transactionHash = `0x${"c".repeat(64)}`;
  const calls = [];
  const receipt = { transactionHash, status: "0x1", blockNumber: "0x20", gasUsed: "0x5208", logs: [] };
  const fetchImpl = async (url, options) => {
    const request = JSON.parse(options.body);
    calls.push({ url: String(url), method: request.method });
    let result;
    if (String(url) === "https://forno.celo.org") result = "0x1";
    else if (request.method === "eth_chainId") result = "0xa4ec";
    else if (String(url) === "https://1rpc.io/celo") result = { ...receipt, transactionHash: `0x${"d".repeat(64)}` };
    else result = receipt;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
  };
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/celo/receipt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ transaction_hash: transactionHash }),
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.rpc, "https://rpc.ankr.com/celo");
    assert.deepEqual(body.receipt, receipt);
    assert.deepEqual(calls.map(({ url, method }) => [url, method]), [
      ["https://forno.celo.org", "eth_chainId"],
      ["https://1rpc.io/celo", "eth_chainId"],
      ["https://1rpc.io/celo", "eth_getTransactionReceipt"],
      ["https://rpc.ankr.com/celo", "eth_chainId"],
      ["https://rpc.ankr.com/celo", "eth_getTransactionReceipt"],
    ]);
  }, fetchImpl);
});

test("rejects malformed Celo hashes before lookup and returns 404 for missing receipts on matching networks", async () => {
  let calls = 0;
  const fetchImpl = async (_url, options) => {
    calls++;
    const request = JSON.parse(options.body);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: request.method === "eth_chainId" ? "0xa4ec" : null }));
  };
  await withServer(async (base) => {
    const invalid = await fetch(`${base}/api/celo/receipt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ transaction_hash: "not-a-hash" }),
    });
    assert.equal(invalid.status, 400);
    assert.equal(calls, 0);
    const missing = await fetch(`${base}/api/celo/receipt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ transaction_hash: `0x${"b".repeat(64)}` }),
    });
    assert.equal(missing.status, 404);
    assert.match((await missing.json()).error, /did not return a receipt/);
    assert.equal(calls, 6);
  }, fetchImpl);
});

test("runs HTTP receipt analysis and exposes the read-only testnet status/check routes", async () => {
  const calls = [];
  const fetchImpl = async (_url, options) => {
    const { id, params } = JSON.parse(options.body);
    calls.push(params);
    const value = params.name === "contract_info"
      ? { network: "testnet", cis8004_contract: { index: 12802, subindex: 0 }, cis8_contract: { index: 12801, subindex: 0 } }
      : params.name === "network_status"
        ? { network: "testnet", latest_block_height: 900 }
        : { network: "testnet", badge_valid: false, issues: [{ field: "card_fetch" }] };
    return new Response(JSON.stringify({ id, result: { content: [{ type: "text", text: JSON.stringify(value) }], isError: false } }));
  };
  await withServer(async (base) => {
    const receipt = await fetch(`${base}/api/analyze-receipt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ receipt: { status: 1, logs: [] } }),
    });
    assert.equal((await receipt.json()).analysis.status, "success");
    const status = await fetch(`${base}/api/concordium/testnet`);
    assert.equal((await status.json()).contracts.cis8004_contract.index, 12802);
    const check = await fetch(`${base}/api/concordium/badges/JyP9TtQC3HCNrTYR3sc2T`);
    assert.equal((await check.json()).verification.badge_valid, false);
    assert.deepEqual(calls.map((call) => call.arguments.network), ["testnet", "testnet", "testnet"]);
  }, fetchImpl);
});



test("x402 demo gate is disabled by default and refuses the demo route", async () => {
  await withServer(async (base) => {
    const status = await (await fetch(`${base}/api/x402/demo-status`)).json();
    assert.equal(status.enabled, false);
    assert.equal(status.settlementEnabled, false);
    const response = await fetch(`${base}/api/x402/demo-run`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ receipt: { logs: [] } }),
    });
    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /disabled by default/);
    const protectedRoute = await fetch(`${base}/api/x402/demo-protected-analysis`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ receipt: { logs: [] } }),
    });
    assert.equal(protectedRoute.status, 404);
  });
});

test("explicit local x402 demo returns a real SDK 402 challenge then a mock-only analysis", async () => {
  await withServer(async (base) => {
    const status = await (await fetch(`${base}/api/x402/demo-status`)).json();
    assert.equal(status.enabled, true);
    const response = await fetch(`${base}/api/x402/demo-run`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ receipt: { transactionHash: `0x${"1".repeat(64)}`, status: 1, logs: [] } }),
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.mode, "SIMULATION ONLY — NOT PAID");
    assert.equal(body.challenge.status, 402);
    assert.equal(body.challenge.simulationOnly, true);
    assert.equal(body.challenge.terms.network, "ccd:4221332d34e1694168c2a0c0b3fd0f27");
    assert.equal(body.challenge.terms.asset, "CCD");
    assert.equal(body.result.mode, "SIMULATION ONLY — NOT PAID");
    assert.match(body.result.payment.settlement, /local mock only/);
    assert.equal(body.result.payment.transactionHash, null);
    assert.equal(body.result.analysis.transactionHash, `0x${"1".repeat(64)}`);
    assert.equal(body.noLiveTransaction, true);
  }, undefined, { x402DemoEnabled: true });
});

test("local x402 gate follows SDK verify → analyze → mock-settle order and labels the result simulated", async () => {
  let analyses = 0;
  const events = [];
  const gate = await createWrapperX402DemoGate({
    analyze: (receipt) => { events.push("analyze"); analyses++; return { transactionHash: receipt.transactionHash ?? null }; },
    onMockSettlement: () => events.push("settle"),
  });
  const receipt = { transactionHash: `0x${"a".repeat(64)}`, status: 1, logs: [] };

  const challenge = await gate.handle({ method: "POST", body: { receipt } });
  assert.equal(challenge.status, 402);
  assert.equal("analysis" in challenge.body, false);
  assert.equal(analyses, 0);

  const payment = JSON.parse(Buffer.from(gate.syntheticPaymentHeader, "base64").toString("utf8"));
  payment.accepted.amount = String(Number(payment.accepted.amount) + 1);
  const mismatched = await gate.handle({
    method: "POST",
    headers: { "PAYMENT-SIGNATURE": Buffer.from(JSON.stringify(payment)).toString("base64") },
    body: { receipt },
  });
  assert.equal(mismatched.status, 402);
  assert.equal("analysis" in mismatched.body, false);
  assert.equal(analyses, 0);

  const accepted = await gate.handle({
    method: "POST", headers: { "PAYMENT-SIGNATURE": gate.syntheticPaymentHeader }, body: { receipt },
  });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.mode, "SIMULATION ONLY — NOT PAID");
  assert.match(accepted.body.payment.settlement, /local mock only/);
  assert.equal(accepted.body.payment.transactionHash, null);
  assert.deepEqual(events, ["analyze", "settle"]);
  assert.equal(analyses, 1);
});

test("local x402 gate withholds analysis when its mock settlement rejects", async () => {
  let analyses = 0;
  const gate = await createWrapperX402DemoGate({
    analyze: (receipt) => { analyses++; return { transactionHash: receipt.transactionHash ?? null }; },
    mockSettlementSucceeds: false,
  });
  const response = await gate.handle({
    method: "POST",
    headers: { "PAYMENT-SIGNATURE": gate.syntheticPaymentHeader },
    body: { receipt: { status: 1, logs: [] } },
  });
  assert.equal(response.status, 402);
  assert.equal(response.body.simulationOnly, true);
  assert.equal("analysis" in response.body, false);
  assert.equal(analyses, 1);
});

test("local x402 HTTP route exposes the SDK 402 challenge and withholds analysis without payment", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/x402/demo-protected-analysis`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ receipt: { status: 1, logs: [] } }),
    });
    const body = await response.json();
    assert.equal(response.status, 402);
    assert.match(body.error, /receipt not analyzed/);
    assert.equal("analysis" in body, false);
    const required = response.headers.get("payment-required");
    assert.ok(required);
    const challenge = JSON.parse(Buffer.from(required, "base64").toString("utf8"));
    assert.equal(challenge.accepts[0].scheme, "exact");
    assert.equal(challenge.accepts[0].network, "ccd:4221332d34e1694168c2a0c0b3fd0f27");
    assert.equal(challenge.accepts[0].asset, "CCD");

    const rejected = await fetch(`${base}/api/x402/demo-protected-analysis`, {
      method: "POST", headers: { "content-type": "application/json", "payment-signature": "e30=" },
      body: JSON.stringify({ receipt: { status: 1, logs: [] } }),
    });
    assert.equal(rejected.status, 402);
    assert.equal("analysis" in await rejected.json(), false);
  }, undefined, { x402DemoEnabled: true });
});

test("validates receipt bodies and bounds request size", async () => {
  await withServer(async (base) => {
    const bad = await fetch(`${base}/api/analyze-receipt`, { method: "POST", body: "nope" });
    assert.equal(bad.status, 400);
    const huge = await fetch(`${base}/api/analyze-receipt`, { method: "POST", body: JSON.stringify({ data: "x".repeat(270_000) }) });
    assert.equal(huge.status, 413);
  });
});

test("gated receipt analysis succeeds only after a full matching Testnet badge check", async () => {
  const badge = {
    network: "testnet",
    token_address: "JyP9UR4v2wZp4QAadLqUB",
    badge_valid: true,
    card_sha256: "abc123",
    on_chain: { status: "Active", metadata_hash_hex: "abc123" },
    checks: Object.fromEntries([
      "on_chain_agent_found", "status_active", "has_agent_uri", "card_fetched",
      "hash_matches_on_chain", "badge_present", "badge_well_formed",
      "token_address_matches", "owner_matches", "contracts_match", "verify_present",
      "extension_conformant", "verification_present", "verify_url_matches",
    ].map((name) => [name, true])),
    issues: [],
  };
  let calls = 0;
  const fetchImpl = async (_url, options) => {
    calls++;
    const { id, params } = JSON.parse(options.body);
    assert.equal(params.name, "check_badge");
    assert.deepEqual(params.arguments, { id: badge.token_address, network: "testnet" });
    return new Response(JSON.stringify({ id, result: { content: [{ type: "text", text: JSON.stringify(badge) }], isError: false } }));
  };
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/verified/analyze-receipt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token_address: badge.token_address, receipt: { status: 1, logs: [] } }),
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body.gate, { network: "testnet", token_address: badge.token_address, badge_valid: true });
    assert.equal(body.analysis.status, "success");
    assert.equal(calls, 1);
  }, fetchImpl);
});

test("gated receipt analysis fails closed and does not analyze an invalid badge", async () => {
  const invalid = {
    network: "testnet", token_address: "JyP9UR4v2wZp4QAadLqUB", badge_valid: false,
    on_chain: { status: "Active", metadata_hash_hex: "a" }, card_sha256: "b",
    checks: { status_active: true, owner_matches: false }, issues: [{ field: "owner_matches" }],
  };
  const fetchImpl = async (_url, options) => {
    const { id } = JSON.parse(options.body);
    return new Response(JSON.stringify({ id, result: { content: [{ type: "text", text: JSON.stringify(invalid) }], isError: false } }));
  };
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/verified/analyze-receipt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token_address: invalid.token_address, receipt: { not: "a receipt" } }),
    });
    const body = await response.json();
    assert.equal(response.status, 403);
    assert.match(body.error, /receipt was not analyzed/);
    assert.deepEqual(body.verification.issues, [{ field: "owner_matches" }]);
    assert.equal("analysis" in body, false);
  }, fetchImpl);
});

test("gated receipt analysis fails closed when the live badge service is unavailable", async () => {
  let calls = 0;
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/verified/analyze-receipt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token_address: "JyP9UR4v2wZp4QAadLqUB", receipt: { status: 1, logs: [] } }),
    });
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.equal(body.error, "Concordium Testnet badge check is unavailable; receipt was not analyzed.");
    assert.equal("analysis" in body, false);
    assert.equal(calls, 1);
  }, async () => { calls++; throw new Error("upstream details must not be exposed"); });
});

test("gated receipt analysis rejects malformed gate input before network access", async () => {
  let calls = 0;
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/verified/analyze-receipt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ receipt: { status: 1, logs: [] } }),
    });
    assert.equal(response.status, 400);
    assert.equal(calls, 0);
  }, async () => { calls++; throw new Error("network should not be called"); });
});


test("serves the phone-sized badge-checked receipt demo with explicit prototype limits", async () => {
  await withServer(async (base) => {
    const page = await fetch(`${base}/verified-receipt-demo`);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(page.headers.get("x-frame-options"), "DENY");
    assert.match(page.headers.get("content-security-policy"), /connect-src 'self'/);
    assert.match(html, /not production access control/i);
    assert.match(html, /route remains ungated/i);
    assert.match(html, /verified-receipt-demo\.js/);
    const script = await fetch(`${base}/verified-receipt-demo.js`);
    const js = await script.text();
    assert.equal(script.status, 200);
    assert.equal(script.headers.get("content-type"), "text/javascript; charset=utf-8");
    assert.match(js, /\/api\/verified\/analyze-receipt/);
    assert.match(js, /\/api\/celo\/receipt/);
    assert.match(html, /Fetch full receipt, check badge/);
    assert.match(js, /JyP9UR4v2wZp4QAadLqUB/);
    assert.match(js, /analysis\.precisionWarnings/);
  });
});


test("flags unsafe JSON numeric quantities instead of returning rounded values", async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/analyze-receipt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: '{"receipt":{"blockNumber":9007199254740993,"gasUsed":9007199254740993,"logs":[]}}',
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.analysis.blockNumber, null);
    assert.equal(body.analysis.gasUsed, null);
    assert.deepEqual(body.analysis.precisionWarnings, [
      "blockNumber is not a safe nonnegative integer; omitted rather than shown as exact.",
      "gasUsed is not a safe nonnegative integer; omitted rather than shown as exact.",
    ]);
  });
});
