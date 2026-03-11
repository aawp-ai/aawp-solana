/**
 * Test SOL transfer from AAWP wallet PDA via daemon signing
 */
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction,
  TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";
import { readFileSync, writeFileSync } from "fs";
import { createHash, createHmac } from "crypto";
import { createRequire } from "module";
import net from "net";

const require = createRequire(import.meta.url);
const addon = require("/root/clawd/skills/aawp/native/aawp-core/aawp-core.node");

const PROGRAM_ID = new PublicKey("AAwpAAQSVAZYHvpUW5uz7zxqj7RYTYR6CZvWL9wf4qiS");
const RPC = "https://api.devnet.solana.com";
const connection = new Connection(RPC, "confirmed");

const deployerKp = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync("/tmp/sol-deployer.json", "utf8")))
);

let aiToken = readFileSync("/tmp/.aawp-ai-token", "utf8").trim();
const SOCK = addon._x0();

function rotateToken() {
  aiToken = createHmac("sha256", Buffer.from(aiToken, "hex")).update("rotate").digest("hex");
  writeFileSync("/tmp/.aawp-ai-token", aiToken);
}

function disc(name) {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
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

async function main() {
  console.log("=== AAWP Solana Transfer Test ===\n");

  const { solAddress } = await daemonCall({ cmd: "sol_address" });
  const aiSignerPubkey = new PublicKey(solAddress);
  const [walletPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("wallet"), aiSignerPubkey.toBuffer()], PROGRAM_ID
  );

  const walletBal = await connection.getBalance(walletPda);
  console.log("Wallet PDA:", walletPda.toBase58());
  console.log("Balance:   ", walletBal / 1e9, "SOL");

  // Create a random destination
  const destKp = Keypair.generate();
  const transferAmount = 0.1; // SOL
  const lamports = Math.round(transferAmount * 1e9);
  console.log("\nTransferring", transferAmount, "SOL to", destKp.publicKey.toBase58().slice(0, 16) + "...");

  // Build execute instruction
  const execData = Buffer.alloc(20);
  disc("execute").copy(execData, 0);
  execData.writeBigUInt64LE(BigInt(lamports), 8);
  execData.writeUInt32LE(0, 16); // empty data

  const ix = new TransactionInstruction({
    keys: [
      { pubkey: walletPda, isSigner: false, isWritable: true },
      { pubkey: aiSignerPubkey, isSigner: true, isWritable: false },
      { pubkey: destKp.publicKey, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM_ID,
    data: execData,
  });

  const tx = new Transaction().add(ix);
  const { blockhash } = await connection.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.feePayer = deployerKp.publicKey;
  tx.partialSign(deployerKp);

  // Sign with daemon
  const msgBytes = tx.serializeMessage();
  console.log("Signing TX message (" + msgBytes.length + " bytes)...");

  const sigResp = await daemonCall({
    cmd: "sol_sign",
    message: "0x" + Buffer.from(msgBytes).toString("hex"),
  }, true);
  const aiSig = Buffer.from(sigResp.signature.replace("0x", ""), "hex");
  tx.addSignature(aiSignerPubkey, aiSig);

  // Submit
  console.log("Submitting...");
  const rawTx = tx.serialize();
  const txSig = await connection.sendRawTransaction(rawTx);
  await connection.confirmTransaction(txSig, "confirmed");

  const destBal = await connection.getBalance(destKp.publicKey);
  const newWalletBal = await connection.getBalance(walletPda);

  console.log("\n✅ Transfer complete!");
  console.log("  tx:", txSig);
  console.log("  Dest balance:", destBal / 1e9, "SOL");
  console.log("  Wallet balance:", newWalletBal / 1e9, "SOL");
  console.log("  Explorer: https://explorer.solana.com/tx/" + txSig + "?cluster=devnet");
}

main().catch(e => {
  console.error("❌", e.message);
  if (e.logs) console.error("Logs:\n  " + e.logs.slice(-5).join("\n  "));
});
