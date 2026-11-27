import { x402ResourceServer, x402HTTPResourceServer } from '@x402/core/server';
import { ExactConcordiumScheme } from '@x402/concordium/exact/server';
import { analyzeReceipt } from "./receipt.mjs";

export const TESTNET = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
export const ANALYZE_PATH = '/api/receipt/analyze';

const REQUIRED_APPROVAL_FIELDS = ['network', 'asset', 'amount', 'payTo', 'feePayer'];

/**
 * A future live transaction adapter must call this only with an authenticated owner review
 * receipt and the exact terms shown on that review. This scaffold has no such adapter and
 * never initiates a transaction. A boolean supplied by an untrusted HTTP caller is NOT approval.
 */
export function assertExactOwnerApproval({ approvedByOwner, reviewedTerms, actualTerms }) {
  if (approvedByOwner !== true) {
    throw Object.assign(new Error('Explicit owner approval of the exact terms is required.'), { statusCode: 403 });
  }
  for (const field of REQUIRED_APPROVAL_FIELDS) {
    if (typeof reviewedTerms?.[field] !== 'string' || reviewedTerms[field] !== actualTerms?.[field]) {
      throw Object.assign(new Error(`Approved ${field} does not exactly match the proposed transaction.`), { statusCode: 403 });
    }
  }
  return true;
}

function adapter({ method, path, headers = {} }) {
  const normalized = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    getHeader: (name) => normalized[name.toLowerCase()],
    getMethod: () => method,
    getPath: () => path,
    getUrl: () => `http://127.0.0.1${path}`,
    getAcceptHeader: () => 'application/json',
    getUserAgent: () => 'concordium-x402-receipt-payment-gate/0.1.0-offline',
  };
}

/**
 * Build an in-process test gate around the official x402 SDK. It is deliberately restricted
 * to a local structural mock facilitator. It does not listen on a socket or call an external settlement service.
 */
export async function createLocalReceiptGate({
  network = TESTNET,
  payTo,
  amount,
  asset = 'CCD',
  facilitator,
  analyze = analyzeReceipt,
}) {
  if (!payTo || !amount || !facilitator || facilitator.mode !== 'local-mock') {
    throw new Error('Fail closed: this prototype accepts only explicit terms and a local-mock facilitator.');
  }
  if (network !== TESTNET) throw new Error('Fail closed: only the Concordium Testnet fixture is enabled.');
  const requirements = {
    scheme: 'exact',
    network,
    payTo,
    price: { amount, asset },
    maxTimeoutSeconds: 30,
  };
  const routes = {
    [`POST ${ANALYZE_PATH}`]: {
      accepts: requirements,
      description: 'Offline test gate for supplied receipt JSON; simulation only.',
      mimeType: 'application/json',
    },
  };
  const server = new x402ResourceServer(facilitator).register(network, new ExactConcordiumScheme());
  const httpServer = new x402HTTPResourceServer(server, routes);
  await httpServer.initialize();

  return {
    mode: 'SIMULATION ONLY — NOT A PAYMENT',
    settlementEnabled: false,
    terms: { network, asset, amount, payTo, feePayer: facilitator.feePayer ?? null },
    async handle({ method = 'POST', path = ANALYZE_PATH, headers = {}, body }) {
      if (method !== 'POST' || path !== ANALYZE_PATH) {
        return { status: 404, headers: {}, body: { error: 'Not found.' } };
      }
      let processed;
      try {
        processed = await httpServer.processHTTPRequest({
          adapter: adapter({ method, path, headers }), path, method,
        });
      } catch {
        return { status: 503, headers: {}, body: { error: 'Payment verification unavailable; request rejected.' } };
      }
      if (processed?.type !== 'payment-verified') {
        const response = processed?.response ?? {};
        return {
          status: response.status ?? 402,
          headers: response.headers ?? {},
          body: { error: 'Payment challenge not satisfied; receipt not analyzed.', simulationOnly: true },
        };
      }
      let analysis;
      try {
        analysis = analyze(body?.receipt ?? body);
      } catch {
        return { status: 400, headers: {}, body: { error: 'Invalid receipt; no analysis returned.', simulationOnly: true } };
      }

      // Exercise the SDK's verify → settle sequence, but only against the explicit mock fixture.
      // This is not a chain settlement and the resulting analysis must remain visibly simulated.
      let settlement;
      try {
        settlement = await httpServer.processSettlement(
          processed.paymentPayload,
          processed.paymentRequirements,
          processed.declaredExtensions,
          undefined,
          undefined,
          processed.beforeHandlerSettlement,
        );
      } catch {
        return { status: 503, headers: {}, body: { error: 'Mock settlement step unavailable; receipt analysis withheld.', simulationOnly: true } };
      }
      if (settlement?.success !== true) {
        return {
          status: settlement?.response?.status ?? 402,
          headers: settlement?.response?.headers ?? {},
          body: { error: 'Mock settlement rejected; receipt analysis withheld.', simulationOnly: true },
        };
      }
      return {
        status: 200,
        headers: { 'cache-control': 'no-store' },
        body: {
          mode: 'SIMULATION ONLY — NOT PAID',
          payment: {
            verification: 'local structural test double only',
            settlement: 'x402 SDK settlement step exercised with local mock only',
            transactionHash: null,
          },
          analysis,
        },
      };
    },
  };
}
