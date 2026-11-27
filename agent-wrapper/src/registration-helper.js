import { WalletConnectConnector, WalletConnectMethod, TESTNET, createWalletConnectModalConfig } from "https://esm.sh/@concordium/wallet-connectors@0.9.0?bundle";
import { buildWalletRequest, REGISTRATION_CARD_URL, REGISTRATION_SENDER } from "/registration-payload.mjs";

const APPROVED_ORIGIN = "https://celo-agent-wrapper.onrender.com";
const WALLETCONNECT_PROJECT_ID = "76a1518324cb4b4086ec786f75cebab0";
const EXPECTED_CARD_HASH = "4f15abfc8a6e0e015a816a350eeb7559af27797a7865ee5797c2c8a5e7cbb8dd";
const cardStatus = document.querySelector("#card-status");
const cardHash = document.querySelector("#card-hash");
const walletStatus = document.querySelector("#wallet-status");
const requestStatus = document.querySelector("#request-status");
const connectButton = document.querySelector("#connect-button");
const requestButton = document.querySelector("#request-button");
const txResult = document.querySelector("#tx-result");

let currentCardHash = null;
let schemaBase64 = null;
let connector = null;
let connection = null;

function status(el, text, kind = "") {
  el.textContent = text;
  el.className = `status${kind ? ` ${kind}` : ""}`;
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readLiveCard() {
  const response = await fetch(REGISTRATION_CARD_URL, { cache: "no-store", credentials: "omit", redirect: "error" });
  if (!response.ok || response.url !== REGISTRATION_CARD_URL) throw new Error(`Live card check failed (${response.status}).`);
  const rawBytes = await response.arrayBuffer();
  const card = JSON.parse(new TextDecoder().decode(rawBytes));
  if (card.url !== REGISTRATION_CARD_URL) throw new Error("The card URL does not match the prepared agent card.");
  const digest = await crypto.subtle.digest("SHA-256", rawBytes);
  return { card, hash: bytesToHex(new Uint8Array(digest)) };
}

async function initialize() {
  try {
    const [cardResult, schemaResponse] = await Promise.all([
      readLiveCard(),
      fetch("/api/concordium/registry-schema", { cache: "no-store", credentials: "same-origin" }),
    ]);
    if (!schemaResponse.ok) throw new Error("Could not load the Concordium testnet contract schema.");
    schemaBase64 = (await schemaResponse.text()).trim();
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(schemaBase64)) throw new Error("The registry schema response is malformed.");
    currentCardHash = cardResult.hash;
    cardHash.textContent = currentCardHash;
    if (currentCardHash === EXPECTED_CARD_HASH) {
      status(cardStatus, "Live card checked; SHA-256 matches the prepared card.", "good");
    } else {
      status(cardStatus, "Live card checked. Its content has changed since preparation; review the new hash carefully.");
    }
    requestButton.disabled = true;
    if (window.location.origin !== APPROVED_ORIGIN) {
      status(walletStatus, "Wallet connection is disabled outside the approved public origin.");
      connectButton.disabled = true;
    } else {
      status(walletStatus, "Not connected");
    }
  } catch (error) {
    status(cardStatus, error instanceof Error ? error.message : "Could not check the card.", "bad");
    cardHash.textContent = "No transaction is available until the card and schema checks pass.";
    connectButton.disabled = true;
    requestButton.disabled = true;
  }
}

connectButton.addEventListener("click", async () => {
  if (window.location.origin !== APPROVED_ORIGIN || !currentCardHash || !schemaBase64) return;
  connectButton.disabled = true;
  status(walletStatus, "Opening Concordium Wallet connection…");
  try {
    const delegate = {
      onChainChanged() {},
      onAccountChanged() {},
      onConnected() {},
      onDisconnected() {},
    };
    const modalConfig = createWalletConnectModalConfig(TESTNET);
    modalConfig.projectId = WALLETCONNECT_PROJECT_ID;
    connector = await WalletConnectConnector.create({
      projectId: WALLETCONNECT_PROJECT_ID,
      metadata: {
        name: "Celo Transaction Trace · Testnet Registration",
        description: "Register the verified Celo Transaction Trace agent card on Concordium testnet.",
        url: window.location.origin,
        icons: [],
      },
    }, delegate, TESTNET, {
      methods: [WalletConnectMethod.SignAndSendTransaction],
      events: [],
    }, modalConfig);
    connection = await connector.connect();
    if (!connection) throw new Error("Wallet connection was cancelled.");
    const connectedAccount = connection.getConnectedAccount();
    if (connectedAccount !== REGISTRATION_SENDER) {
      await connection.disconnect();
      connection = null;
      throw new Error("The connected account is different from the intended testnet account. No transaction was requested.");
    }
    status(walletStatus, `Connected: ${connectedAccount}`, "good");
    status(requestStatus, "Account matches. Review the card hash and transaction details before requesting the wallet signature.");
    requestButton.disabled = false;
  } catch (error) {
    connection = null;
    const text = error instanceof Error ? error.message : "Could not connect the wallet.";
    status(walletStatus, text, "bad");
    connectButton.disabled = false;
  }
});

requestButton.addEventListener("click", async () => {
  if (!connection || !connector || !currentCardHash || !schemaBase64 || requestButton.disabled) return;
  requestButton.disabled = true;
  txResult.textContent = "";
  status(requestStatus, "Rechecking the live card before preparing the wallet request…");
  try {
    const refreshed = await readLiveCard();
    if (refreshed.hash !== currentCardHash) {
      currentCardHash = refreshed.hash;
      cardHash.textContent = currentCardHash;
      status(cardStatus, "The live card changed. Review its new SHA-256 before continuing.");
      status(requestStatus, "No wallet request was sent. Reload this page to review the updated card.", "bad");
      return;
    }
    const connectedAccount = connection.getConnectedAccount();
    if (connectedAccount !== REGISTRATION_SENDER) throw new Error("The wallet account changed; no transaction was requested.");
    const params = buildWalletRequest(connectedAccount, currentCardHash, schemaBase64);
    status(requestStatus, "Wallet request sent. Review the testnet account, CIS-8004.register call and actual fee in Concordium Wallet. Approving there submits the transaction.");
    const result = await connector.client.request({
      topic: connection.session.topic,
      chainId: "ccd:testnet",
      request: { method: "sign_and_send_transaction", params },
    });
    const txHash = result?.hash;
    if (typeof txHash !== "string" || !txHash) throw new Error("Wallet returned without a transaction hash; check the wallet and testnet status before retrying.");
    status(requestStatus, "Wallet reported a submitted testnet transaction.", "good");
    txResult.textContent = `Transaction hash: ${txHash}`;
  } catch (error) {
    status(requestStatus, error instanceof Error ? error.message : "Wallet request failed.", "bad");
  } finally {
    requestButton.disabled = true;
  }
});

void initialize();
