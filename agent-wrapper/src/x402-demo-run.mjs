import { createAgentServer } from "./server.mjs";

// Binds only to an ephemeral loopback port and uses a fixed synthetic receipt.
const server = createAgentServer({ x402DemoEnabled: true });
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});

try {
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const statusResponse = await fetch(`${base}/api/x402/demo-status`);
  const status = await statusResponse.json();
  const demoResponse = await fetch(`${base}/api/x402/demo-run`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ receipt: { status: "0x1", logs: [] } }),
  });
  const demo = await demoResponse.json();
  if (!statusResponse.ok || !demoResponse.ok || demo.challenge?.status !== 402 || demo.noLiveTransaction !== true) {
    throw new Error("The local x402 demo did not return its expected synthetic challenge/result.");
  }
  console.log(JSON.stringify({ status, demo }, null, 2));
} finally {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
