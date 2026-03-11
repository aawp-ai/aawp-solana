#!/usr/bin/env node
/**
 * AAWP Solana — Create wallet on mainnet using real AI signer (via daemon)
 */
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction,
         SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY, Ed25519Program,
         sendAndConfirmTransaction } from "@solana/web3.js";
import { createHash, randomBytes } from "crypto";
import { readFileSync } from "fs";
import { createRequire } from "module";

const require_ = createRequire(import.meta.url);
const sol = require_("/root/clawd/skills/aawp/lib/solana.js");

const RPC = process.env.SOLANA_RPC || "https://api.mainnet-beta.solana.com";
const PROGRAM_ID = new PublicKey("AAwpAAQSVAZYHvpUW5uz7zxqj7RYTYR6CZvWL9wf4qiS");
const connection = new Connection(RPC, "confirmed");

const deployerKp = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync("/tmp/sol-deployer.json", "utf8")))
);

const BINARY_HASH = Buffer.from("4b705e5a5a2c601e757aeaedc789db7ffd4d4f2d51e1d787de1e05afa8fc5eaf", "hex");

function disc(name) {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}
function findPda(seeds) {
  return PublicKey.findProgramAddressSync(seeds, PROGRAM_ID);
}

async function main() {
  console.log("=== AAWP Solana Mainnet Wallet Creation ===\n");
  console.log("Program:", PROGRAM_ID.toBase58());
  console.log("Deployer:", deployerKp.publicKey.toBase58());
  console.log("RPC:", RPC);

  const bal = await connection.getBalance(deployerKp.publicKey);
  console.log("Deployer balance:", bal / 1e9, "SOL\n");

  // Get AI signer from daemon (authenticated)
  const aiSignerStr = await sol.getAddress();
  const aiSignerPk = new PublicKey(aiSignerStr);
  console.log("AI Signer:", aiSignerPk.toBase58());

  const signerBal = await connection.getBalance(aiSignerPk);
  console.log("Signer balance:", signerBal / 1e9, "SOL\n");

  const guardianPk = deployerKp.publicKey;
  console.log("Guardian:", guardianPk.toBase58());

  // 1. Init Factory
  console.log("\n[1] Initialize Factory...");
  const [factoryPda] = findPda([Buffer.from("factory")]);
  const factoryInfo = await connection.getAccountInfo(factoryPda);
  if (factoryInfo) {
    console.log("  ✅ Already initialized");
  } else {
    const ix = new TransactionInstruction({
      keys: [
        { pubkey: factoryPda, isSigner: false, isWritable: true },
        { pubkey: deployerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM_ID,
      data: disc("initialize_factory"),
    });
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [deployerKp]);
    console.log("  ✅ tx:", sig);
  }

  // 2. Approve Binary
  console.log("\n[2] Approve Binary...");
  const [binaryPda] = findPda([Buffer.from("binary"), BINARY_HASH]);
  const binaryInfo = await connection.getAccountInfo(binaryPda);
  if (binaryInfo) {
    console.log("  ✅ Already approved");
  } else {
    const ix = new TransactionInstruction({
      keys: [
        { pubkey: factoryPda, isSigner: false, isWritable: false },
        { pubkey: binaryPda, isSigner: false, isWritable: true },
        { pubkey: deployerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      programId: PROGRAM_ID,
      data: Buffer.concat([disc("approve_binary"), BINARY_HASH]),
    });
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [deployerKp]);
    console.log("  ✅ tx:", sig);
  }

  // 3. Commit
  console.log("\n[3] Commit...");
  const nonce = Buffer.alloc(32);
  nonce.writeUInt32BE(1, 28);
  const entropy = Buffer.from(randomBytes(32));

  const innerHash = createHash("sha256")
    .update(Buffer.concat([aiSignerPk.toBuffer(), BINARY_HASH, guardianPk.toBuffer(), nonce]))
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
  console.log("  ✅ tx:", commitSig);

  // 4. Wait
  console.log("\n[4] Waiting 3s for reveal slot delay...");
  await new Promise(r => setTimeout(r, 3000));

  // 5. Sign via daemon
  console.log("\n[5] Signing via daemon (sol_sign)...");
  const sigBytes = await sol.sign(innerHash);
  console.log("  ✅ Signature obtained (" + sigBytes.length + " bytes)");

  // 6. Reveal & Create Wallet
  console.log("\n[6] Reveal & Create Wallet...");
  const [walletPda] = findPda([Buffer.from("wallet"), aiSignerPk.toBuffer()]);
  const [noncePda] = findPda([Buffer.from("nonce"), aiSignerPk.toBuffer(), nonce]);

  const ed25519Ix = Ed25519Program.createInstructionWithPublicKey({
    publicKey: aiSignerPk.toBytes(),
    message: innerHash,
    signature: sigBytes,
  });

  const revealData = Buffer.concat([
    disc("reveal_and_create_wallet"),
    aiSignerPk.toBuffer(),
    BINARY_HASH,
    guardianPk.toBuffer(),
    nonce,
    entropy,
    sigBytes,
  ]);

  // Identity accounts for auto SBT mint
  const [identityPda] = findPda([Buffer.from("identity")]);
  const identityInfo = await connection.getAccountInfo(identityPda);
  let sbtPda = PROGRAM_ID; // None sentinel
  if (identityInfo) {
    const nextTokenId = Number(identityInfo.data.readBigUInt64LE(8 + 32 + 32));
    const tokenIdBytes = Buffer.alloc(8);
    tokenIdBytes.writeBigUInt64LE(BigInt(nextTokenId));
    [sbtPda] = findPda([Buffer.from("sbt"), tokenIdBytes]);
    console.log("  Identity linked, next SBT ID:", nextTokenId);
  }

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
      { pubkey: identityInfo ? identityPda : PROGRAM_ID, isSigner: false, isWritable: true },
      { pubkey: sbtPda, isSigner: false, isWritable: true },
    ],
    programId: PROGRAM_ID,
    data: revealData,
  });

  const tx = new Transaction();
  tx.add(ed25519Ix);
  tx.add(revealIx);
  const revealSig = await sendAndConfirmTransaction(connection, tx, [deployerKp]);
  console.log("  ✅ Wallet created!");
  console.log("  TX:", revealSig);
  console.log("  Wallet PDA:", walletPda.toBase58());
  console.log("  AI Signer:", aiSignerPk.toBase58());
  console.log("  Guardian:", guardianPk.toBase58());

  // 7. Verify
  const walletInfo = await connection.getAccountInfo(walletPda);
  if (walletInfo) {
    console.log("\n[7] ✅ On-chain wallet state verified (" + walletInfo.data.length + " bytes)");
  }

  console.log("\n=== Done ===");
}

main().catch(e => { console.error("Fatal:", e.message); process.exit(1); });
