import { NextRequest, NextResponse } from 'next/server';
import { searchSlvFoods, SlvUpstreamError } from '@/lib/foods/slv-adapter';

export const runtime = 'nodejs';

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const query = (searchParams.get('q') ?? searchParams.get('query') ?? '').trim();

  if (!query) {
    return NextResponse.json(
      { error: 'Missing required search query parameter (q).' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const rawLimit = Number(searchParams.get('limit') ?? '10');
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.max(1, Math.min(25, Math.round(rawLimit)))
    : 10;

  try {
    const items = await searchSlvFoods(query, {
      limit,
      signal: request.signal,
    });

    return NextResponse.json(
      {
        items,
        source: 'slv' as const,
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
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
      { error: 'Failed to fetch foods from Livsmedelsverket API.' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
