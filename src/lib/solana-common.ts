import { Buffer } from "buffer";
import { PublicKey } from "@solana/web3.js";

export const SOLANA_DEVNET_RPC = "https://api.devnet.solana.com";
export const DEFAULT_BATCH_REGISTRY_ID = "Fg6PaFpoGXkYsidMpWxTWqozGDa7VY5uP5t3KbB3A4C";

export function isSolanaConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SOLANA_PROGRAM_ID?.trim());
}

export function getBatchRegistryProgramId(): PublicKey {
  const configured = process.env.NEXT_PUBLIC_SOLANA_PROGRAM_ID;
  if (!configured) {
    throw new Error(
      "Solana registry is not configured. Set NEXT_PUBLIC_SOLANA_PROGRAM_ID after deploying the Anchor program."
    );
  }
  try {
    return new PublicKey(configured);
  } catch {
    throw new Error("NEXT_PUBLIC_SOLANA_PROGRAM_ID is not a valid Solana address.");
  }
}

export function batchIdToBytes(batchId: number | bigint): Buffer {
  const value = BigInt(batchId);
  if (value <= 0n || value > 0xffff_ffff_ffff_ffffn) {
    throw new Error("Invalid batch ID.");
  }
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(value);
  return bytes;
}

export function deriveBatchAddress(batchId: number | bigint): PublicKey {
  const programId = getBatchRegistryProgramId();
  return PublicKey.findProgramAddressSync(
    [Buffer.from("batch"), batchIdToBytes(batchId)],
    programId
  )[0];
}

export function hexToBytes(hex: string): Buffer {
  const normalized = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (!/^[0-9a-fA-F]{64}$/.test(normalized)) {
    throw new Error("Expected a 32-byte hexadecimal secret hash.");
  }
  return Buffer.from(normalized, "hex");
}

export function bytesToHex(bytes: Uint8Array): `0x${string}` {
  return `0x${Buffer.from(bytes).toString("hex")}`;
}
