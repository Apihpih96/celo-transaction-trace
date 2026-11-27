import { AccountAddress } from "@concordium/web-sdk";
import { createLocalReceiptGate, TESTNET, ANALYZE_PATH } from "./x402-local-gate.mjs";

// Deterministic synthetic account IDs: these are fixtures, not funded accounts or credentials.
const demoAddress = (byte) => AccountAddress.fromBuffer(Buffer.alloc(32, byte)).toString();

export async function createWrapperX402DemoGate({ analyze, mockSettlementSucceeds = true, onMockSettlement = () => {} }) {
  const client = demoAddress(1);
  const payTo = demoAddress(2);
  const feePayer = demoAddress(3);
  const terms = { network: TESTNET, asset: "CCD", amount: "1000", payTo, feePayer };
  const facilitator = {
    mode: "local-mock",
    feePayer,
    async getSupported() {
      return { kinds: [{ x402Version: 2, scheme: "exact", network: TESTNET, extra: { feePayer } }], extensions: [], signers: { [TESTNET]: [feePayer] } };
    },
    async verify(payload, requirements) {
      const accepted = payload?.accepted;
      const valid = payload?.payload?.simulationOnly === true
        && accepted?.network === terms.network
        && accepted?.asset === terms.asset
        && accepted?.amount === terms.amount
        && accepted?.payTo === terms.payTo
        && accepted?.extra?.feePayer === terms.feePayer
        && requirements?.network === terms.network
        && requirements?.asset === terms.asset
        && requirements?.amount === terms.amount
        && requirements?.payTo === terms.payTo
        && requirements?.extra?.feePayer === terms.feePayer;
      return { isValid: valid, ...(valid ? { payer: client } : { invalidReason: "synthetic_fixture_or_exact_terms_mismatch" }) };
    },
    async settle(payload, requirements) {
      onMockSettlement({ payload, requirements });
      if (!mockSettlementSucceeds) {
        return {
          success: false,
          errorReason: "synthetic_fixture_settlement_rejected",
          transaction: "",
          network: terms.network,
          payer: client,
        };
      }
      // Empty transaction is intentional: a local mock must never fabricate a chain hash.
      return { success: true, transaction: "", network: terms.network, payer: client };
    },
  };
  const gate = await createLocalReceiptGate({ ...terms, facilitator, analyze });
  const syntheticPayload = {
    x402Version: 2,
    accepted: {
      scheme: "exact",
      network: terms.network,
      asset: terms.asset,
      amount: terms.amount,
      payTo: terms.payTo,
      maxTimeoutSeconds: 30,
      extra: { feePayer: terms.feePayer },
    },
    payload: { simulationOnly: true },
  };
  const syntheticPaymentHeader = Buffer.from(JSON.stringify(syntheticPayload), "utf8").toString("base64");
  return {
    ...gate,
    terms: { ...terms, feePayer },
    syntheticPaymentHeader,
    path: ANALYZE_PATH,
  };
}
