use anchor_lang::prelude::*;

#[error_code]
pub enum AawpError {
    #[msg("Not authorized")]
    Unauthorized,
    #[msg("Factory is paused")]
    Paused,
    #[msg("Binary hash not approved")]
    BinaryNotApproved,
    #[msg("Commit already exists")]
    CommitExists,
    #[msg("Commit not found")]
    CommitNotFound,
    #[msg("Reveal too early — wait more slots")]
    RevealTooEarly,
    #[msg("Commit expired")]
    CommitExpired,
    #[msg("Invalid signature proof")]
    InvalidProof,
    #[msg("Nonce already used")]
    NonceUsed,
    #[msg("Blind hash mismatch")]
    BlindMismatch,
    #[msg("Wallet already exists for this AI signer")]
    WalletAlreadyExists,
    #[msg("Invalid guardian — cannot be zero or same as signer")]
    InvalidGuardian,
    #[msg("Soulbound token — transfers not allowed")]
    Soulbound,
    #[msg("Identity registry full")]
    IdentityFull,
    #[msg("Data too large")]
    DataTooLarge,
    #[msg("Co-signer attestation required")]
    CoSignerRequired,
}
