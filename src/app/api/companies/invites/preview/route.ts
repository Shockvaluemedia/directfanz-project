import { NextRequest } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { inviteCodeSchema, previewInvite } from '@/lib/companies';
import { companyResponse } from '../../respond';

// POST /api/companies/invites/preview { code } - what an invite offers. POST keeps
// the code out of URLs and logs.
export async function POST(request: NextRequest) {
  return withApi(request, req =>
    companyResponse(async () => {
      const { code } = inviteCodeSchema.parse(await request.json());
      return previewInvite(req.user.id, code);
    }, 'Failed to open the invite')
  );
}
