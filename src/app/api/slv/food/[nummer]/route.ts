import { NextRequest, NextResponse } from 'next/server';
import {
  fetchSlvFoodByNummer,
  SlvUpstreamError,
} from '@/lib/foods/slv-adapter';

export const runtime = 'nodejs';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ nummer: string }> | { nummer: string } }
): Promise<NextResponse> {
  const resolvedParams =
    context.params instanceof Promise ? await context.params : context.params;
  const rawNummer = (resolvedParams?.nummer ?? '').trim();

  if (!/^\d+$/.test(rawNummer)) {
    return NextResponse.json(
      { error: 'Invalid Livsmedelsverket food number. Expected a positive integer.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const nummer = Number(rawNummer);
  if (!Number.isSafeInteger(nummer) || nummer <= 0) {
    return NextResponse.json(
      { error: 'Invalid Livsmedelsverket food number.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  try {
    const item = await fetchSlvFoodByNummer(nummer, {
      signal: request.signal,
    });

    if (!item) {
      return NextResponse.json(
        { error: `Livsmedelsverket food #${nummer} not found.` },
        { status: 404, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(
      {
        item,
        source: 'slv' as const,
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'public, max-age=86400, stale-while-revalidate=86400',
        },
      }
    );
  } catch (err) {
    if (err instanceof SlvUpstreamError) {
      const status = err.isTimeout
        ? 504
        : err.status === 429
          ? 429
          : 502;
      return NextResponse.json(
        { error: err.message },
        { status, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(
      { error: 'Failed to fetch food details from Livsmedelsverket API.' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
