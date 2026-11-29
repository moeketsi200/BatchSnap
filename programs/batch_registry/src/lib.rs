use anchor_lang::prelude::*;
use sha3::{Digest, Keccak256};

declare_id!("DPHa9vJwvym465GgdTRpScvLEHXuLgZnTp4qdEYwJDsr");

pub const MAX_CID_BYTES: usize = 128;
pub const MAX_UNIT_COUNT: usize = 120;
pub const MAX_SECRET_BYTES: usize = 128;

#[program]
pub mod batch_registry {
    use super::*;

    pub fn create_batch(
        ctx: Context<CreateBatch>,
        batch_id: u64,
        ipfs_cid: String,
        primary_secret_hash: [u8; 32],
        unit_secret_hashes: Vec<[u8; 32]>,
    ) -> Result<()> {
        require!(!ipfs_cid.is_empty() && ipfs_cid.len() <= MAX_CID_BYTES, RegistryError::InvalidCid);
        require!(!unit_secret_hashes.is_empty(), RegistryError::EmptyBatch);
        require!(unit_secret_hashes.len() <= MAX_UNIT_COUNT, RegistryError::TooManyUnits);
        require!(primary_secret_hash == unit_secret_hashes[0], RegistryError::InvalidPrimaryHash);
        require!(primary_secret_hash != [0; 32], RegistryError::InvalidSecretHash);

        for (index, hash) in unit_secret_hashes.iter().enumerate() {
            require!(*hash != [0; 32], RegistryError::InvalidSecretHash);
            require!(
                !unit_secret_hashes[..index].contains(hash),
                RegistryError::DuplicateSecretHash
            );
        }

        let batch = &mut ctx.accounts.batch;
        let now = Clock::get()?.unix_timestamp;
        batch.batch_id = batch_id;
        batch.producer = ctx.accounts.producer.key();
        batch.ipfs_cid = ipfs_cid;
        batch.primary_secret_hash = primary_secret_hash;
        batch.created_at = now;
        batch.total_units = unit_secret_hashes.len() as u16;
        batch.claimed_units = 0;
        batch.unit_secret_hashes = unit_secret_hashes;
        batch.unit_claimed_at = vec![0; batch.total_units as usize];
        batch.is_claimed = false;
        batch.bump = ctx.bumps.batch;

        emit!(BatchCreated {
            batch_id,
            producer: batch.producer,
            ipfs_cid: batch.ipfs_cid.clone(),
            total_units: batch.total_units,
            created_at: now,
        });
        Ok(())
    }

    pub fn claim_batch(ctx: Context<ClaimBatch>, secret: String) -> Result<()> {
        require!(!secret.is_empty() && secret.len() <= MAX_SECRET_BYTES, RegistryError::InvalidSecret);
        let provided_hash: [u8; 32] = Keccak256::digest(secret.as_bytes()).into();
        let batch = &mut ctx.accounts.batch;
        let index = batch
            .unit_secret_hashes
            .iter()
            .position(|hash| *hash == provided_hash)
            .ok_or(RegistryError::InvalidSecret)?;

        require!(batch.unit_claimed_at[index] == 0, RegistryError::AlreadyClaimed);
        let now = Clock::get()?.unix_timestamp;
        batch.unit_claimed_at[index] = now;
        batch.claimed_units = batch
            .claimed_units
            .checked_add(1)
            .ok_or(RegistryError::ArithmeticOverflow)?;
        batch.is_claimed = batch.claimed_units == batch.total_units;

        emit!(UnitClaimed {
            batch_id: batch.batch_id,
            unit_index: index as u16,
            claimant: ctx.accounts.claimant.key(),
            claimed_at: now,
        });
        Ok(())
    }

    pub fn report_tamper(ctx: Context<ReportTamper>, location_info: String) -> Result<()> {
        require!(!location_info.trim().is_empty() && location_info.len() <= 256, RegistryError::InvalidReport);
        emit!(TamperReported {
            batch_id: ctx.accounts.batch.batch_id,
            reporter: ctx.accounts.reporter.key(),
            location_info,
            reported_at: Clock::get()?.unix_timestamp,
        });
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(batch_id: u64, ipfs_cid: String, primary_secret_hash: [u8; 32], unit_secret_hashes: Vec<[u8; 32]>)]
pub struct CreateBatch<'info> {
    #[account(mut)]
    pub producer: Signer<'info>,
    #[account(
        init,
        payer = producer,
        space = BatchRecord::space(unit_secret_hashes.len(), ipfs_cid.len()),
        seeds = [b"batch", batch_id.to_le_bytes().as_ref()],
        bump
    )]
    pub batch: Account<'info, BatchRecord>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimBatch<'info> {
    pub claimant: Signer<'info>,
    #[account(
        mut,
        seeds = [b"batch", batch.batch_id.to_le_bytes().as_ref()],
        bump = batch.bump
    )]
    pub batch: Account<'info, BatchRecord>,
}

#[derive(Accounts)]
pub struct ReportTamper<'info> {
    pub reporter: Signer<'info>,
    #[account(seeds = [b"batch", batch.batch_id.to_le_bytes().as_ref()], bump = batch.bump)]
    pub batch: Account<'info, BatchRecord>,
}

#[account]
pub struct BatchRecord {
    pub batch_id: u64,
    pub producer: Pubkey,
    pub ipfs_cid: String,
    pub primary_secret_hash: [u8; 32],
    pub created_at: i64,
    pub total_units: u16,
    pub claimed_units: u16,
    pub unit_secret_hashes: Vec<[u8; 32]>,
    pub unit_claimed_at: Vec<i64>,
    pub is_claimed: bool,
    pub bump: u8,
}

impl BatchRecord {
    pub fn space(unit_count: usize, cid_length: usize) -> usize {
        8 + // discriminator
            8 + // batch_id
            32 + // producer
            4 + cid_length + // ipfs_cid
            32 + // primary_secret_hash
            8 + // created_at
            2 + // total_units
            2 + // claimed_units
            4 + unit_count * 32 + // unit_secret_hashes
            4 + unit_count * 8 + // unit_claimed_at
            1 + // is_claimed
            1 // bump
    }
}

#[event]
pub struct BatchCreated {
    pub batch_id: u64,
    pub producer: Pubkey,
    pub ipfs_cid: String,
    pub total_units: u16,
    pub created_at: i64,
}

#[event]
pub struct UnitClaimed {
    pub batch_id: u64,
    pub unit_index: u16,
    pub claimant: Pubkey,
    pub claimed_at: i64,
}

#[event]
pub struct TamperReported {
    pub batch_id: u64,
    pub reporter: Pubkey,
    pub location_info: String,
    pub reported_at: i64,
}

#[error_code]
pub enum RegistryError {
    #[msg("The IPFS CID must be between 1 and 128 bytes.")]
    InvalidCid,
    #[msg("A batch must contain at least one serialized unit.")]
    EmptyBatch,
    #[msg("A batch may contain at most 120 units.")]
    TooManyUnits,
    #[msg("The primary secret hash must match the first serialized unit.")]
    InvalidPrimaryHash,
    #[msg("Secret hashes must be nonzero.")]
    InvalidSecretHash,
    #[msg("Serialized unit secret hashes must be unique.")]
    DuplicateSecretHash,
    #[msg("The supplied secret is invalid.")]
    InvalidSecret,
    #[msg("This serialized unit has already been claimed.")]
    AlreadyClaimed,
    #[msg("The tamper report must include a location of at most 256 bytes.")]
    InvalidReport,
    #[msg("The claimed unit counter overflowed.")]
    ArithmeticOverflow,
}
