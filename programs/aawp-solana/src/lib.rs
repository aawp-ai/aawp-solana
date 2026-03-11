use anchor_lang::prelude::*;

pub mod factory;
pub mod wallet;
pub mod identity;
pub mod error;

use factory::*;
use wallet::*;
use identity::*;

declare_id!("AAwpAAQSVAZYHvpUW5uz7zxqj7RYTYR6CZvWL9wf4qiS");

#[program]
pub mod aawp_solana {
    use super::*;

    // ═══════════════════════════════════════════
    // Factory Instructions
    // ═══════════════════════════════════════════

    /// Initialize the factory (once, by deployer)
    pub fn initialize_factory(ctx: Context<InitializeFactory>) -> Result<()> {
        factory::initialize_factory(ctx)
    }

    /// Approve a binary hash (governance only)
    pub fn approve_binary(ctx: Context<ApproveBinary>, binary_hash: [u8; 32]) -> Result<()> {
        factory::approve_binary(ctx, binary_hash)
    }

    /// Phase 1: Blind commit
    pub fn commit(ctx: Context<Commit>, blind_hash: [u8; 32]) -> Result<()> {
        factory::commit(ctx, blind_hash)
    }

    /// Phase 2: Reveal + create wallet PDA
    pub fn reveal_and_create_wallet(
        ctx: Context<RevealAndCreateWallet>,
        ai_signer: Pubkey,
        binary_hash: [u8; 32],
        guardian: Pubkey,
        nonce: [u8; 32],
        entropy: [u8; 32],
        signature: [u8; 64],
    ) -> Result<()> {
        factory::reveal_and_create_wallet(ctx, ai_signer, binary_hash, guardian, nonce, entropy, signature)
    }

    /// Set identity registry address on factory (owner only)
    pub fn set_identity(ctx: Context<SetIdentity>, identity: Pubkey) -> Result<()> {
        factory::set_identity(ctx, identity)
    }

    /// Pause / unpause factory
    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        factory::set_paused(ctx, paused)
    }

    // ═══════════════════════════════════════════
    // Wallet Instructions
    // ═══════════════════════════════════════════

    /// Execute a transaction from the wallet (AI signer must sign)
    pub fn execute(
        ctx: Context<Execute>,
        amount: u64,
        data: Vec<u8>,
    ) -> Result<()> {
        wallet::execute(ctx, amount, data)
    }

    /// Guardian recovery: replace AI signer
    pub fn recover(ctx: Context<Recover>, new_ai_signer: Pubkey) -> Result<()> {
        wallet::recover(ctx, new_ai_signer)
    }

    /// Guardian: update guardian
    pub fn update_guardian(ctx: Context<UpdateGuardian>, new_guardian: Pubkey) -> Result<()> {
        wallet::update_guardian(ctx, new_guardian)
    }

    // ═══════════════════════════════════════════
    // Identity Instructions
    // ═══════════════════════════════════════════

    /// Initialize identity registry
    pub fn initialize_identity(ctx: Context<InitializeIdentity>) -> Result<()> {
        identity::initialize_identity(ctx)
    }

    /// Mint soulbound token to wallet (factory or governance only)
    pub fn mint_identity(ctx: Context<MintIdentity>, wallet: Pubkey) -> Result<()> {
        identity::mint_identity(ctx, wallet)
    }

    /// Set factory address on identity registry (governance only)
    pub fn set_factory(ctx: Context<SetFactory>, factory: Pubkey) -> Result<()> {
        identity::set_factory(ctx, factory)
    }
}
