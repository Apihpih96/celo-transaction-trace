export const REGISTRATION_CARD_URL = "https://celo-agent-wrapper.onrender.com/concordium-agent-card.json";
export const REGISTRATION_SENDER = "3oVHGTC3r3yFiRprS1t6YZiMnarV96CVbGw6xDPg2FisWav27M";
export const CIS8004_CONTRACT = Object.freeze({ index: 12802, subindex: 0 });
export const CIS8004_ENTRYPOINT = "CIS-8004.register";
export const MAX_CONTRACT_EXECUTION_ENERGY = "30000";
export const TRANSACTION_AMOUNT = "0";

// Validated against Concordium's module schema and the prepared testnet register call.
// Only the 32-byte SHA-256 metadata hash is variable; the contract and card URL are fixed.
const KNOWN_HASH = "4f15abfc8a6e0e015a816a350eeb7559af27797a7865ee5797c2c8a5e7cbb8dd";
const KNOWN_PARAMETER_HEX = "014200000068747470733a2f2f63656c6f2d6167656e742d777261707065722e6f6e72656e6465722e636f6d2f636f6e636f726469756d2d6167656e742d636172642e6a736f6e014f15abfc8a6e0e015a816a350eeb7559af27797a7865ee5797c2c8a5e7cbb8dd0000000000";
const KNOWN_HASH_OFFSET = KNOWN_PARAMETER_HEX.indexOf(KNOWN_HASH);
if (KNOWN_HASH_OFFSET < 0 || KNOWN_PARAMETER_HEX.indexOf(KNOWN_HASH, KNOWN_HASH_OFFSET + 1) !== -1) {
  throw new Error("Registration parameter template is malformed.");
}
const PARAMETER_PREFIX = KNOWN_PARAMETER_HEX.slice(0, KNOWN_HASH_OFFSET);
const PARAMETER_SUFFIX = KNOWN_PARAMETER_HEX.slice(KNOWN_HASH_OFFSET + KNOWN_HASH.length);

export function buildRegisterParameterHex(metadataHashHex) {
  if (typeof metadataHashHex !== "string" || !/^[0-9a-f]{64}$/.test(metadataHashHex)) {
    throw new TypeError("Metadata hash must be exactly 32 bytes of lowercase hex.");
  }
  return `${PARAMETER_PREFIX}${metadataHashHex}${PARAMETER_SUFFIX}`;
}

export function buildWalletRequest(accountAddress, metadataHashHex, schemaBase64) {
  if (accountAddress !== REGISTRATION_SENDER) throw new Error("Connected account does not match the intended testnet account.");
  if (typeof schemaBase64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(schemaBase64)) {
    throw new TypeError("The Concordium contract schema is missing or malformed.");
  }
  const parameterHex = buildRegisterParameterHex(metadataHashHex);
  const payload = {
    amount: TRANSACTION_AMOUNT,
    address: CIS8004_CONTRACT,
    receiveName: CIS8004_ENTRYPOINT,
    maxContractExecutionEnergy: MAX_CONTRACT_EXECUTION_ENERGY,
    message: parameterHex,
  };
  return {
    type: "Update",
    sender: accountAddress,
    payload: JSON.stringify(payload),
    schema: { type: "module", value: schemaBase64 },
  };
}

export const registrationTestVectors = Object.freeze({ knownHash: KNOWN_HASH, knownParameterHex: KNOWN_PARAMETER_HEX });
