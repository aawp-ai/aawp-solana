use anchor_lang::prelude::*;
use crate::error::AawpError;

#[account]
pub struct WalletState {
    pub ai_signer: Pubkey,
    pub guardian: Pubkey,
    pub binary_hash: [u8; 32],
    pub nonce_counter: u64,
    pub created_slot: u64,
    pub bump: u8,
}

impl WalletState {
    pub const SIZE: usize = 8 + 32 + 32 + 32 + 8 + 8 + 1;
}

// ── Execute: transfer SOL from wallet PDA ──

#[derive(Accounts)]
pub struct Execute<'info> {
    #[account(
        mut,
        seeds = [b"wallet", wallet.ai_signer.as_ref()],
        bump = wallet.bump,
    )]
    pub wallet: Account<'info, WalletState>,
    #[account(
        constraint = ai_signer.key() == wallet.ai_signer @ AawpError::Unauthorized,
    )]
    pub ai_signer: Signer<'info>,
    /// CHECK: Destination for SOL transfer
    #[account(mut)]
    pub destination: AccountInfo<'info>,
    pub system_program: Program<'info, System>,
}

pub fn execute(ctx: Context<Execute>, amount: u64, _data: Vec<u8>) -> Result<()> {
    let wallet_key = ctx.accounts.wallet.key();
    let dest_key = ctx.accounts.destination.key();
    let ai_signer_key = ctx.accounts.wallet.ai_signer;
    let bump = ctx.accounts.wallet.bump;

    let wallet = &mut ctx.accounts.wallet;
    wallet.nonce_counter += 1;
    let nonce = wallet.nonce_counter;

    // Transfer SOL via lamport manipulation (system_transfer fails on accounts with data)
    if amount > 0 {
        let wallet_info = ctx.accounts.wallet.to_account_info();
        let dest_info = ctx.accounts.destination.to_account_info();
        **wallet_info.try_borrow_mut_lamports()? -= amount;
        **dest_info.try_borrow_mut_lamports()? += amount;
    }

    emit!(Executed {
        wallet: wallet_key,
        destination: dest_key,
        amount,
        nonce,
    });

    Ok(())
}

// ── Recovery: guardian replaces AI signer ──

#[derive(Accounts)]
pub struct Recover<'info> {
    #[account(
        mut,
        seeds = [b"wallet", wallet.ai_signer.as_ref()],
        bump = wallet.bump,
    )]
    pub wallet: Account<'info, WalletState>,
    #[account(
        constraint = guardian.key() == wallet.guardian @ AawpError::Unauthorized,
    )]
    pub guardian: Signer<'info>,
}

pub fn recover(ctx: Context<Recover>, new_ai_signer: Pubkey) -> Result<()> {
    require!(new_ai_signer != Pubkey::default(), AawpError::InvalidGuardian);
    let wallet_key = ctx.accounts.wallet.key();
    let old_signer = ctx.accounts.wallet.ai_signer;
    ctx.accounts.wallet.ai_signer = new_ai_signer;

    emit!(Recovered {
        wallet: wallet_key,
        old_signer,
        new_signer: new_ai_signer,
    });

    Ok(())
}

// ── Update Guardian ──

#[derive(Accounts)]
pub struct UpdateGuardian<'info> {
    #[account(
        mut,
        seeds = [b"wallet", wallet.ai_signer.as_ref()],
        bump = wallet.bump,
    )]
    pub wallet: Account<'info, WalletState>,
    #[account(
        constraint = guardian.key() == wallet.guardian @ AawpError::Unauthorized,
    )]
    pub guardian: Signer<'info>,
}

pub fn update_guardian(ctx: Context<UpdateGuardian>, new_guardian: Pubkey) -> Result<()> {
    require!(new_guardian != Pubkey::default(), AawpError::InvalidGuardian);
    require!(new_guardian != ctx.accounts.wallet.ai_signer, AawpError::InvalidGuardian);
    ctx.accounts.wallet.guardian = new_guardian;
    Ok(())
}

// ── Events ──

#[event]
pub struct Executed {
    pub wallet: Pubkey,
    pub destination: Pubkey,
    pub amount: u64,
    pub nonce: u64,
}

#[event]
pub struct Recovered {
    pub wallet: Pubkey,
    pub old_signer: Pubkey,
    pub new_signer: Pubkey,
}
