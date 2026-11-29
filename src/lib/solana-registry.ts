import { createHash } from "node:crypto";
import { Buffer } from "buffer";
import { Connection, PublicKey } from "@solana/web3.js";
import { hashSecret } from "./crypto";
import { fetchMetadataFromIPFS } from "./ipfs";
import { bytesToHex, deriveBatchAddress, getBatchRegistryProgramId, SOLANA_DEVNET_RPC } from "./solana-common";
import type { BatchMetadata, OnChainBatch, VerificationResponse } from "./types";

const ACCOUNT_DISCRIMINATOR = createHash("sha256")
  .update("account:BatchRecord")
  .digest()
  .subarray(0, 8);

export interface DecodedBatchRecord {
  batchId: number;
  producer: string;
  ipfsCID: string;
  secretHash: `0x${string}`;
  createdAt: number;
  totalUnits: number;
  claimedUnits: number;
  unitSecretHashes: Array<`0x${string}`>;
  unitClaimedAt: number[];
  isClaimed: boolean;
  bump: number;
}

class AccountReader {
  offset = 8;

  constructor(private readonly data: Buffer) {
    if (data.length < 8 || !data.subarray(0, 8).equals(ACCOUNT_DISCRIMINATOR)) {
      throw new Error("Account is not a BatchSnap batch record.");
    }
  }

  u8() {
    const value = this.data.readUInt8(this.offset);
    this.offset += 1;
    return value;
  }

  u16() {
    const value = this.data.readUInt16LE(this.offset);
    this.offset += 2;
    return value;
  }

  u32() {
    const value = this.data.readUInt32LE(this.offset);
    this.offset += 4;
    return value;
  }

  u64() {
    const value = this.data.readBigUInt64LE(this.offset);
    this.offset += 8;
    return value;
  }

  i64() {
    const value = this.data.readBigInt64LE(this.offset);
    this.offset += 8;
    return value;
  }

  bytes(length: number) {
    const value = this.data.subarray(this.offset, this.offset + length);
    if (value.length !== length) throw new Error("Truncated batch account data.");
    this.offset += length;
    return value;
  }

  string() {
    const length = this.u32();
    return this.bytes(length).toString("utf8");
  }
}

export function decodeBatchRecord(data: Buffer): DecodedBatchRecord {
  const reader = new AccountReader(data);
  const batchId = Number(reader.u64());
  const producer = new PublicKey(reader.bytes(32)).toBase58();
  const ipfsCID = reader.string();
  const secretHash = bytesToHex(reader.bytes(32));
  const createdAt = Number(reader.i64());
  const totalUnits = reader.u16();
  const claimedUnits = reader.u16();
  const secretCount = reader.u32();
  if (secretCount > 120 || secretCount !== totalUnits) {
    throw new Error("Invalid unit secret count in batch account.");
  }
  const unitSecretHashes = Array.from({ length: secretCount }, () =>
    bytesToHex(reader.bytes(32))
  );
  const claimCount = reader.u32();
  if (claimCount !== secretCount) throw new Error("Invalid claimed unit count in batch account.");
  const unitClaimedAt = Array.from({ length: claimCount }, () => Number(reader.i64()));
  const isClaimed = reader.u8() !== 0;
  const bump = reader.u8();

  return {
    batchId,
    producer,
    ipfsCID,
    secretHash,
    createdAt,
    totalUnits,
    claimedUnits,
    unitSecretHashes,
    unitClaimedAt,
    isClaimed,
    bump,
  };
}

function getConnection() {
  return new Connection(
    process.env.SOLANA_RPC_URL ||
      process.env.NEXT_PUBLIC_SOLANA_RPC_URL ||
      SOLANA_DEVNET_RPC,
    "confirmed"
  );
}

async function fetchBatch(batchId: number): Promise<DecodedBatchRecord | null> {
  const address = deriveBatchAddress(batchId);
  const account = await getConnection().getAccountInfo(address, "confirmed");
  if (!account) return null;
  if (!account.owner.equals(getBatchRegistryProgramId())) {
    throw new Error("The batch account is not owned by the configured registry program.");
  }
  const record = decodeBatchRecord(account.data);
  if (record.batchId !== batchId) throw new Error("Batch ID does not match the registry account.");
  return record;
}

function toOnChainBatch(record: DecodedBatchRecord): OnChainBatch {
  return {
    batchId: record.batchId,
    producer: record.producer,
    ipfsCID: record.ipfsCID,
    secretHash: record.secretHash,
    createdAt: record.createdAt,
    isClaimed: record.isClaimed,
  };
}

export async function verifyBatchReadOnly(
  batchId: number,
  secret?: string
): Promise<VerificationResponse> {
  const record = await fetchBatch(batchId);
  if (!record) {
    return {
      status: "BATCH_NOT_FOUND",
      isAuthentic: false,
      alreadyClaimed: false,
      claimedAt: null,
      claimedAtISO: null,
      totalUnits: 0,
      claimedUnits: 0,
      batch: null,
      metadata: null,
      message: `Batch #${batchId} was not found on Solana devnet.`,
    };
  }

  const metadata = await fetchMetadataFromIPFS(record.ipfsCID);
  const hash = secret ? hashSecret(secret).toLowerCase() : "";
  const unitIndex = record.unitSecretHashes.findIndex((unitHash) => unitHash === hash);
  const isAuthentic = unitIndex >= 0 || hash === record.secretHash.toLowerCase();
  if (!secret || !isAuthentic) {
    return {
      status: "INVALID_SECRET",
      isAuthentic: false,
      alreadyClaimed: false,
      claimedAt: null,
      claimedAtISO: null,
      totalUnits: record.totalUnits,
      claimedUnits: record.claimedUnits,
      batch: toOnChainBatch(record),
      metadata,
      message: "This QR secret does not match a unit registered on Solana.",
    };
  }

  const claimedAt = unitIndex >= 0 ? record.unitClaimedAt[unitIndex] : 0;
  if (claimedAt > 0) {
    const claimedAtISO = new Date(claimedAt * 1000).toISOString();
    return {
      status: "DUPLICATE_SCAN_WARNING",
      isAuthentic: true,
      alreadyClaimed: true,
      claimedAt,
      claimedAtISO,
      totalUnits: record.totalUnits,
      claimedUnits: record.claimedUnits,
      batch: toOnChainBatch(record),
      metadata,
      message: `This unit was first claimed on ${claimedAtISO}.`,
    };
  }

  return {
    status: "GENUINE_UNCLAIMED",
    isAuthentic: true,
    alreadyClaimed: false,
    claimedAt: null,
    claimedAtISO: null,
    totalUnits: record.totalUnits,
    claimedUnits: record.claimedUnits,
    batch: toOnChainBatch(record),
    metadata,
    message: "Authentic unit. Its first-scan claim has not been recorded yet.",
  };
}

export async function listBatches() {
  const programId = getBatchRegistryProgramId();
  const accounts = await getConnection().getProgramAccounts(programId, {
    commitment: "confirmed",
  });
  const batches = accounts.flatMap(({ account }) => {
    try {
      return [decodeBatchRecord(account.data)];
    } catch {
      return [];
    }
  });
  batches.sort((a, b) => b.createdAt - a.createdAt);

  return Promise.all(
    batches.map(async (record) => ({
      batch: toOnChainBatch(record),
      totalUnits: record.totalUnits,
      claimedUnits: record.claimedUnits,
      metadata: (await fetchMetadataFromIPFS(record.ipfsCID)) as BatchMetadata | null,
    }))
  );
}
