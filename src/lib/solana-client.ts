"use client";

import { Buffer } from "buffer";
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import type { PreparedBatchResponse } from "./types";
import {
  batchIdToBytes,
  deriveBatchAddress,
  getBatchRegistryProgramId,
  hexToBytes,
  SOLANA_DEVNET_RPC,
} from "./solana-common";

interface PhantomProvider {
  isPhantom?: boolean;
  publicKey: PublicKey | null;
  connect(): Promise<{ publicKey: PublicKey }>;
  signTransaction?(transaction: Transaction): Promise<Transaction>;
  signAndSendTransaction?(
    transaction: Transaction,
    options?: { preflightCommitment?: "processed" | "confirmed" | "finalized" }
  ): Promise<{ signature: string }>;
}

declare global {
  interface Window {
    solana?: PhantomProvider;
    phantom?: { solana?: PhantomProvider };
  }
}

function getConnection(): Connection {
  return new Connection(
    process.env.NEXT_PUBLIC_SOLANA_RPC_URL || SOLANA_DEVNET_RPC,
    "confirmed"
  );
}

function getPhantomProvider(): PhantomProvider {
  const provider = window.phantom?.solana || window.solana;
  if (!provider?.isPhantom) {
    throw new Error("Install the Phantom wallet to sign Solana transactions.");
  }
  return provider;
}

export async function connectSolanaWallet(): Promise<string> {
  const provider = getPhantomProvider();
  const response = await provider.connect();
  return response.publicKey.toBase58();
}

async function anchorDiscriminator(namespace: "global", instruction: string) {
  const input = new TextEncoder().encode(`${namespace}:${instruction}`);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", input);
  return Buffer.from(digest).subarray(0, 8);
}

function encodeString(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(bytes.length);
  return Buffer.concat([length, bytes]);
}

async function submitWithPhantom(
  instruction: TransactionInstruction,
  expectedSigner: PublicKey
): Promise<string> {
  const provider = getPhantomProvider();
  const connected = provider.publicKey || (await provider.connect()).publicKey;
  if (!connected.equals(expectedSigner)) {
    throw new Error("The connected Phantom account changed. Reconnect and try again.");
  }

  const connection = getConnection();
  const latest = await connection.getLatestBlockhash("confirmed");
  const transaction = new Transaction({
    feePayer: connected,
    recentBlockhash: latest.blockhash,
  }).add(instruction);

  let signature: string;
  try {
    if (provider.signTransaction) {
      const signed = await provider.signTransaction(transaction);
      signature = await connection.sendRawTransaction(signed.serialize(), {
        preflightCommitment: "confirmed",
      });
    } else if (provider.signAndSendTransaction) {
      ({ signature } = await provider.signAndSendTransaction(transaction, {
        preflightCommitment: "confirmed",
      }));
    } else {
      throw new Error("The connected wallet cannot sign Solana transactions.");
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === "Unexpected error") {
      throw new Error(
        "Phantom returned 'Unexpected error'. Make sure Phantom is in Devnet Testnet Mode (Settings → Developer Settings → Testnet Mode) and your wallet has Devnet SOL."
      );
    }
    throw err;
  }

  const confirmation = await connection.confirmTransaction(
    { signature, ...latest },
    "confirmed"
  );
  if (confirmation.value.err) {
    throw new Error(`Solana transaction failed: ${JSON.stringify(confirmation.value.err)}`);
  }
  return signature;
}

export async function createBatchOnSolana(
  prepared: PreparedBatchResponse,
  producerAddress: string
): Promise<string> {
  const producer = new PublicKey(producerAddress);
  const programId = getBatchRegistryProgramId();
  const batch = deriveBatchAddress(prepared.batchId);
  const discriminator = await anchorDiscriminator("global", "create_batch");
  const unitHashes = prepared.labels.map((label) => hexToBytes(label.secretHash));
  if (unitHashes.length === 0 || unitHashes.length > 120) {
    throw new Error("A Solana batch must contain between 1 and 120 units.");
  }

  const count = Buffer.alloc(4);
  count.writeUInt32LE(unitHashes.length);
  const data = Buffer.concat([
    discriminator,
    batchIdToBytes(prepared.batchId),
    encodeString(prepared.ipfsCID),
    unitHashes[0],
    count,
    ...unitHashes,
  ]);

  const instruction = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: producer, isSigner: true, isWritable: true },
      { pubkey: batch, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
  return submitWithPhantom(instruction, producer);
}

export async function claimUnitOnSolana(
  batchId: number,
  secret: string
): Promise<string> {
  const claimantAddress = await connectSolanaWallet();
  const claimant = new PublicKey(claimantAddress);
  const discriminator = await anchorDiscriminator("global", "claim_batch");
  const instruction = new TransactionInstruction({
    programId: getBatchRegistryProgramId(),
    keys: [
      { pubkey: claimant, isSigner: true, isWritable: false },
      { pubkey: deriveBatchAddress(batchId), isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([discriminator, encodeString(secret)]),
  });
  return submitWithPhantom(instruction, claimant);
}

export async function reportTamperOnSolana(
  batchId: number,
  locationInfo: string
): Promise<string> {
  const reporterAddress = await connectSolanaWallet();
  const reporter = new PublicKey(reporterAddress);
  const discriminator = await anchorDiscriminator("global", "report_tamper");
  const instruction = new TransactionInstruction({
    programId: getBatchRegistryProgramId(),
    keys: [
      { pubkey: reporter, isSigner: true, isWritable: false },
      { pubkey: deriveBatchAddress(batchId), isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([discriminator, encodeString(locationInfo)]),
  });
  return submitWithPhantom(instruction, reporter);
}
