# Celo Transaction Trace agent wrapper prototype

This is a Node.js service around the existing Celo Transaction Trace tools. It exposes a read-only Celo receipt parser and Concordium testnet checks, a badge-gated receipt demo, and a local-only x402 simulation. The agent card records the existing Concordium Testnet badge and the separate Celo Mainnet ERC-8004 identity; this service does not create or change either registration.

## Run and test

Requires Node.js 20+.

```sh
cd agent-wrapper
yarn install
node ./node_modules/esbuild/bin/esbuild src/register-client.js --bundle --format=esm --platform=browser --target=es2022 --outfile=public/register-client.bundle.js
node --test
npm start
```

The server binds to `127.0.0.1:4174` by default. Set `PORT` or `HOST` to change that for local development. `npm test` and `npm start` build the browser helper first. The root `render.yaml` defines a separate Render Free web service; auto-deploy is disabled, so code updates need a manual deploy.

- `GET /healthz` — local service health.
- `GET /agent-card.json` — local prototype service description. `registrations` lists the existing Concordium Testnet badge (agent ID 1308, token `JyP9UR4v2wZp4QAadLqUB`). This bundle does not create or change any registration; the Celo Mainnet ERC-8004 identity (agent ID 10016) is tracked separately in the repository root `agent.json`.
- `GET /concordium-agent-card.json` — the hosted Concordium card.
- `GET /register` — a phone-friendly, user-initiated Testnet registration helper. It fetches the current card, verifies its SHA-256, serializes the `CIS-8004.register` parameters with the checked Testnet schema, and refuses to request a wallet transaction if the card or payload differs. It only connects the expected Testnet account and requests a wallet review after the owner taps the button. It never signs automatically; the owner decides in the wallet. The wallet fee can change; check the live fee and payload before signing. A returned transaction hash still needs an explorer check before claiming registration succeeded.
- `GET /api/concordium/register-info` — public transaction details used by the helper; contains no secrets.
- `POST /api/analyze-receipt` — analyze `{ "receipt": { ... } }` (or the receipt object itself). This only analyzes JSON supplied by the caller; it does not fetch Celo receipts or infer token decimals or intent.
- `GET /api/concordium/testnet` — reads live CIS-8/CIS-8004 deployment and testnet status through the fixed official hosted MCP URL.
- `GET /api/concordium/badges/{token_address}` — asks the hosted MCP to check the supplied testnet badge token address. A false result is a verification result, not a transport error.
- `POST /api/celo/receipt` — submit `{ "transaction_hash": "0x…" }` to fetch a full Celo Mainnet receipt from fixed public RPCs (forno.celo.org, 1rpc.io/celo, rpc.ankr.com/celo). The server verifies each endpoint reports Celo chain ID `0xa4ec` (42220), checks the returned hash, and tries the next endpoint if one is unavailable. Read-only; no wallet or signing. Public RPC availability can vary.
- `GET /verified-receipt-demo` — mobile-friendly interactive page with an end-to-end button: fetch a Celo receipt, check the live Concordium Testnet badge, then analyze the receipt. It also retains the pasted-receipt route and selected-log example. If verification is negative or mismatched, the route returns 403 and does not analyze the receipt; if the upstream badge check fails, it returns a generic 502 and no analysis. This is a demo flow, not production access control: the legacy `/api/analyze-receipt` route remains ungated, and public badge verification does not authenticate the caller.
- `GET /api/x402/demo-status` — reports whether the separate local x402 simulation is enabled.
- `POST /api/x402/demo-protected-analysis` — only when explicitly enabled, exposes the SDK's local-mock x402 challenge as an HTTP 402 with a `PAYMENT-REQUIRED` header. Missing or mismatched synthetic payment receives no analysis; the fixture never verifies a Concordium signature or contacts a facilitator. With a matching synthetic fixture, it exercises the SDK settlement call against a local mock only.
- `POST /api/x402/demo-run` — only when explicitly enabled, runs an x402 SDK 402 challenge followed by a local structural test fixture, then runs the SDK settlement step against a local mock and returns receipt analysis marked `SIMULATION ONLY — NOT PAID`. This convenience route is not a live-payment demonstration.


The registration helper makes no wallet request on page load or connection. It is limited to Concordium Testnet, the prepared owner account, contract `12802.0`, entrypoint `CIS-8004.register`, amount `0 CCD`, and 30,000 maximum contract execution energy. The wallet is the source of the current fee; the last observed review estimated 217.756912 CCD, which can change. If the wallet review differs from the page, decline it.

The Render Free plan sleeps after 15 minutes without inbound traffic and can take about a minute to wake; free bandwidth and build-pipeline quotas apply. The existing Celo ERC-8004 record is on Celo Mainnet; it is not a Concordium Testnet registration. A real Concordium badge check needs a valid Testnet token address. No other part of this wrapper signs or submits transactions, makes x402 payments or runs a paid test path.

### Run the local x402 walkthrough

After installing the pinned dependencies, run `npm run x402-demo`. It starts an ephemeral server bound only to `127.0.0.1`, sends one fixed synthetic receipt, prints the 402 challenge and mock-only analysis, then shuts the server down. No external facilitator, RPC, wallet, signature, real settlement, broadcast, or payment is used; the SDK's settle method returns only a local synthetic fixture. The response says `SIMULATION ONLY — NOT PAID`; the CCD values are synthetic fixtures, not a price or recipient to use for a real transaction.

The bundled narrated video predates this x402 route and does not show this walkthrough.

The x402 demonstration is disabled by default. For an explicitly local, synthetic demo only, start with `CONCORDIUM_X402_DEMO_ENABLED=true npm start`. It uses fixed synthetic terms and a local mock; it performs no external facilitator/RPC request, signing, settlement, broadcast, or payment. Do not mistake this for production x402 support: the public agent card continues to report `x402Support: false`, and the existing `/api/analyze-receipt` route remains ungated. The local x402 route is an educational simulation, not access control or payment verification.

The rest of the wrapper remains read-only except for the `/register` and `/set-agent-uri` wallet-review routes above. No wallet, real key, transaction submission, registration, or paid test path is present elsewhere. The badge route requires a valid Concordium Testnet token address and reads the public registry. The separate existing token 1308 record is not created or modified by the receipt/badge/x402 demo routes. Any future registration or metadata update needs a supported wallet flow and explicit owner action.
