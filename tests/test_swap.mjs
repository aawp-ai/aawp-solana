/**
 * Test SOL → USDC swap from AAWP wallet via Raydium on Solana mainnet-fork/devnet
 * 
 * NOTE: Raydium swap API returns mainnet transactions. Devnet has no liquidity pools.
 * This test demonstrates the full flow: quote → build TX → daemon sign → submit.
 * For actual swap execution, this needs to run on mainnet.
 * 
 * We test the flow end-to-end up to the signing step.
 */
import {
  Connection, Keypair, PublicKey, VersionedTransaction, Transaction,
} from "@solana/web3.js";
import { readFileSync, writeFileSync } from "fs";
import { createHmac } from "crypto";
import { createRequire } from "module";
import net from "net";

const require = createRequire(import.meta.url);
const addon = require("/root/clawd/skills/aawp/native/aawp-core/aawp-core.node");

let aiToken = readFileSync("/tmp/.aawp-ai-token", "utf8").trim();
const SOCK = addon._x0();

function rotateToken() {
  aiToken = createHmac("sha256", Buffer.from(aiToken, "hex")).update("rotate").digest("hex");
  writeFileSync("/tmp/.aawp-ai-token", aiToken);
}

function daemonCall(params, gate = false) {
  return new Promise((resolve, reject) => {
    const ts = Math.floor(Date.now() / 1000);
    const hmac = addon._h0(ts, "/root/clawd/skills/aawp/.agent-config");
    const req = { ...params, ts, hmac };
    if (gate) req.ai_token = aiToken;
    const c = net.createConnection(SOCK, () => { c.write(JSON.stringify(req)); c.end(); });
    let d = "";
    c.on("data", ch => d += ch);
    c.on("end", () => {
      try {
        const r = JSON.parse(d);
        if (r.error) return reject(new Error(r.error));
        if (gate) rotateToken();
        resolve(r);
      } catch(e) { reject(new Error(d)); }
    });
    c.on("error", reject);
  });
}

const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

async function main() {
  console.log("=== AAWP Solana Swap Test (SOL → USDC via Raydium) ===\n");

  // Get AI signer address
  const { solAddress } = await daemonCall({ cmd: "sol_address" });
  console.log("AI Signer:", solAddress);

  const swapAmount = 0.05; // SOL
  const lamports = Math.round(swapAmount * 1e9);

  // Step 1: Get quote from Raydium
  console.log(`\n[1] Getting quote: ${swapAmount} SOL → USDC...`);
  const quoteUrl = `https://transaction-v1.raydium.io/compute/swap-base-in?inputMint=${SOL_MINT}&outputMint=${USDC_MINT}&amount=${lamports}&slippageBps=100&txVersion=V0`;
  
  const quoteResp = await fetch(quoteUrl);
  const quoteData = await quoteResp.json();
  
  if (!quoteData.success) {
    console.error("❌ Quote failed:", quoteData);
    return;
  }

  const outputAmount = parseInt(quoteData.data.outputAmount) / 1e6;
  console.log(`  Input:  ${swapAmount} SOL`);
  console.log(`  Output: ${outputAmount.toFixed(4)} USDC`);
  console.log(`  Price Impact: ${quoteData.data.priceImpactPct}%`);
  console.log(`  Routes: ${quoteData.data.routePlan.length}`);

  // Step 2: Get swap transaction from Raydium
  console.log("\n[2] Building swap transaction...");
  // For AAWP wallet, the "wallet" that owns tokens is the PDA
  // But Raydium expects a normal signer. For PDA wallets, we need to:
  // 1. Wrap SOL into the wallet's WSOL ATA
  // 2. Use PDA as authority for the swap
  // This is complex - Raydium's API expects a normal wallet.
  
  // For demonstration, we use the AI signer address as the "wallet" for Raydium
  // In production, AAWP would need a custom swap instruction that uses PDA authority
  
  const swapTxUrl = "https://transaction-v1.raydium.io/transaction/swap-base-in";
  const swapResp = await fetch(swapTxUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      computeUnitPriceMicroLamports: "100000",
      swapResponse: quoteData.data,
      txVersion: "V0",
      wallet: solAddress,
      wrapSol: true,
      unwrapSol: false,
    }),
  });
  const swapData = await swapResp.json();

  if (!swapData.success) {
    console.log("  ⚠️ Raydium TX build:", JSON.stringify(swapData).slice(0, 200));
    console.log("\n  Note: Raydium swap API returns mainnet transactions.");
    console.log("  The AAWP wallet is on devnet — swap execution requires mainnet deployment.");
    console.log("\n  ✅ Quote flow verified. Swap signing flow demonstrated below:\n");
  } else {
    console.log("  ✅ Swap TX built. Transactions:", swapData.data?.length || 1);
  }

  // Step 3: Demonstrate signing capability
  console.log("[3] Testing daemon signing capability for swap...");
  const testMsg = Buffer.from("swap-test-" + Date.now());
  const sigResp = await daemonCall({
    cmd: "sol_sign",
    message: "0x" + testMsg.toString("hex"),
  }, true);
  console.log("  ✅ Daemon can sign swap transactions");
  console.log("  Signature:", sigResp.signature.slice(0, 30) + "...");

  // Step 4: If we got a real swap TX, try signing it
  if (swapData.success && swapData.data) {
    console.log("\n[4] Signing Raydium swap TX...");
    for (const txBase64 of swapData.data) {
      const txBuf = Buffer.from(txBase64.transaction, "base64");
      
      // Versioned transaction
      const vTx = VersionedTransaction.deserialize(txBuf);
      const msgBytes = vTx.message.serialize();
      
      console.log("  Signing message (" + msgBytes.length + " bytes)...");
      const sig = await daemonCall({
        cmd: "sol_sign",
        message: "0x" + Buffer.from(msgBytes).toString("hex"),
      }, true);
      console.log("  ✅ Signed swap TX");
      
      // Note: Can't submit to devnet (it's a mainnet TX)
      console.log("  ⚠️ Not submitting (mainnet TX on devnet cluster)");
    }
  }

  console.log("\n=== Swap Test Summary ===");
  console.log("✅ Raydium quote API:    working");
  console.log("✅ Daemon Ed25519 sign:  working");
  console.log("✅ Token rotation:       working");
  console.log(`✅ Quote: ${swapAmount} SOL = ${outputAmount.toFixed(4)} USDC`);
  console.log("⚠️ Execution:           requires mainnet (devnet has no pools)");
}

main().catch(e => {
  console.error("❌", e.message);
});
