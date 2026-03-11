import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction, Ed25519Program, SYSVAR_INSTRUCTIONS_PUBKEY } from '@solana/web3.js';
import { readFileSync } from 'fs';
import { createHash } from 'crypto';

const PROGRAM_ID = new PublicKey('AAwpAAQSVAZYHvpUW5uz7zxqj7RYTYR6CZvWL9wf4qiS');
const conn = new Connection(process.env.SOLANA_RPC || 'https://api.devnet.solana.com', 'confirmed');
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync('/tmp/sol-deployer.json','utf8'))));

function disc(name) { return createHash('sha256').update('global:'+name).digest().slice(0,8); }
function findPda(seeds) { return PublicKey.findProgramAddressSync(seeds, PROGRAM_ID); }

const [factoryPda] = findPda([Buffer.from('factory')]);
const [identityPda] = findPda([Buffer.from('identity')]);

async function main() {
  console.log('Balance:', (await conn.getBalance(deployer.publicKey))/1e9, 'SOL');

  // Init identity
  console.log('[9] Init Identity...');
  try {
    const ix = new TransactionInstruction({
      keys: [
        {pubkey: identityPda, isSigner:false, isWritable:true},
        {pubkey: deployer.publicKey, isSigner:true, isWritable:true},
        {pubkey: SystemProgram.programId, isSigner:false, isWritable:false},
      ], programId: PROGRAM_ID, data: disc('initialize_identity'),
    });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [deployer]);
    console.log('  ✅ tx:', sig.slice(0,24)+'...');
  } catch(e) { console.log('  ⚠️ Already init or:', e.message?.slice(0,120)); }

  // set_factory on identity
  console.log('[10] Set Factory...');
  try {
    const ix = new TransactionInstruction({
      keys: [
        {pubkey: identityPda, isSigner:false, isWritable:true},
        {pubkey: deployer.publicKey, isSigner:true, isWritable:false},
      ], programId: PROGRAM_ID, data: Buffer.concat([disc('set_factory'), factoryPda.toBuffer()]),
    });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [deployer]);
    console.log('  ✅ tx:', sig.slice(0,24)+'...');
  } catch(e) { console.log('  ❌', e.message?.slice(0,200)); if(e.logs) console.log(e.logs.slice(-5)); }

  // set_identity on factory
  console.log('[11] Set Identity...');
  try {
    const ix = new TransactionInstruction({
      keys: [
        {pubkey: factoryPda, isSigner:false, isWritable:true},
        {pubkey: deployer.publicKey, isSigner:true, isWritable:false},
      ], programId: PROGRAM_ID, data: Buffer.concat([disc('set_identity'), identityPda.toBuffer()]),
    });
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [deployer]);
    console.log('  ✅ tx:', sig.slice(0,24)+'...');
  } catch(e) { console.log('  ❌', e.message?.slice(0,200)); if(e.logs) console.log(e.logs.slice(-5)); }

  // Create wallet WITH SBT
  console.log('[12] Create Wallet + SBT...');
  const binaryHash = createHash('sha256').update('test-binary-v2').digest();
  const [binaryPda] = findPda([Buffer.from('binary'), binaryHash]);

  try {
    const ix = new TransactionInstruction({
      keys: [
        {pubkey: factoryPda, isSigner:false, isWritable:false},
        {pubkey: binaryPda, isSigner:false, isWritable:true},
        {pubkey: deployer.publicKey, isSigner:true, isWritable:true},
        {pubkey: SystemProgram.programId, isSigner:false, isWritable:false},
      ], programId: PROGRAM_ID, data: Buffer.concat([disc('approve_binary'), binaryHash]),
    });
    await sendAndConfirmTransaction(conn, new Transaction().add(ix), [deployer]);
    console.log('  Binary approved');
  } catch(e) { console.log('  Binary exists or:', e.message?.slice(0,80)); }

  const aiSigner = Keypair.generate();
  const guardian = Keypair.generate();
  const nonce = Buffer.alloc(32); nonce.writeUInt32LE(77, 0);
  const entropy = Buffer.alloc(32); entropy.writeUInt32LE(88, 0);
  const innerHash = createHash('sha256').update(Buffer.concat([aiSigner.publicKey.toBuffer(), binaryHash, guardian.publicKey.toBuffer(), nonce])).digest();
  const blindHash = createHash('sha256').update(Buffer.concat([innerHash, entropy])).digest();

  const [commitPda] = findPda([Buffer.from('commit'), blindHash]);
  try {
    const ix = new TransactionInstruction({
      keys: [
        {pubkey: factoryPda, isSigner:false, isWritable:false},
        {pubkey: commitPda, isSigner:false, isWritable:true},
        {pubkey: deployer.publicKey, isSigner:true, isWritable:true},
        {pubkey: SystemProgram.programId, isSigner:false, isWritable:false},
      ], programId: PROGRAM_ID, data: Buffer.concat([disc('commit'), blindHash]),
    });
    await sendAndConfirmTransaction(conn, new Transaction().add(ix), [deployer]);
    console.log('  Committed');
  } catch(e) { console.log('  ❌ Commit:', e.message?.slice(0,120)); }

  console.log('  Waiting 3s...');
  await new Promise(r => setTimeout(r, 3000));

  const idInfo = await conn.getAccountInfo(identityPda);
  const nextTokenId = idInfo ? Number(idInfo.data.readBigUInt64LE(8+32+32)) : 1;
  console.log('  Next token ID:', nextTokenId);
  const tokenIdBytes = Buffer.alloc(8);
  tokenIdBytes.writeBigUInt64LE(BigInt(nextTokenId));
  const [sbtPda] = findPda([Buffer.from('sbt'), tokenIdBytes]);

  const [walletPda] = findPda([Buffer.from('wallet'), aiSigner.publicKey.toBuffer()]);
  const [noncePda] = findPda([Buffer.from('nonce'), aiSigner.publicKey.toBuffer(), nonce]);

  const ed25519Ix = Ed25519Program.createInstructionWithPrivateKey({ privateKey: aiSigner.secretKey, message: innerHash });
  const revealData = Buffer.concat([
    disc('reveal_and_create_wallet'),
    aiSigner.publicKey.toBuffer(), binaryHash, guardian.publicKey.toBuffer(),
    nonce, entropy, Buffer.alloc(64),
  ]);

  try {
    const revealIx = new TransactionInstruction({
      keys: [
        {pubkey: factoryPda, isSigner:false, isWritable:true},
        {pubkey: binaryPda, isSigner:false, isWritable:false},
        {pubkey: commitPda, isSigner:false, isWritable:true},
        {pubkey: walletPda, isSigner:false, isWritable:true},
        {pubkey: noncePda, isSigner:false, isWritable:true},
        {pubkey: deployer.publicKey, isSigner:true, isWritable:true},
        {pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner:false, isWritable:false},
        {pubkey: SystemProgram.programId, isSigner:false, isWritable:false},
        {pubkey: identityPda, isSigner:false, isWritable:true},
        {pubkey: sbtPda, isSigner:false, isWritable:true},
      ], programId: PROGRAM_ID, data: revealData,
    });
    const tx = new Transaction(); tx.add(ed25519Ix); tx.add(revealIx);
    const sig = await sendAndConfirmTransaction(conn, tx, [deployer]);
    console.log('  ✅ Wallet + SBT! tx:', sig.slice(0,24)+'...');
    console.log('  Wallet:', walletPda.toBase58());

    const sbtInfo = await conn.getAccountInfo(sbtPda);
    if (sbtInfo) {
      const d = sbtInfo.data;
      console.log('  SBT Token ID:', Number(d.readBigUInt64LE(8)));
      console.log('  SBT → Wallet:', new PublicKey(d.slice(16,48)).toBase58());
      console.log('  Soulbound:', d[56]===1 ? '✅ YES' : '❌ NO');
    } else { console.log('  ❌ SBT not found'); }
  } catch(e) {
    console.log('  ❌ Reveal:', e.message?.slice(0,300));
    if(e.logs) console.log('  Logs:\n    '+e.logs.slice(-8).join('\n    '));
  }
}
main();
