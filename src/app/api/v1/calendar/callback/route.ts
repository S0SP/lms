import { type NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/api';
import { exchangeCalendarAuthCode, verifyCalendarOAuthState } from '@/lib/integrations/googleCalendar';
import { config } from '@/config/unifiedConfig';

export async function GET(req: NextRequest) {
  const { session, error: authError } = await requireAuth(['owner', 'admin', 'educator']);
  if (authError) return authError;

  const { searchParams } = new URL(req.url);
  const code = searchParams.get('code');
  const state = searchParams.get('state');
  const error = searchParams.get('error');

  const redirectBase = `${config.appUrl}/educator/calendar`;

  if (error || !code || !state) {
    console.error('[Google Calendar Callback] Authorization failed or denied:', error);
    return NextResponse.redirect(`${redirectBase}?error=${encodeURIComponent(error || 'missing_code')}`);
  }

  try {
    const parsedState = verifyCalendarOAuthState(state, 10 * 60 * 1000);
    if (!parsedState) {
      return NextResponse.redirect(`${redirectBase}?error=invalid_or_expired_state`);
    }

    const educatorId = parsedState.educatorId;
    const role = (session!.user as any).role as string;
    const currentUserId = session!.user!.id as string;

    if (role !== 'owner' && role !== 'admin' && currentUserId !== educatorId) {
      return NextResponse.redirect(`${redirectBase}?error=forbidden_state_mismatch`);
    }

    const redirectUri = config.googleCalendar.redirectUri || `${req.nextUrl.origin}/api/v1/calendar/callback`;
    const exchange = await exchangeCalendarAuthCode(code, educatorId, redirectUri);
    if (!exchange.success) {
      return NextResponse.redirect(`${redirectBase}?error=${encodeURIComponent(exchange.error || 'token_exchange_failed')}`);
    }

    return NextResponse.redirect(`${redirectBase}?connected=true`);
  } catch (err: any) {
    console.error('[Google Calendar Callback] Exception:', err);
    return NextResponse.redirect(`${redirectBase}?error=callback_exception`);
  }
}
