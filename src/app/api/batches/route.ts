import { NextRequest, NextResponse } from "next/server";
import {
  createAndAnchorBatch,
  listBatches,
  prepareBatchForSolana,
} from "@/lib/batch-service";
import { isSolanaConfigured } from "@/lib/solana-common";
import type { CreateBatchRequest } from "@/lib/types";

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const producer = req.nextUrl.searchParams.get("producer") || undefined;
    const batches = await listBatches(producer);
    return NextResponse.json({
      batches,
      solanaConfigured: isSolanaConfigured(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to list batches";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as CreateBatchRequest & { mode?: "prepare" };
    const baseUrl =
      process.env.NEXT_PUBLIC_APP_URL ||
      `${req.nextUrl.protocol}//${req.nextUrl.host}`;

    if (body.mode === "prepare") {
      const prepared = await prepareBatchForSolana(body, baseUrl);
      return NextResponse.json(prepared, { status: 200 });
    }

    const created = await createAndAnchorBatch(body, baseUrl);
    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to create and anchor batch";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
