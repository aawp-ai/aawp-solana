use anchor_lang::prelude::*;
use anchor_lang::solana_program::hash::hash as sol_hash;
use anchor_lang::solana_program::ed25519_program;
use anchor_lang::solana_program::sysvar::instructions as ix_sysvar;

use crate::error::AawpError;
use crate::identity::{IdentityRegistry, IdentityToken, MintIdentity};
use crate::wallet::WalletState;

// ── Constants ──

pub const REVEAL_DELAY: u64 = 5;
pub const COMMIT_TTL: u64 = 108_000;

// ── Accounts ──

#[account]
pub struct FactoryState {
    pub owner: Pubkey,
    pub identity: Pubkey,
    pub paused: bool,
    pub total_wallets: u64,
    pub bump: u8,
}

#[account]
pub struct BinaryApproval {
    pub approved: bool,
}

#[account]
pub struct CommitRecord {
    pub slot: u64,
    pub committer: Pubkey,
    pub used: bool,
}

#[account]
pub struct NonceRecord {
    pub used: bool,
}

impl FactoryState {
    pub const SIZE: usize = 8 + 32 + 32 + 1 + 8 + 1;
}

// ── Initialize Factory ──

#[derive(Accounts)]
pub struct InitializeFactory<'info> {
    #[account(
        init,
        payer = owner,
        space = FactoryState::SIZE,
        seeds = [b"factory"],
        bump,
    )]
    pub factory: Account<'info, FactoryState>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

pub fn initialize_factory(ctx: Context<InitializeFactory>) -> Result<()> {
    let factory = &mut ctx.accounts.factory;
    factory.owner = ctx.accounts.owner.key();
    factory.identity = Pubkey::default();
    factory.paused = false;
    factory.total_wallets = 0;
    factory.bump = ctx.bumps.factory;
    Ok(())
}



// ── Set Identity Registry ──

#[derive(Accounts)]
pub struct SetIdentity<'info> {
    #[account(
        mut,
        seeds = [b"factory"],
        bump = factory.bump,
        has_one = owner @ AawpError::Unauthorized,
    )]
    pub factory: Account<'info, FactoryState>,
    pub owner: Signer<'info>,
}

pub fn set_identity(ctx: Context<SetIdentity>, identity: Pubkey) -> Result<()> {
    ctx.accounts.factory.identity = identity;
    emit!(IdentityUpdated { identity });
    Ok(())
}

#[event]
pub struct IdentityUpdated {
    pub identity: Pubkey,
}

// ── Approve Binary ──

#[derive(Accounts)]
#[instruction(binary_hash: [u8; 32])]
pub struct ApproveBinary<'info> {
    #[account(
        seeds = [b"factory"],
        bump = factory.bump,
        has_one = owner @ AawpError::Unauthorized,
    )]
    pub factory: Account<'info, FactoryState>,
    #[account(
        init,
        payer = owner,
        space = 8 + 1,
        seeds = [b"binary", binary_hash.as_ref()],
        bump,
    )]
    pub binary_approval: Account<'info, BinaryApproval>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

pub fn approve_binary(ctx: Context<ApproveBinary>, _binary_hash: [u8; 32]) -> Result<()> {
    ctx.accounts.binary_approval.approved = true;
    Ok(())
}

// ── Commit ──

#[derive(Accounts)]
#[instruction(blind_hash: [u8; 32])]
pub struct Commit<'info> {
    #[account(
        seeds = [b"factory"],
        bump = factory.bump,
        constraint = !factory.paused @ AawpError::Paused,
    )]
    pub factory: Account<'info, FactoryState>,
    #[account(
        init,
        payer = committer,
        space = 8 + 8 + 32 + 1,
        seeds = [b"commit", blind_hash.as_ref()],
        bump,
    )]
    pub commit_record: Account<'info, CommitRecord>,
    #[account(mut)]
    pub committer: Signer<'info>,
    pub system_program: Program<'info, System>,
}

pub fn commit(ctx: Context<Commit>, _blind_hash: [u8; 32]) -> Result<()> {
    let clock = Clock::get()?;
    let record = &mut ctx.accounts.commit_record;
    record.slot = clock.slot;
    record.committer = ctx.accounts.committer.key();
    record.used = false;
    Ok(())
}

// ── Reveal & Create Wallet ──

#[derive(Accounts)]
#[instruction(
    ai_signer: Pubkey,
    binary_hash: [u8; 32],
    guardian: Pubkey,
    nonce: [u8; 32],
    entropy: [u8; 32],
    signature: [u8; 64],
)]
pub struct RevealAndCreateWallet<'info> {
    #[account(
        mut,
        seeds = [b"factory"],
        bump = factory.bump,
        constraint = !factory.paused @ AawpError::Paused,
    )]
    pub factory: Account<'info, FactoryState>,
    #[account(
        seeds = [b"binary", binary_hash.as_ref()],
        bump,
        constraint = binary_approval.approved @ AawpError::BinaryNotApproved,
    )]
    pub binary_approval: Account<'info, BinaryApproval>,
    #[account(
        mut,
        constraint = !commit_record.used @ AawpError::CommitNotFound,
        constraint = commit_record.committer == committer.key() @ AawpError::Unauthorized,
    )]
    pub commit_record: Account<'info, CommitRecord>,
    #[account(
        init,
        payer = committer,
        space = WalletState::SIZE,
        seeds = [b"wallet", ai_signer.as_ref()],
        bump,
    )]
    pub wallet: Account<'info, WalletState>,
    #[account(
        init,
        payer = committer,
        space = 8 + 1,
        seeds = [b"nonce", ai_signer.as_ref(), nonce.as_ref()],
        bump,
    )]
    pub nonce_record: Account<'info, NonceRecord>,
    #[account(mut)]
    pub committer: Signer<'info>,
    /// CHECK: Ed25519 instruction sysvar for signature verification
    #[account(address = ix_sysvar::ID)]
    pub instructions_sysvar: AccountInfo<'info>,
    pub system_program: Program<'info, System>,

    // ── Identity CPI accounts (optional — skip mint if identity not set) ──
    /// Identity registry PDA
    #[account(
        mut,
        seeds = [b"identity"],
        bump = identity_registry.bump,
    )]
    pub identity_registry: Option<Account<'info, IdentityRegistry>>,
    /// SBT token PDA — derived from next_token_id (caller must compute)
    /// CHECK: Validated by CPI to mint_identity
    #[account(mut)]
    pub identity_token: Option<AccountInfo<'info>>,
}

pub fn reveal_and_create_wallet(
    ctx: Context<RevealAndCreateWallet>,
    ai_signer: Pubkey,
    binary_hash: [u8; 32],
    guardian: Pubkey,
    nonce: [u8; 32],
    _entropy: [u8; 32],
    _signature: [u8; 64],
) -> Result<()> {
    // 1. Check timing
    let clock = Clock::get()?;
    let commit = &mut ctx.accounts.commit_record;
    require!(clock.slot >= commit.slot + REVEAL_DELAY, AawpError::RevealTooEarly);
    require!(clock.slot <= commit.slot + COMMIT_TTL, AawpError::CommitExpired);
    commit.used = true;

    // 2. Check nonce
    let nonce_rec = &mut ctx.accounts.nonce_record;
    require!(!nonce_rec.used, AawpError::NonceUsed);
    nonce_rec.used = true;

    // 3. Verify Ed25519 signature via instruction introspection
    let ix_sysvar = &ctx.accounts.instructions_sysvar;
    let current_ix_idx = ix_sysvar::load_current_index_checked(ix_sysvar)?;
    require!(current_ix_idx >= 1, AawpError::InvalidProof);

    let ed25519_ix = ix_sysvar::load_instruction_at_checked(
        (current_ix_idx - 1) as usize,
        ix_sysvar,
    )?;
    require!(ed25519_ix.program_id == ed25519_program::ID, AawpError::InvalidProof);

    // Validate pubkey in ed25519 instruction matches ai_signer
    require!(ed25519_ix.data.len() >= 2 + 14 + 32, AawpError::InvalidProof);
    let pubkey_offset = u16::from_le_bytes([ed25519_ix.data[6], ed25519_ix.data[7]]) as usize;
    require!(ed25519_ix.data.len() >= pubkey_offset + 32, AawpError::InvalidProof);
    let ix_pubkey = &ed25519_ix.data[pubkey_offset..pubkey_offset + 32];
    require!(ix_pubkey == ai_signer.as_ref(), AawpError::InvalidProof);

    // 4. Validate guardian
    require!(guardian != Pubkey::default(), AawpError::InvalidGuardian);
    require!(guardian != ai_signer, AawpError::InvalidGuardian);

    // 5. Initialize wallet
    let wallet_key = ctx.accounts.wallet.key();
    let wallet = &mut ctx.accounts.wallet;
    wallet.ai_signer = ai_signer;
    wallet.guardian = guardian;
    wallet.binary_hash = binary_hash;
    wallet.nonce_counter = 0;
    wallet.created_slot = clock.slot;
    wallet.bump = ctx.bumps.wallet;

    // 6. Update factory
    let factory = &mut ctx.accounts.factory;
    factory.total_wallets += 1;

    emit!(WalletCreated {
        wallet: wallet_key,
        ai_signer,
        binary_hash,
        slot: clock.slot,
    });

    // 7. Auto-mint soulbound identity (if identity registry is linked)
    if ctx.accounts.factory.identity != Pubkey::default() {
        if let (Some(registry), Some(token_info)) = (
            ctx.accounts.identity_registry.as_mut(),
            ctx.accounts.identity_token.as_ref(),
        ) {
            // Inline mint: same program, no CPI needed
            let token_id = registry.next_token_id;

            // Verify token PDA
            let token_id_bytes = token_id.to_le_bytes();
            let (expected_pda, _bump) = Pubkey::find_program_address(
                &[b"sbt", token_id_bytes.as_ref()],
                ctx.program_id,
            );
            require!(token_info.key() == expected_pda, AawpError::InvalidProof);

            // Initialize the token account (allocate space + assign owner)
            let lamports = Rent::get()?.minimum_balance(IdentityToken::SIZE);
            let create_ix = anchor_lang::solana_program::system_instruction::create_account(
                ctx.accounts.committer.key,
                token_info.key,
                lamports,
                IdentityToken::SIZE as u64,
                ctx.program_id,
            );
            anchor_lang::solana_program::program::invoke_signed(
                &create_ix,
                &[
                    ctx.accounts.committer.to_account_info(),
                    token_info.clone(),
                    ctx.accounts.system_program.to_account_info(),
                ],
                &[&[b"sbt", token_id_bytes.as_ref(), &[_bump]]],
            )?;

            // Write token data
            let mut data = token_info.try_borrow_mut_data()?;
            // Anchor discriminator for IdentityToken
            let discriminator = anchor_lang::solana_program::hash::hash(
                b"account:IdentityToken"
            ).to_bytes();
            data[..8].copy_from_slice(&discriminator[..8]);
            data[8..16].copy_from_slice(&token_id.to_le_bytes());         // token_id: u64
            data[16..48].copy_from_slice(wallet_key.as_ref());            // wallet: Pubkey
            data[48..56].copy_from_slice(&clock.slot.to_le_bytes());      // minted_slot: u64
            data[56] = 1;                                                  // locked: true

            registry.next_token_id += 1;

            emit!(crate::identity::IdentityMinted {
                token_id,
                wallet: wallet_key,
            });
        }
    }

    Ok(())
}

// ── Set Paused ──

#[derive(Accounts)]
#[instruction(paused: bool)]
pub struct SetPaused<'info> {
    #[account(
        mut,
        seeds = [b"factory"],
        bump = factory.bump,
        has_one = owner @ AawpError::Unauthorized,
    )]
    pub factory: Account<'info, FactoryState>,
    pub owner: Signer<'info>,
}

pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
    ctx.accounts.factory.paused = paused;
    Ok(())
}

// ── Events ──

#[event]
pub struct WalletCreated {
    pub wallet: Pubkey,
    pub ai_signer: Pubkey,
    pub binary_hash: [u8; 32],
    pub slot: u64,
}
