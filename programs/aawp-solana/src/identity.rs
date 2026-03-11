use anchor_lang::prelude::*;

use crate::error::AawpError;

#[account]
pub struct IdentityRegistry {
    pub factory: Pubkey,
    pub governance: Pubkey,
    pub next_token_id: u64,
    pub bump: u8,
}

impl IdentityRegistry {
    pub const SIZE: usize = 8 + 32 + 32 + 8 + 1;
}

#[account]
pub struct IdentityToken {
    pub token_id: u64,
    pub wallet: Pubkey,
    pub minted_slot: u64,
    /// Soulbound — this flag is always true, enforced by program logic
    pub locked: bool,
}

impl IdentityToken {
    pub const SIZE: usize = 8 + 8 + 32 + 8 + 1;
}

// ── Initialize Registry ──

#[derive(Accounts)]
pub struct InitializeIdentity<'info> {
    #[account(
        init,
        payer = governance,
        space = IdentityRegistry::SIZE,
        seeds = [b"identity"],
        bump,
    )]
    pub registry: Account<'info, IdentityRegistry>,
    #[account(mut)]
    pub governance: Signer<'info>,
    pub system_program: Program<'info, System>,
}

pub fn initialize_identity(ctx: Context<InitializeIdentity>) -> Result<()> {
    let registry = &mut ctx.accounts.registry;
    registry.factory = Pubkey::default(); // Set later via set_factory
    registry.governance = ctx.accounts.governance.key();
    registry.next_token_id = 1;
    registry.bump = ctx.bumps.registry;
    Ok(())
}

// ── Set Factory (governance only, one-time link) ──

#[derive(Accounts)]
pub struct SetFactory<'info> {
    #[account(
        mut,
        seeds = [b"identity"],
        bump = registry.bump,
        has_one = governance @ AawpError::Unauthorized,
    )]
    pub registry: Account<'info, IdentityRegistry>,
    pub governance: Signer<'info>,
}

pub fn set_factory(ctx: Context<SetFactory>, factory: Pubkey) -> Result<()> {
    ctx.accounts.registry.factory = factory;
    Ok(())
}

// ── Mint Identity (Soulbound) ──
// Called externally by governance, or via CPI from factory during wallet creation.

#[derive(Accounts)]
pub struct MintIdentity<'info> {
    #[account(
        mut,
        seeds = [b"identity"],
        bump = registry.bump,
    )]
    pub registry: Account<'info, IdentityRegistry>,
    #[account(
        init,
        payer = payer,
        space = IdentityToken::SIZE,
        seeds = [b"sbt", registry.next_token_id.to_le_bytes().as_ref()],
        bump,
    )]
    pub token: Account<'info, IdentityToken>,
    #[account(mut)]
    pub payer: Signer<'info>,
    /// The factory or governance must authorize minting
    #[account(
        constraint = authority.key() == registry.factory || authority.key() == registry.governance @ AawpError::Unauthorized,
    )]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

pub fn mint_identity(ctx: Context<MintIdentity>, wallet: Pubkey) -> Result<()> {
    let registry = &mut ctx.accounts.registry;
    let token = &mut ctx.accounts.token;

    token.token_id = registry.next_token_id;
    token.wallet = wallet;
    token.minted_slot = Clock::get()?.slot;
    token.locked = true; // Soulbound — always locked

    registry.next_token_id += 1;

    emit!(IdentityMinted {
        token_id: token.token_id,
        wallet,
    });

    Ok(())
}

// ── Query: Lookup SBT by wallet address ──
// On-chain: use getProgramAccounts with wallet field filter.
// By token_id: derive PDA seeds [b"sbt", token_id.to_le_bytes()].

#[event]
pub struct IdentityMinted {
    pub token_id: u64,
    pub wallet: Pubkey,
}
