(() => {
  const TX_HASH = "0x3cf7830fb32b72878c49613de423639414e18ba92fa148bbbce6d83461cf9260";
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const makeTopic = (address) => `0x${address.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
  const rawLogs = [
    ["0x9346F43c1588B6DF1D52bdD6Bf846064F92d9Cba", "0xC4F2eC2D2E1631B8A3eB342dcF124f0d1E9C20E1", "0x89c6340B1a1f4b25D36cd8B063D49045caF3f818", "0x0000000000000000000000000000000000000000000000d8e5076dcb21e40000"],
    ["0x9346F43c1588B6DF1D52bdD6Bf846064F92d9Cba", "0x89c6340B1a1f4b25D36cd8B063D49045caF3f818", "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", "0x0000000000000000000000000000000000000000000000d8e5076dcb21e40000"],
    ["0x9346F43c1588B6DF1D52bdD6Bf846064F92d9Cba", "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", "0xf9e41C21F27AEA8780b39Eca105FfAF328f1879a", "0x0000000000000000000000000000000000000000000000d8e5076dcb21e40000"],
    ["0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", "0xf9fE40A3aD409856818af8EB8912A4d79c6cb1d2", "0xf9e41C21F27AEA8780b39Eca105FfAF328f1879a", "0x0000000000000000000000000000000000000000000000000000000118f76b11"],
    ["0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", "0xf9e41C21F27AEA8780b39Eca105FfAF328f1879a", "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", "0x0000000000000000000000000000000000000000000000000000000118bdbd02"],
    ["0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", "0xC4F2eC2D2E1631B8A3eB342dcF124f0d1E9C20E1", "0x0000000000000000000000000000000000000000000000000000000118bdbd02"],
  ];
  const example = {
    transactionHash: TX_HASH,
    status: "0x1",
    blockNumber: 60652550,
    gasUsed: "373186",
    logs: rawLogs.map(([address, from, to, data]) => ({ address, topics: [TRANSFER, makeTopic(from), makeTopic(to)], data })),
  };

  const $ = (id) => document.getElementById(id);
  const status = $("status");
  const results = $("results");
  const gateResult = $("gateResult");
  const analysisResult = $("analysisResult");
  const analyzeButton = $("analyze");
  const liveButton = $("runLive");

  function setStatus(message, kind = "") {
    status.textContent = message;
    status.className = `status ${kind}`.trim();
  }

  function cell(label, value) {
    const box = document.createElement("div");
    box.className = "result-cell";
    const title = document.createElement("span");
    title.textContent = label;
    const detail = document.createElement("code");
    detail.textContent = value == null ? "Not included" : String(value);
    box.append(title, detail);
    return box;
  }

  function renderSuccess(body, sourceNote = "Receipt JSON supplied to this demo.") {
    results.hidden = false;
    gateResult.replaceChildren();
    analysisResult.replaceChildren();
    const badgeLine = document.createElement("p");
    badgeLine.className = "status ok";
    badgeLine.textContent = `Testnet badge check passed for ${body.gate.token_address}. This confirms the public registry check, not caller identity or ownership.`;
    gateResult.append(badgeLine);
    const source = document.createElement("p");
    source.className = "muted small";
    source.textContent = sourceNote;
    gateResult.append(source);

    const analysis = body.analysis;
    const grid = document.createElement("div");
    grid.className = "result-grid";
    [
      ["Receipt status", analysis.status],
      ["Transaction hash", analysis.transactionHash],
      ["Block", analysis.blockNumber],
      ["Gas used", analysis.gasUsed],
      ["Log count", analysis.logCount],
      ["ERC-20 transfers", analysis.erc20Transfers?.length ?? 0],
    ].forEach(([label, value]) => grid.append(cell(label, value)));
    analysisResult.append(grid);

    const note = document.createElement("p");
    note.className = "muted small";
    note.textContent = analysis.note || "Transfer values are raw token units; decimals and transaction intent are not inferred.";
    analysisResult.append(note);
    if (Array.isArray(analysis.precisionWarnings) && analysis.precisionWarnings.length) {
      const warning = document.createElement("p");
      warning.className = "warning small";
      warning.textContent = `Precision warning: ${analysis.precisionWarnings.join(" ")}`;
      analysisResult.append(warning);
    }

    const listTitle = document.createElement("h2");
    listTitle.textContent = "Transfers in the supplied logs";
    listTitle.style.marginTop = "20px";
    analysisResult.append(listTitle);
    const transfers = Array.isArray(analysis.erc20Transfers) ? analysis.erc20Transfers : [];
    if (!transfers.length) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "No valid ERC-20 Transfer logs found in this receipt.";
      analysisResult.append(empty);
    }
    transfers.forEach((transfer, index) => {
      const card = document.createElement("div");
      card.className = "transfer";
      const heading = document.createElement("strong");
      heading.textContent = `Transfer ${index + 1}`;
      card.append(heading);
      [["Token", transfer.token], ["From", transfer.from], ["To", transfer.to], ["Raw units", transfer.rawValue]].forEach(([label, value]) => {
        const row = document.createElement("p");
        row.textContent = `${label}: ${value ?? "Not included"}`;
        card.append(row);
      });
      analysisResult.append(card);
    });
  }

  function renderFailure(message) {
    results.hidden = false;
    gateResult.replaceChildren();
    analysisResult.replaceChildren();
    const error = document.createElement("p");
    error.className = "status error";
    error.textContent = message;
    gateResult.append(error);
  }

  async function runLiveFlow() {
    const transactionHash = $("transactionHash").value.trim();
    const tokenAddress = $("tokenAddress").value.trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) {
      setStatus("Enter a valid 0x-prefixed 32-byte Celo transaction hash.", "error");
      return;
    }
    if (!tokenAddress) {
      setStatus("Enter a Concordium Testnet token address.", "error");
      return;
    }

    results.hidden = true;
    liveButton.disabled = true;
    analyzeButton.disabled = true;
    $("resetExample").disabled = true;
    setStatus("Fetching the complete receipt from Celo Mainnet…");
    try {
      const receiptResponse = await fetch("/api/celo/receipt", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ transaction_hash: transactionHash }),
      });
      const fetched = await receiptResponse.json().catch(() => ({}));
      if (!receiptResponse.ok) throw new Error(fetched.error || `Celo receipt lookup failed (HTTP ${receiptResponse.status}).`);
      const receipt = fetched.receipt;
      if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) || !Array.isArray(receipt.logs)) {
        throw new Error("Celo Mainnet did not return a complete receipt.");
      }
      if (receipt.transactionHash?.toLowerCase() !== transactionHash.toLowerCase()) {
        throw new Error("The returned receipt hash did not match the transaction entered.");
      }
      $("receipt").value = JSON.stringify(receipt, null, 2);

      setStatus("Full receipt fetched; checking the current Concordium Testnet badge…");
      const gateResponse = await fetch("/api/verified/analyze-receipt", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token_address: tokenAddress, receipt }),
      });
      const body = await gateResponse.json().catch(() => ({}));
      if (!gateResponse.ok) {
        const message = gateResponse.status === 403
          ? "Badge check did not pass; this route did not analyze the receipt."
          : body.error || `Badge-gated analysis failed (HTTP ${gateResponse.status}); the fetched receipt remains in the box.`;
        renderFailure(message);
        setStatus("No analysis returned.", "error");
        return;
      }
      renderSuccess(body, `Complete receipt fetched from Celo Mainnet for ${transactionHash}.`);
      setStatus("Live receipt fetched; Testnet badge passed; analysis returned.", "ok");
    } catch (error) {
      renderFailure(error instanceof Error ? error.message : "The live receipt flow failed.");
      setStatus("Live flow stopped; no analysis was returned.", "error");
    } finally {
      liveButton.disabled = false;
      analyzeButton.disabled = false;
      $("resetExample").disabled = false;
    }
  }

  async function run() {
    setStatus("");
    results.hidden = true;
    const tokenAddress = $("tokenAddress").value.trim();
    let receipt;
    try {
      receipt = JSON.parse($("receipt").value);
      if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) || !Array.isArray(receipt.logs)) {
        throw new Error("Use a receipt object with a logs array.");
      }
    } catch (error) {
      setStatus(error instanceof SyntaxError ? "Receipt JSON is not valid yet." : error.message, "error");
      return;
    }
    if (!tokenAddress) {
      setStatus("Enter a Concordium Testnet token address.", "error");
      return;
    }

    analyzeButton.disabled = true;
    $("resetExample").disabled = true;
    setStatus("Checking the current public Concordium Testnet badge…");
    try {
      const response = await fetch("/api/verified/analyze-receipt", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token_address: tokenAddress, receipt }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = response.status === 403
          ? "Badge check did not pass; this route did not analyze the receipt."
          : body.error || `The request failed (HTTP ${response.status}); receipt was not analyzed.`;
        renderFailure(message);
        setStatus("No analysis returned.", "error");
        return;
      }
      renderSuccess(body);
      setStatus("Badge check passed; receipt analysis returned.", "ok");
    } catch {
      renderFailure("Could not reach the service. The receipt was not analyzed by this request.");
      setStatus("Request failed; check your connection and try again.", "error");
    } finally {
      analyzeButton.disabled = false;
      $("resetExample").disabled = false;
    }
  }

  function loadExample() {
    $("transactionHash").value = TX_HASH;
    $("tokenAddress").value = "JyP9UR4v2wZp4QAadLqUB";
    $("receipt").value = JSON.stringify(example, null, 2);
    results.hidden = true;
    gateResult.replaceChildren();
    analysisResult.replaceChildren();
    setStatus("Bundled selected-log example loaded.");
  }

  const x402Availability = $("x402Availability");
  const x402Button = $("runX402Demo");
  const x402Result = $("x402Result");

  async function loadX402Status() {
    try {
      const response = await fetch("/api/x402/demo-status", { cache: "no-store" });
      const body = await response.json();
      if (!response.ok || body.enabled !== true) {
        x402Availability.textContent = "Disabled by default. The badge-check demo above is separate.";
        return;
      }
      x402Availability.textContent = "Local simulation enabled. This uses synthetic terms and does not make a payment.";
      x402Button.disabled = false;
    } catch {
      x402Availability.textContent = "Could not read local simulation status; x402 demo stays unavailable.";
    }
  }

  x402Button.addEventListener("click", async () => {
    x402Button.disabled = true;
    x402Result.hidden = true;
    x402Availability.textContent = "Running the local 402 challenge and synthetic verification fixture…";
    try {
      const receipt = JSON.parse($("receipt").value);
      const response = await fetch("/api/x402/demo-run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ receipt }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      x402Result.textContent = JSON.stringify(body, null, 2);
      x402Result.hidden = false;
      x402Availability.textContent = "Simulation complete — NOT PAID; no transaction hash exists.";
    } catch (error) {
      x402Availability.textContent = `Simulation unavailable: ${error.message}`;
    } finally {
      x402Button.disabled = false;
    }
  });

  loadX402Status();

  liveButton.addEventListener("click", runLiveFlow);
  analyzeButton.addEventListener("click", run);
  $("resetExample").addEventListener("click", loadExample);
  loadExample();
})();
