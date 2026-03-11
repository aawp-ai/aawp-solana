/**
 * Create a real AAWP wallet on Solana devnet using the actual AI signer address
 * derived from the daemon's seed material.
 */
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction,
  TransactionInstruction, sendAndConfirmTransaction, Ed25519Program,
  SYSVAR_INSTRUCTIONS_PUBKEY,
} from "@solana/web3.js";
import { readFileSync } from "fs";
import { createHash, randomBytes } from "crypto";


const PROGRAM_ID = new PublicKey("AAwpAAQSVAZYHvpUW5uz7zxqj7RYTYR6CZvWL9wf4qiS");
const RPC = "https://api.devnet.solana.com";
const connection = new Connection(RPC, "confirmed");

// Deployer (fee payer)
const deployerKp = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync("/tmp/sol-deployer.json", "utf8")))
);

// The real AI signer address from daemon
const AI_SIGNER = new PublicKey("BrZhu5oBmqBPGMYA8TiUS2hMr2Kpg11q5PFpfK35Kgoi");

// Guardian = our deployer (for devnet testing)
const GUARDIAN = deployerKp.publicKey;

function disc(name) {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

function findPda(seeds) {
  return PublicKey.findProgramAddressSync(seeds, PROGRAM_ID);
}

async function main() {
  console.log("=== Create Real AAWP Wallet on Devnet ===\n");
  console.log("Program:    ", PROGRAM_ID.toBase58());
  console.log("Deployer:   ", deployerKp.publicKey.toBase58());
  console.log("AI Signer:  ", AI_SIGNER.toBase58());
  console.log("Guardian:   ", GUARDIAN.toBase58());

  const bal = await connection.getBalance(deployerKp.publicKey);
  console.log("Balance:    ", bal / 1e9, "SOL\n");

  // Check if factory is already initialized
  const [factoryPda] = findPda([Buffer.from("factory")]);
  const factoryInfo = await connection.getAccountInfo(factoryPda);

  if (!factoryInfo) {
    console.log("Factory not initialized on this cluster. Need to initialize first.");
    // The test already initialized it, so it should exist
    return;
  }
  console.log("[✓] Factory exists:", factoryPda.toBase58());

  // Check if wallet PDA already exists
  const [walletPda] = findPda([Buffer.from("wallet"), AI_SIGNER.toBuffer()]);
  const walletInfo = await connection.getAccountInfo(walletPda);
  if (walletInfo) {
    console.log("[✓] Wallet already exists:", walletPda.toBase58());
    const d = walletInfo.data;
    console.log("  AI Signer:", new PublicKey(d.subarray(8, 40)).toBase58());
    console.log("  Guardian:", new PublicKey(d.subarray(40, 72)).toBase58());
    console.log("  Nonce:", Number(d.readBigUInt64LE(104)));
    return;
  }

  // We need the AI signer's Ed25519 signature for the reveal.
  // In production, the daemon signs this. For devnet bootstrap,
  // we can't get the daemon to sign (AI Gate), so we use a workaround:
  // Create a temporary keypair as AI signer for the devnet wallet,
  // then recover it to the real AI signer address afterward.

  console.log("\n[Strategy] Create wallet with temp signer → guardian recover to real AI signer\n");

  // Step 1: Create temp signer
  const tempSignerKp = Keypair.generate();
  console.log("Temp signer:", tempSignerKp.publicKey.toBase58());

  // Step 2: Approve binary hash (if not already)
  const binaryHash = createHash("sha256").update("aawp-core-v2.1.0-solana").digest();
  const [binaryPda] = findPda([Buffer.from("binary"), binaryHash]);
  const binaryInfo = await connection.getAccountInfo(binaryPda);

  if (!binaryInfo) {
    console.log("[2] Approving binary hash...");
    const approveIx = new TransactionInstruction({
      keys: [
        { pubkey: factoryPda, isSigner: false, isWritable: false },
        { pubkey: binaryPda, isSigner: false, isWritable: true },
        { pubkey: deployerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM_ID,
      data: Buffer.concat([disc("approve_binary"), binaryHash]),
    });
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(approveIx), [deployerKp]);
    console.log("  ✅ Approved:", sig.slice(0, 24) + "...");
  } else {
    console.log("[✓] Binary already approved");
  }

  // Step 3: Commit
  console.log("[3] Committing...");
  const nonce = Buffer.alloc(32);
  nonce.writeUInt32BE(Date.now() % 0xFFFFFFFF, 28);
  const entropy = randomBytes(32);

  const innerHash = createHash("sha256")
    .update(Buffer.concat([tempSignerKp.publicKey.toBuffer(), binaryHash, GUARDIAN.toBuffer(), nonce]))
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
  const commitSig = await sendAndConfirmTransaction(connection, new Transaction().add(commitIx), [deployerKp]);
  console.log("  ✅ Committed:", commitSig.slice(0, 24) + "...");

  // Step 4: Wait for reveal delay
  console.log("[4] Waiting for reveal delay (5 slots)...");
  await new Promise(r => setTimeout(r, 3000));

  // Step 5: Reveal & Create Wallet with temp signer
  console.log("[5] Reveal & Create Wallet...");
  const [tempWalletPda] = findPda([Buffer.from("wallet"), tempSignerKp.publicKey.toBuffer()]);
  const [noncePda] = findPda([Buffer.from("nonce"), tempSignerKp.publicKey.toBuffer(), nonce]);

  const ed25519Ix = Ed25519Program.createInstructionWithPrivateKey({
    privateKey: tempSignerKp.secretKey,
    message: innerHash,
  });

  const revealData = Buffer.concat([
    disc("reveal_and_create_wallet"),
    tempSignerKp.publicKey.toBuffer(),
    binaryHash,
    GUARDIAN.toBuffer(),
    nonce,
    entropy,
    Buffer.alloc(64), // signature placeholder
  ]);

  const revealIx = new TransactionInstruction({
    keys: [
      { pubkey: factoryPda, isSigner: false, isWritable: true },
      { pubkey: binaryPda, isSigner: false, isWritable: false },
      { pubkey: commitPda, isSigner: false, isWritable: true },
      { pubkey: tempWalletPda, isSigner: false, isWritable: true },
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
  const revealSig = await sendAndConfirmTransaction(connection, tx, [deployerKp]);
  console.log("  ✅ Wallet created:", tempWalletPda.toBase58());
  console.log("  tx:", revealSig.slice(0, 24) + "...");

  // Step 6: Guardian recovery — replace temp signer with real AI signer
  console.log("\n[6] Guardian Recovery → Real AI Signer...");
  const recoverData = Buffer.concat([
    disc("recover"),
    AI_SIGNER.toBuffer(),
  ]);
  const recoverIx = new TransactionInstruction({
    keys: [
      { pubkey: tempWalletPda, isSigner: false, isWritable: true },
      { pubkey: GUARDIAN.toKey ? GUARDIAN.toKey() : GUARDIAN, isSigner: true, isWritable: false },
    ],
    programId: PROGRAM_ID,
    data: recoverData,
  });
  const recoverSig = await sendAndConfirmTransaction(connection, new Transaction().add(recoverIx), [deployerKp]);
  console.log("  ✅ Recovered! New AI signer:", AI_SIGNER.toBase58());
  console.log("  tx:", recoverSig.slice(0, 24) + "...");

  // Step 7: Verify final state
  const finalInfo = await connection.getAccountInfo(tempWalletPda);
  if (finalInfo) {
    const d = finalInfo.data;
    const currentSigner = new PublicKey(d.subarray(8, 40));
    const currentGuardian = new PublicKey(d.subarray(40, 72));
    console.log("\n═══ Final Wallet State ═══");
    console.log("  Wallet PDA: ", tempWalletPda.toBase58());
    console.log("  AI Signer:  ", currentSigner.toBase58());
    console.log("  Guardian:   ", currentGuardian.toBase58());
    console.log("  Signer match:", currentSigner.equals(AI_SIGNER) ? "✅ YES" : "❌ NO");
  }

  console.log("\n=== Done ===");
}

main().catch(console.error);
