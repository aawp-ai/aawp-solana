import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction,
  TransactionInstruction, sendAndConfirmTransaction, Ed25519Program,
  SYSVAR_INSTRUCTIONS_PUBKEY,
} from "@solana/web3.js";
import { readFileSync } from "fs";
import { createHash } from "crypto";
import * as borsh from "borsh";

const PROGRAM_ID = new PublicKey("AAwpAAQSVAZYHvpUW5uz7zxqj7RYTYR6CZvWL9wf4qiS");
const RPC = process.env.SOLANA_RPC || "http://127.0.0.1:8899";
const connection = new Connection(RPC, "confirmed");
const deployerKp = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync("/tmp/sol-deployer.json", "utf8")))
);

// Anchor discriminators: sha256("global:<method_name>")[0..8]
function disc(name) {
  return createHash("sha256").update(`global:${name}`).digest().slice(0, 8);
}

// Account discriminators: sha256("account:<TypeName>")[0..8]
function accountDisc(name) {
  return createHash("sha256").update(`account:${name}`).digest().slice(0, 8);
}

function findPda(seeds) {
  return PublicKey.findProgramAddressSync(seeds, PROGRAM_ID);
}

async function main() {
  console.log("=== AAWP Solana Raw Test ===\n");
  console.log("Program:", PROGRAM_ID.toBase58());
  console.log("Deployer:", deployerKp.publicKey.toBase58());
  const bal = await connection.getBalance(deployerKp.publicKey);
  console.log("Balance:", bal / 1e9, "SOL\n");

  // 1. Initialize Factory
  console.log("[1] Initialize Factory...");
  const [factoryPda, factoryBump] = findPda([Buffer.from("factory")]);
  const initData = disc("initialize_factory");

  try {
    const ix = new TransactionInstruction({
      keys: [
        { pubkey: factoryPda, isSigner: false, isWritable: true },
        { pubkey: deployerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM_ID,
      data: initData,
    });
    const tx = new Transaction().add(ix);
    const sig = await sendAndConfirmTransaction(connection, tx, [deployerKp]);
    console.log("  ✅ tx:", sig.slice(0, 24) + "...");
  } catch (e) {
    console.log("  ⚠️", e.message?.slice(0, 150));
  }

  // Verify factory state
  const factoryInfo = await connection.getAccountInfo(factoryPda);
  if (factoryInfo) {
    // Skip 8-byte discriminator, read owner (32) + identity (32) + paused (1) + total_wallets (8) + bump (1)
    const data = factoryInfo.data;
    const owner = new PublicKey(data.slice(8, 40));
    const paused = data[72] === 1;
    const totalWallets = Number(data.readBigUInt64LE(73));
    console.log("  Owner:", owner.toBase58());
    console.log("  Paused:", paused, "| Total:", totalWallets);
  }

  // 2. Approve Binary
  console.log("\n[2] Approve Binary...");
  const binaryHash = createHash("sha256").update("aawp-core-test-v1").digest();
  const [binaryPda] = findPda([Buffer.from("binary"), binaryHash]);

  const approveData = Buffer.concat([disc("approve_binary"), binaryHash]);
  try {
    const ix = new TransactionInstruction({
      keys: [
        { pubkey: factoryPda, isSigner: false, isWritable: false },
        { pubkey: binaryPda, isSigner: false, isWritable: true },
        { pubkey: deployerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM_ID,
      data: approveData,
    });
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [deployerKp]);
    console.log("  ✅ Binary approved. tx:", sig.slice(0, 24) + "...");
  } catch (e) {
    console.log("  ❌", e.message?.slice(0, 200));
    if (e.logs) console.log("  Logs:", e.logs.slice(-3).join("\n    "));
  }

  // 3. Commit
  console.log("\n[3] Commit...");
  const aiSignerKp = Keypair.generate();
  const guardianKp = Keypair.generate();
  const nonce = Buffer.alloc(32);
  nonce.writeUInt32BE(1, 28);
  const entropy = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));

  const innerHash = createHash("sha256")
    .update(Buffer.concat([aiSignerKp.publicKey.toBuffer(), binaryHash, guardianKp.publicKey.toBuffer(), nonce]))
    .digest();
  const blindHash = createHash("sha256")
    .update(Buffer.concat([innerHash, entropy]))
    .digest();

  const [commitPda] = findPda([Buffer.from("commit"), blindHash]);
  const commitData = Buffer.concat([disc("commit"), blindHash]);

  try {
    const ix = new TransactionInstruction({
      keys: [
        { pubkey: factoryPda, isSigner: false, isWritable: false },
        { pubkey: commitPda, isSigner: false, isWritable: true },
        { pubkey: deployerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM_ID,
      data: commitData,
    });
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [deployerKp]);
    console.log("  ✅ Committed. tx:", sig.slice(0, 24) + "...");
  } catch (e) {
    console.log("  ❌", e.message?.slice(0, 200));
    if (e.logs) console.log("  Logs:", e.logs.slice(-3).join("\n    "));
  }

  // 4. Wait for reveal delay
  console.log("\n[4] Waiting 3s for reveal delay...");
  await new Promise(r => setTimeout(r, 3000));

  // 5. Reveal & Create Wallet
  console.log("[5] Reveal & Create Wallet...");
  const [walletPda] = findPda([Buffer.from("wallet"), aiSignerKp.publicKey.toBuffer()]);
  const [noncePda] = findPda([Buffer.from("nonce"), aiSignerKp.publicKey.toBuffer(), nonce]);

  // Build Ed25519 signature instruction
  const ed25519Ix = Ed25519Program.createInstructionWithPrivateKey({
    privateKey: aiSignerKp.secretKey,
    message: innerHash,
  });

  // Build reveal instruction data
  const revealData = Buffer.concat([
    disc("reveal_and_create_wallet"),
    aiSignerKp.publicKey.toBuffer(),       // ai_signer
    binaryHash,                              // binary_hash
    guardianKp.publicKey.toBuffer(),         // guardian
    nonce,                                   // nonce
    entropy,                                 // entropy
    Buffer.alloc(64),                        // signature placeholder (verified via ed25519 ix)
  ]);

  // Find binary approval bump
  const [, binaryBump] = findPda([Buffer.from("binary"), binaryHash]);

  try {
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
        // Optional identity accounts — pass program ID as None sentinel
        { pubkey: PROGRAM_ID, isSigner: false, isWritable: false },  // identity_registry (None)
        { pubkey: PROGRAM_ID, isSigner: false, isWritable: false },  // identity_token (None)
      ],
      programId: PROGRAM_ID,
      data: revealData,
    });

    const tx = new Transaction();
    tx.add(ed25519Ix);
    tx.add(revealIx);
    const sig = await sendAndConfirmTransaction(connection, tx, [deployerKp]);
    console.log("  ✅ Wallet created! tx:", sig.slice(0, 24) + "...");
    console.log("  Wallet PDA:", walletPda.toBase58());
    console.log("  AI Signer:", aiSignerKp.publicKey.toBase58());
    console.log("  Guardian:", guardianKp.publicKey.toBase58());
  } catch (e) {
    console.log("  ❌ Reveal error:", e.message?.slice(0, 300));
    if (e.logs) console.log("  Logs:\n    " + e.logs.slice(-8).join("\n    "));
  }

  // 6. Verify wallet state
  const walletInfo = await connection.getAccountInfo(walletPda);
  if (walletInfo) {
    const d = walletInfo.data;
    const aiSigner = new PublicKey(d.slice(8, 40));
    const guardian = new PublicKey(d.slice(40, 72));
    const nonceCounter = Number(d.readBigUInt64LE(104));
    console.log("\n[6] Wallet State:");
    console.log("  AI Signer:", aiSigner.toBase58());
    console.log("  Guardian:", guardian.toBase58());
    console.log("  Nonce Counter:", nonceCounter);
  } else {
    console.log("\n[6] Wallet not created (PDA empty)");
  }

  // 7. Execute (SOL transfer)
  if (walletInfo) {
    console.log("\n[7] Execute SOL Transfer...");
    // Fund wallet
    const fundTx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: deployerKp.publicKey,
        toPubkey: walletPda,
        lamports: 1_000_000_000,
      })
    );
    await sendAndConfirmTransaction(connection, fundTx, [deployerKp]);
    console.log("  Funded wallet with 1 SOL");

    const destKp = Keypair.generate();
    const execData = Buffer.concat([
      disc("execute"),
      Buffer.alloc(8), // amount u64 LE = 500_000_000
      Buffer.alloc(4), // data vec length = 0
    ]);
    execData.writeBigUInt64LE(500_000_000n, 8);
    execData.writeUInt32LE(0, 16);

    try {
      const execIx = new TransactionInstruction({
        keys: [
          { pubkey: walletPda, isSigner: false, isWritable: true },
          { pubkey: aiSignerKp.publicKey, isSigner: true, isWritable: false },
          { pubkey: destKp.publicKey, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        programId: PROGRAM_ID,
        data: execData,
      });
      const sig = await sendAndConfirmTransaction(
        connection, new Transaction().add(execIx), [deployerKp, aiSignerKp]
      );
      console.log("  ✅ Transferred 0.5 SOL. tx:", sig.slice(0, 24) + "...");
      const destBal = await connection.getBalance(destKp.publicKey);
      console.log("  Dest balance:", destBal / 1e9, "SOL");
    } catch (e) {
      console.log("  ❌ Execute error:", e.message?.slice(0, 300));
      if (e.logs) console.log("  Logs:\n    " + e.logs.slice(-5).join("\n    "));
    }
  }

  // 8. Guardian Recovery
  if (walletInfo) {
    console.log("\n[8] Guardian Recovery...");
    const newSignerKp = Keypair.generate();
    const recoverData = Buffer.concat([
      disc("recover"),
      newSignerKp.publicKey.toBuffer(),
    ]);

    try {
      const recoverIx = new TransactionInstruction({
        keys: [
          { pubkey: walletPda, isSigner: false, isWritable: true },
          { pubkey: guardianKp.publicKey, isSigner: true, isWritable: false },
        ],
        programId: PROGRAM_ID,
        data: recoverData,
      });
      const sig = await sendAndConfirmTransaction(
        connection, new Transaction().add(recoverIx), [deployerKp, guardianKp]
      );
      console.log("  ✅ Recovered. New signer:", newSignerKp.publicKey.toBase58().slice(0, 16) + "...");
      console.log("  tx:", sig.slice(0, 24) + "...");
    } catch (e) {
      console.log("  ❌ Recovery error:", e.message?.slice(0, 300));
      if (e.logs) console.log("  Logs:\n    " + e.logs.slice(-5).join("\n    "));
    }
  }

  // ═══════════════════════════════════
  // Identity Tests
  // ═══════════════════════════════════

  // 9. Initialize Identity Registry
  console.log("\n[9] Initialize Identity Registry...");
  const [identityPda] = findPda([Buffer.from("identity")]);
  const initIdData = disc("initialize_identity");
  try {
    const ix = new TransactionInstruction({
      keys: [
        { pubkey: identityPda, isSigner: false, isWritable: true },
        { pubkey: deployerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM_ID,
      data: initIdData,
    });
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [deployerKp]);
    console.log("  ✅ Identity registry initialized. tx:", sig.slice(0, 24) + "...");
  } catch (e) {
    console.log("  ⚠️ Already initialized or error:", e.message?.slice(0, 150));
  }

  // 10. Set Factory on Identity (governance = deployer)
  console.log("\n[10] Set Factory on Identity...");
  const setFactoryData = Buffer.concat([
    disc("set_factory"),
    factoryPda.toBuffer(),
  ]);
  try {
    const ix = new TransactionInstruction({
      keys: [
        { pubkey: identityPda, isSigner: false, isWritable: true },
        { pubkey: deployerKp.publicKey, isSigner: true, isWritable: false },
      ],
      programId: PROGRAM_ID,
      data: setFactoryData,
    });
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [deployerKp]);
    console.log("  ✅ Factory linked. tx:", sig.slice(0, 24) + "...");
  } catch (e) {
    console.log("  ❌ Error:", e.message?.slice(0, 200));
    if (e.logs) console.log("  Logs:\n    " + e.logs.slice(-5).join("\n    "));
  }

  // 11. Set Identity on Factory (owner = deployer)
  console.log("\n[11] Set Identity on Factory...");
  const setIdData = Buffer.concat([
    disc("set_identity"),
    identityPda.toBuffer(),
  ]);
  try {
    const ix = new TransactionInstruction({
      keys: [
        { pubkey: factoryPda, isSigner: false, isWritable: true },
        { pubkey: deployerKp.publicKey, isSigner: true, isWritable: false },
      ],
      programId: PROGRAM_ID,
      data: setIdData,
    });
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [deployerKp]);
    console.log("  ✅ Identity linked. tx:", sig.slice(0, 24) + "...");
  } catch (e) {
    console.log("  ❌ Error:", e.message?.slice(0, 200));
    if (e.logs) console.log("  Logs:\n    " + e.logs.slice(-5).join("\n    "));
  }

  // 12. Create Wallet WITH identity auto-mint
  console.log("\n[12] Create Wallet with Identity SBT...");
  const aiSigner2 = Keypair.generate();
  const guardian2 = Keypair.generate();
  const nonce2 = Buffer.alloc(32); nonce2.writeUInt32LE(42, 0);
  const entropy2 = Buffer.alloc(32); entropy2.writeUInt32LE(99, 0);

  // Read next_token_id from identity registry
  const idInfo = await connection.getAccountInfo(identityPda);
  const nextTokenId = idInfo ? Number(idInfo.data.readBigUInt64LE(8 + 32 + 32)) : 1;
  console.log("  Next token ID:", nextTokenId);

  const tokenIdBytes = Buffer.alloc(8);
  tokenIdBytes.writeBigUInt64LE(BigInt(nextTokenId));
  const [sbtPda] = findPda([Buffer.from("sbt"), tokenIdBytes]);
  console.log("  SBT PDA:", sbtPda.toBase58());

  const innerHash2 = createHash("sha256").update(
    Buffer.concat([aiSigner2.publicKey.toBuffer(), binaryHash, guardian2.publicKey.toBuffer(), nonce2])
  ).digest();
  const blindHash2 = createHash("sha256").update(Buffer.concat([innerHash2, entropy2])).digest();

  // Commit
  const [commitPda2] = findPda([Buffer.from("commit"), blindHash2]);
  const commitData2 = Buffer.concat([disc("commit"), blindHash2]);
  try {
    const ix = new TransactionInstruction({
      keys: [
        { pubkey: factoryPda, isSigner: false, isWritable: false },
        { pubkey: commitPda2, isSigner: false, isWritable: true },
        { pubkey: deployerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM_ID,
      data: commitData2,
    });
    await sendAndConfirmTransaction(connection, new Transaction().add(ix), [deployerKp]);
    console.log("  ✅ Committed");
  } catch (e) {
    console.log("  ❌ Commit:", e.message?.slice(0, 150));
  }

  // Wait
  console.log("  Waiting 3s...");
  await new Promise(r => setTimeout(r, 3000));

  // Reveal with identity
  const [walletPda2] = findPda([Buffer.from("wallet"), aiSigner2.publicKey.toBuffer()]);
  const [noncePda2] = findPda([Buffer.from("nonce"), aiSigner2.publicKey.toBuffer(), nonce2]);

  const ed25519Ix2 = Ed25519Program.createInstructionWithPrivateKey({
    privateKey: aiSigner2.secretKey,
    message: innerHash2,
  });

  const revealData2 = Buffer.concat([
    disc("reveal_and_create_wallet"),
    aiSigner2.publicKey.toBuffer(),
    binaryHash,
    guardian2.publicKey.toBuffer(),
    nonce2, entropy2,
    Buffer.alloc(64),
  ]);

  try {
    const revealIx = new TransactionInstruction({
      keys: [
        { pubkey: factoryPda, isSigner: false, isWritable: true },
        { pubkey: binaryPda, isSigner: false, isWritable: false },
        { pubkey: commitPda2, isSigner: false, isWritable: true },
        { pubkey: walletPda2, isSigner: false, isWritable: true },
        { pubkey: noncePda2, isSigner: false, isWritable: true },
        { pubkey: deployerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        // Identity accounts (Some)
        { pubkey: identityPda, isSigner: false, isWritable: true },
        { pubkey: sbtPda, isSigner: false, isWritable: true },
      ],
      programId: PROGRAM_ID,
      data: revealData2,
    });

    const tx = new Transaction();
    tx.add(ed25519Ix2);
    tx.add(revealIx);
    const sig = await sendAndConfirmTransaction(connection, tx, [deployerKp]);
    console.log("  ✅ Wallet + SBT created! tx:", sig.slice(0, 24) + "...");
    console.log("  Wallet PDA:", walletPda2.toBase58());

    // Verify SBT
    const sbtInfo = await connection.getAccountInfo(sbtPda);
    if (sbtInfo) {
      const sd = sbtInfo.data;
      const tokenId = Number(sd.readBigUInt64LE(8));
      const sbtWallet = new PublicKey(sd.slice(16, 48));
      const locked = sd[56] === 1;
      console.log("  SBT Token ID:", tokenId);
      console.log("  SBT Wallet:", sbtWallet.toBase58());
      console.log("  Soulbound:", locked ? "✅ YES" : "❌ NO");
    } else {
      console.log("  ❌ SBT not found");
    }
  } catch (e) {
    console.log("  ❌ Reveal error:", e.message?.slice(0, 300));
    if (e.logs) console.log("  Logs:\n    " + e.logs.slice(-8).join("\n    "));
  }

  console.log("\n=== All Tests Complete ===");
}

main().catch(console.error);
