/**
 * Create AAWP wallet on Solana devnet using daemon's real AI signer.
 */
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction,
  TransactionInstruction, sendAndConfirmTransaction, Ed25519Program,
  SYSVAR_INSTRUCTIONS_PUBKEY,
} from "@solana/web3.js";
import { readFileSync, writeFileSync } from "fs";
import { createHash, randomBytes, createHmac } from "crypto";
import { createRequire } from "module";
import net from "net";

const require = createRequire(import.meta.url);

const PROGRAM_ID = new PublicKey("AAwpAAQSVAZYHvpUW5uz7zxqj7RYTYR6CZvWL9wf4qiS");
const RPC = "https://api.devnet.solana.com";
const connection = new Connection(RPC, "confirmed");

const deployerKp = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync("/tmp/sol-deployer.json", "utf8")))
);

const addon = require("/root/clawd/skills/aawp/native/aawp-core/aawp-core.node");
let aiToken = readFileSync("/tmp/.aawp-ai-token", "utf8").trim();
const SOCK = addon._x0();

// Rotate token locally (mirrors daemon's HMAC-SHA256 rotate)
function rotateToken() {
  const tokenBytes = Buffer.from(aiToken, "hex");
  const rotated = createHmac("sha256", tokenBytes).update("rotate").digest("hex");
  aiToken = rotated;
  writeFileSync("/tmp/.aawp-ai-token", rotated);
}

function disc(name) {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}
function findPda(seeds) {
  return PublicKey.findProgramAddressSync(seeds, PROGRAM_ID);
}

function daemonCall(params, needsGate = false) {
  return new Promise((resolve, reject) => {
    const ts = Math.floor(Date.now() / 1000);
    const hmac = addon._h0(ts, "/root/clawd/skills/aawp/.agent-config");
    const req = { ...params, ts, hmac };
    if (needsGate) req.ai_token = aiToken;
    const c = net.createConnection(SOCK, () => { c.write(JSON.stringify(req)); c.end(); });
    let d = "";
    c.on("data", chunk => d += chunk);
    c.on("end", () => {
      try {
        const r = JSON.parse(d);
        if (r.error) return reject(new Error(r.error));
        if (needsGate) rotateToken(); // mirror daemon's rotation
        resolve(r);
      } catch(e) { reject(new Error("Bad: " + d)); }
    });
    c.on("error", reject);
  });
}

async function main() {
  console.log("=== Create AAWP Wallet (Daemon Signer) ===\n");

  const { solAddress } = await daemonCall({ cmd: "sol_address" });
  const AI_SIGNER = new PublicKey(solAddress);
  const GUARDIAN = deployerKp.publicKey;

  console.log("AI Signer:  ", AI_SIGNER.toBase58());
  console.log("Guardian:   ", GUARDIAN.toBase58());
  const bal = await connection.getBalance(deployerKp.publicKey);
  console.log("Balance:    ", bal / 1e9, "SOL\n");

  // Check existing
  const [walletPda] = findPda([Buffer.from("wallet"), AI_SIGNER.toBuffer()]);
  const existing = await connection.getAccountInfo(walletPda);
  if (existing) {
    const d = existing.data;
    console.log("✅ Wallet already exists:", walletPda.toBase58());
    console.log("  AI Signer:", new PublicKey(d.subarray(8, 40)).toBase58());
    console.log("  Guardian:", new PublicKey(d.subarray(40, 72)).toBase58());
    return;
  }

  // Factory
  const [factoryPda] = findPda([Buffer.from("factory")]);

  // Approve binary
  const binaryHash = createHash("sha256").update("aawp-core-v2.1.0-solana-daemon").digest();
  const [binaryPda] = findPda([Buffer.from("binary"), binaryHash]);
  if (!(await connection.getAccountInfo(binaryPda))) {
    console.log("[1] Approving binary...");
    const ix = new TransactionInstruction({
      keys: [
        { pubkey: factoryPda, isSigner: false, isWritable: false },
        { pubkey: binaryPda, isSigner: false, isWritable: true },
        { pubkey: deployerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM_ID,
      data: Buffer.concat([disc("approve_binary"), binaryHash]),
    });
    await sendAndConfirmTransaction(connection, new Transaction().add(ix), [deployerKp]);
    console.log("  ✅ Approved");
  }

  // Commit
  console.log("[2] Committing...");
  const nonce = Buffer.alloc(32);
  nonce.writeUInt32BE(Date.now() % 0xFFFFFFFF, 28);
  const entropy = randomBytes(32);

  const innerHash = createHash("sha256")
    .update(Buffer.concat([AI_SIGNER.toBuffer(), binaryHash, GUARDIAN.toBuffer(), nonce]))
    .digest();
  const blindHash = createHash("sha256")
    .update(Buffer.concat([innerHash, entropy]))
    .digest();

  const [commitPda] = findPda([Buffer.from("commit"), blindHash]);
  const commitIx = new TransactionInstruction({
    keys: [
      { pubkey: factoryPda, isSigner: false, isWritable: false },
      { pubkey: commitPda, isSigner: false, isWritable: true },
      { pubkey: deployerKp.publicKey, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM_ID,
    data: Buffer.concat([disc("commit"), blindHash]),
  });
  await sendAndConfirmTransaction(connection, new Transaction().add(commitIx), [deployerKp]);
  console.log("  ✅ Committed");

  // Wait
  console.log("[3] Waiting for reveal delay...");
  await new Promise(r => setTimeout(r, 3000));

  // Sign with daemon
  console.log("[4] Signing with daemon (AI Gate)...");
  const sigResp = await daemonCall({
    cmd: "sol_sign",
    message: "0x" + innerHash.toString("hex"),
  }, true);
  const signature = Buffer.from(sigResp.signature.replace("0x", ""), "hex");
  console.log("  ✅ Signed (" + signature.length + " bytes)");

  // Ed25519 verify instruction
  const ed25519Ix = Ed25519Program.createInstructionWithPublicKey({
    publicKey: AI_SIGNER.toBytes(),
    message: innerHash,
    signature,
  });

  // Reveal
  console.log("[5] Reveal & Create Wallet...");
  const [noncePda] = findPda([Buffer.from("nonce"), AI_SIGNER.toBuffer(), nonce]);

  const revealData = Buffer.concat([
    disc("reveal_and_create_wallet"),
    AI_SIGNER.toBuffer(), binaryHash, GUARDIAN.toBuffer(),
    nonce, entropy, signature,
  ]);

  const revealIx = new TransactionInstruction({
    keys: [
      { pubkey: factoryPda, isSigner: false, isWritable: true },
      { pubkey: binaryPda, isSigner: false, isWritable: false },
      { pubkey: commitPda, isSigner: false, isWritable: true },
      { pubkey: walletPda, isSigner: false, isWritable: true },
      { pubkey: noncePda, isSigner: false, isWritable: true },
      { pubkey: deployerKp.publicKey, isSigner: true, isWritable: true },
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    programId: PROGRAM_ID,
    data: revealData,
  });

  const tx = new Transaction();
  tx.add(ed25519Ix);
  tx.add(revealIx);
  const sig = await sendAndConfirmTransaction(connection, tx, [deployerKp]);

  console.log("\n═══ AAWP Solana Wallet Created ═══");
  console.log("  Wallet PDA: ", walletPda.toBase58());
  console.log("  AI Signer:  ", AI_SIGNER.toBase58());
  console.log("  Guardian:   ", GUARDIAN.toBase58());
  console.log("  tx:         ", sig);
  console.log("  Explorer:    https://explorer.solana.com/address/" + walletPda.toBase58() + "?cluster=devnet");
}

main().catch(e => {
  console.error("❌", e.message);
  if (e.logs) console.error("Logs:\n  " + e.logs.slice(-5).join("\n  "));
});
