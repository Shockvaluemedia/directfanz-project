import { NextRequest } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { acceptInvite, inviteCodeSchema } from '@/lib/companies';
import { companyResponse } from '../../respond';

// POST /api/companies/invites/accept { code }
export async function POST(request: NextRequest) {
  return withApi(request, req =>
    companyResponse(async () => {
      const { code } = inviteCodeSchema.parse(await request.json());
      return acceptInvite(req.user.id, code);
    }, 'Failed to accept the invite')
  );
}
